/**
 * Müşteri uç noktaları (PWA). Ön ek: /public
 *
 *  GET  /shops/:slug                         dükkân, hizmetler, çalışanlar
 *  GET  /shops/:slug/slots?date&serviceId&staffId   boş saatler (staffId yoksa "Fark etmez")
 *  GET  /shops/:slug/days?from&count&serviceId&staffId   gün şeridi: her gün için durum ve boş saat sayısı
 *  GET  /shops/:slug/manifest.webmanifest    dükkâna özel PWA manifest'i (ana ekrana ekleme)
 *  GET  /logos/:id                           dükkân logosu (panelden yüklenen; PNG / JPEG / WebP)
 *  GET  /q/:shortCode                        QR kodundaki kısa koddan dükkânın güncel slug'ı
 *  GET  /shops/:slug/stream                  boş saatler değişince haber (SSE): berber kapatınca saat ekrandan hemen düşer
 *  POST /shops/:slug/customer                { name, phone, channel? } kodsuz müşteri belirteci (doğrulama kapalıyken)
 *  POST /shops/:slug/otp                     { phone, channel? } doğrulama kodu gönder (SMS ya da WhatsApp; doğrulama açıkken)
 *  POST /shops/:slug/otp/verify              kodu doğrula → müşteri belirteci
 *  POST /shops/:slug/appointments            randevu al (müşteri belirteci gerekir)
 *  GET  /appointments/:manageToken           SMS bağlantısından randevuyu gör
 *  GET  /appointments/:manageToken/calendar.ics   takvim dosyası (iPhone "Takvime Ekle", bilgisayar takvimi)
 *  POST /appointments/:manageToken/cancel    SMS bağlantısından iptal et
 *  POST /appointments/:manageToken/channel   { channel } mesajlar WhatsApp'tan mı SMS'ten mi gelsin (müşterinin bütün randevuları)
 *  GET  /appointments/:manageToken/manifest.webmanifest   iPhone: ana ekrana eklenen simge bu randevunun sayfasını açar
 *
 * Bildirim (Web Push, SMS'e ek; müşteri o randevunun bağlantısıyla kendini tanıtır):
 *  GET  /push/key                                   sunucunun VAPID açık anahtarı (yoksa null)
 *  GET  /appointments/:manageToken/push?endpoint    bu cihaz bu müşteri için açık mı
 *  POST /appointments/:manageToken/push             { endpoint, keys: { p256dh, auth } } aç
 *  POST /appointments/:manageToken/push/off         { endpoint } bu cihazda kapat
 *  POST /push/renew                                 { oldEndpoint, subscription } tarayıcı aboneliği yeniledi (service worker)
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { addDays, localDateOf } from '../../availability';
import { bookAppointment, cancelByCustomer, getDaySummary, getSlots } from '../../calendar.service';
import { inOrder, resolveShopByShortCode } from '../../tenant';
import { forShop } from '../../tenant';
import type { Tx } from '../../tenant';
import { HttpError } from '../errors';
import { openEventStream } from '../sse';
import { expandToken, shortToken } from '../../notify/shortlink';
import { subscriptionProblem } from '../../notify/push';
import { isSubscribed, subscribe, unsubscribe } from '../../push.service';
import { requestOtp, verifyOtp } from '../otp';
import { channelFor, rerouteJobs, whatsappOn } from '../../channels';
import { platformSettings } from '../../platform';
import { Limiter } from '../ratelimit';
import { normalizeTrMobile } from '../phone';
import { bookingOpen, effectiveStatus } from '../subscription';
import { nowOf, requireCustomer, shopFromSlug } from '../context';
import type { Deps } from '../context';
import { buildIcs } from '../../ics';

const Slug = z.object({ slug: z.string().min(1).max(80) });
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-AA-GG biçiminde olmalı');
const Phone = z.string().min(10).max(20).transform((v, ctx) => {
  const e164 = normalizeTrMobile(v);
  if (!e164) {
    ctx.addIssue({ code: 'custom', message: 'Geçerli bir cep telefonu numarası girin' });
    return z.NEVER;
  }
  return e164;
});

const Channel = z.enum(['SMS', 'WHATSAPP']);

/** Müşteri sayfasındaki harita ve "Yol tarifi al": koordinat yoksa null (adres varsa adresle aranır). */
const locationOf = (s: { latitude: number | null; longitude: number | null; mapsUrl: string | null }) =>
  s.latitude !== null && s.longitude !== null ? { latitude: s.latitude, longitude: s.longitude, mapsUrl: s.mapsUrl } : null;

/** Kodsuz (telefon doğrulanmadan) alınan randevularda bir numaranın bu dükkânda aynı anda en fazla bekleyen randevusu */
export const UNVERIFIED_MAX_UPCOMING = 3;

const Subscription = z.object({
  endpoint: z.string().min(10).max(1024),
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
});

const APP_ICONS = [
  { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
  { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
  { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
];

async function isBookingOpen(tx: Tx, now: Date) {
  const sub = await tx.subscription.findFirst();
  return bookingOpen(effectiveStatus(sub, now));
}

export function publicRoutes(d: Deps) {
  /** Müşteriye "WhatsApp mı SMS mi" seçeneği: dükkân WhatsApp'ı açtıysa ve platformda WhatsApp bağlıysa. */
  const offersWhatsApp = (shopChannels: readonly string[]) => Boolean(d.whatsapp) && whatsappOn(shopChannels);
  /** Müşteriye gösterilen kanal: WhatsApp sunulmuyorsa (platformda bağlı değil) mesaj fiilen SMS'le gider. */
  const shownChannel = (shopChannels: readonly string[], pref: string | null) => (offersWhatsApp(shopChannels) ? channelFor(shopChannels, pref) : 'SMS');
  // Kodsuz müşteri kaydı: aynı adresten saatte en fazla 10 (rastgele numaralara mesaj göndertmeyi zorlaştırır)
  const signups = new Limiter(10, 60 * 60_000);
  const verificationOn = async () => (await platformSettings(d.system)).phoneVerification;

  return async (f: FastifyInstance) => {
    f.get('/shops/:slug', async (req, reply) => {
      const { slug } = Slug.parse(req.params);
      const s = await shopFromSlug(d, slug);
      if (s.redirect) return reply.code(301).header('location', `/public/shops/${s.slug}`).send({ slug: s.slug });
      return s.db.run(async (tx) => {
        const [shop, services, staff, links, open] = await inOrder(
          () => tx.shop.findUniqueOrThrow({ where: { id: s.db.shopId } }),
          () => tx.service.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
          () => tx.staff.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] }),
          () => tx.staffService.findMany(),
          () => isBookingOpen(tx, nowOf(d)));
        const mapped = new Set(links.map((l) => l.serviceId));
        const activeIds = new Set(staff.map((m) => m.id));
        // Yalnızca yapan en az bir aktif çalışanı olan hizmetler (yoksa müşteri seçer ama hiç saat bulamaz)
        const bookable = services.filter((x) =>
          mapped.has(x.id) ? links.some((l) => l.serviceId === x.id && activeIds.has(l.staffId)) : activeIds.size > 0,
        );
        return {
          id: shop.id,
          slug: shop.slug,
          name: shop.name,
          phone: shop.phone,
          address: shop.address,
          logoUrl: shop.logoUrl,
          location: locationOf(shop),
          timezone: shop.timezone,
          currency: shop.currency,
          today: localDateOf(+nowOf(d), shop.timezone), // istemcinin saati yanlış olsa da gün şeridi doğru başlar
          slotStepMin: shop.slotStepMin,
          bookingHorizonDays: shop.bookingHorizonDays,
          bookingOpen: open,
          pushKey: d.push?.publicKey ?? null,
          // Bildirimi açan müşteriye 1 saat önceki hatırlatma yalnızca bildirimle gider (müşteriye doğru bilgi için)
          pushOnly1h: shop.pushOnlyReminder1h,
          // Müşteri kodu ve mesajları WhatsApp'tan alabilir (seçerse); yoksa her şey SMS
          whatsapp: offersWhatsApp(shop.notifyChannels),
          // Telefon doğrulama kodu isteniyor mu (Süper Admin → Sistem); kapalıyken ad ve telefon yeter
          verification: await verificationOn(),
          services: bookable.map((x) => ({ id: x.id, name: x.name, durationMin: x.durationMin, priceMinor: x.priceMinor })),
          staff: staff.map((m) => ({
            id: m.id,
            name: m.name,
            color: m.color,
            // Eşleme tanımlanmamış hizmetleri herkes verir
            serviceIds: bookable.filter((x) => !mapped.has(x.id) || links.some((l) => l.serviceId === x.id && l.staffId === m.id)).map((x) => x.id),
          })),
        };
      });
    });

    f.get('/shops/:slug/slots', async (req) => {
      const { slug } = Slug.parse(req.params);
      const q = z.object({ date: Day, serviceId: z.uuid(), staffId: z.uuid().optional() }).parse(req.query);
      const s = await shopFromSlug(d, slug);
      const open = await s.db.run((tx) => isBookingOpen(tx, nowOf(d)));
      const slots = open ? await getSlots(s.db, q) : [];
      const version = await s.db.run(async (tx) => (await tx.shop.findUniqueOrThrow({ where: { id: s.db.shopId }, select: { scheduleVersion: true } })).scheduleVersion);
      return { date: q.date, serviceId: q.serviceId, staffId: q.staffId ?? null, bookingOpen: open, scheduleVersion: version, slots };
    });

    f.get('/shops/:slug/days', async (req) => {
      const { slug } = Slug.parse(req.params);
      const q = z
        .object({ from: Day, count: z.coerce.number().int().min(1).max(31).default(14), serviceId: z.uuid(), staffId: z.uuid().optional() })
        .parse(req.query);
      const s = await shopFromSlug(d, slug);
      const open = await s.db.run((tx) => isBookingOpen(tx, nowOf(d)));
      if (!open) {
        // Abonelik pasif: hiçbir gün randevuya açık değil, takvime bakmaya gerek yok.
        return { bookingOpen: false, days: Array.from({ length: q.count }, (_, i) => ({ date: addDays(q.from, i), status: 'CLOSED', slots: 0 })) };
      }
      return { bookingOpen: true, days: await getDaySummary(s.db, { serviceId: q.serviceId, staffId: q.staffId, from: q.from, days: q.count }) };
    });

    f.get('/shops/:slug/manifest.webmanifest', async (req, reply) => {
      const { slug } = Slug.parse(req.params);
      const s = await shopFromSlug(d, slug);
      const name = await s.db.run(async (tx) => (await tx.shop.findUniqueOrThrow({ where: { id: s.db.shopId }, select: { name: true } })).name);
      return reply
        .header('content-type', 'application/manifest+json; charset=utf-8')
        .header('cache-control', 'public, max-age=300')
        .send({
          id: `/${s.slug}`,
          name: `${name} · Randevu`,
          short_name: name.length <= 14 ? name : name.slice(0, 13) + '…',
          description: `${name} için online randevu`,
          lang: 'tr',
          start_url: `/${s.slug}?kaynak=ana-ekran`,
          scope: '/',
          display: 'standalone',
          background_color: '#F6F7F9',
          theme_color: '#1E7A70',
          icons: APP_ICONS,
        });
    });

    // Dükkân logosu (panelden yüklenen). Adres her yüklemede değişir: tarayıcı bir yıl önbellekte tutabilir.
    f.get('/logos/:id', async (req, reply) => {
      const { id } = z.object({ id: z.uuid() }).parse(req.params);
      const logo = await d.system.shopLogo.findUnique({ where: { id }, select: { mime: true, bytes: true } });
      if (!logo) throw new HttpError(404, 'NOT_FOUND');
      return reply
        .header('content-type', logo.mime)
        .header('cache-control', 'public, max-age=31536000, immutable')
        .header('x-content-type-options', 'nosniff')
        .header('content-security-policy', "default-src 'none'; sandbox")
        .header('cross-origin-resource-policy', 'cross-origin')
        .send(Buffer.from(logo.bytes));
    });

    f.get('/shops/:slug/stream', async (req, reply) => {
      const { slug } = Slug.parse(req.params);
      const s = await shopFromSlug(d, slug);
      // Müşteriye yalnızca "boş saatler değişti" gider; kimin ne yaptığı gönderilmez.
      openEventStream(d, req, reply, s.db.shopId, (e) => e.type === 'availability.changed');
    });

    f.get('/q/:code', async (req) => {
      const { code } = z.object({ code: z.string().trim().min(1).max(32) }).parse(req.params);
      const shop = await resolveShopByShortCode(d.app, code);
      if (!shop) throw new HttpError(404, 'SHOP_NOT_FOUND');
      return { slug: shop.slug };
    });

    // Doğrulama kodu kapalıyken: ad ve telefonla müşteri oturumu. Onay ve hatırlatmalar bu numaraya gider.
    // Oturum "doğrulanmamış" (nv) işaretlidir: Süper Admin kodu açarsa geçersiz olur, bekleyen randevu sayısı sınırlıdır.
    f.post('/shops/:slug/customer', async (req) => {
      const { slug } = Slug.parse(req.params);
      const body = z.object({ name: z.string().trim().min(2).max(80), phone: Phone, channel: Channel.optional() }).parse(req.body);
      const s = await shopFromSlug(d, slug);
      if (await verificationOn()) throw new HttpError(409, 'VERIFICATION_REQUIRED');
      const wait = signups.check(req.ip);
      if (wait) throw new HttpError(429, 'TOO_MANY_ATTEMPTS', { retryAfterSec: wait });
      signups.hit(req.ip);
      const { customer, shopChannels } = await s.db.run(async (tx) => {
        const { notifyChannels } = await tx.shop.findUniqueOrThrow({ where: { id: s.db.shopId }, select: { notifyChannels: true } });
        const pick = offersWhatsApp(notifyChannels) && body.channel ? { notifyChannel: body.channel } : {};
        const existing = await tx.customer.findUnique({ where: { shopId_phone: { shopId: s.db.shopId, phone: body.phone } } });
        // Numarası daha önce kodla doğrulanmış müşterinin adı kodsuz istekle değiştirilmez
        const c = existing
          ? await tx.customer.update({ where: { id: existing.id }, data: { ...pick, ...(existing.phoneVerifiedAt ? {} : { name: body.name }) } })
          : await tx.customer.create({ data: { shopId: s.db.shopId, phone: body.phone, name: body.name, ...pick } });
        if (existing && pick.notifyChannel && pick.notifyChannel !== existing.notifyChannel) await rerouteJobs(tx, notifyChannels, [c.id]);
        return { customer: c, shopChannels: notifyChannels };
      });
      const token = await d.tokens.sign({ typ: 'customer', sub: customer.id, shopId: s.db.shopId, nv: true }, '30d');
      return {
        token,
        customer: { id: customer.id, name: customer.name, phone: customer.phone, notifyChannel: shownChannel(shopChannels, customer.notifyChannel) },
      };
    });

    f.post('/shops/:slug/otp', async (req, reply) => {
      const { slug } = Slug.parse(req.params);
      const body = z.object({ phone: Phone, channel: Channel.optional() }).parse(req.body);
      const s = await shopFromSlug(d, slug);
      // Kod kapalıyken kod gönderilmez: kimsenin işine yaramaz, rastgele numaralara SMS göndertmenin yolunu da kapatır
      if (!(await verificationOn())) throw new HttpError(409, 'VERIFICATION_OFF');
      const shop = await s.db.run((tx) => tx.shop.findUniqueOrThrow({ where: { id: s.db.shopId }, select: { name: true, notifyChannels: true } }));
      // WhatsApp istendi ama dükkân / platform sunmuyorsa kod SMS'le gider (fallback: false; müşteriye seçenek zaten gösterilmez)
      const wa = body.channel === 'WHATSAPP' && offersWhatsApp(shop.notifyChannels) ? d.whatsapp : null;
      const r = await requestOtp(s.db, { phone: body.phone, shopName: shop.name, sms: d.sms, whatsapp: wa, now: nowOf(d), log: (m) => req.log.warn(m) });
      return reply.code(202).send({ sent: true, phone: body.phone, channel: r.channel, fallback: r.fallback, expiresInSec: 300 });
    });

    f.post('/shops/:slug/otp/verify', async (req) => {
      const { slug } = Slug.parse(req.params);
      const body = z.object({ phone: Phone, code: z.string().trim(), name: z.string().trim().min(2).max(80).optional() }).parse(req.body);
      const s = await shopFromSlug(d, slug);
      if (!(await verificationOn())) throw new HttpError(409, 'VERIFICATION_OFF');
      const existing = await s.db.run((tx) => tx.customer.findUnique({ where: { shopId_phone: { shopId: s.db.shopId, phone: body.phone } } }));
      // İlk kez gelen müşteriden isim istenir; kod harcanmadan önce kontrol edilir.
      if (!existing && !body.name) throw new HttpError(400, 'NAME_REQUIRED');
      const ok = await verifyOtp(s.db, { phone: body.phone, code: body.code, now: nowOf(d) });
      if (!ok) throw new HttpError(400, 'INVALID_CODE');
      const now = nowOf(d);
      const { customer, shopChannels } = await s.db.run(async (tx) => {
        const { notifyChannels } = await tx.shop.findUniqueOrThrow({ where: { id: s.db.shopId }, select: { notifyChannels: true } });
        // Müşteri seçim yapabildiyse (WhatsApp sunuluyordu) kodun geldiği kanal onun kanalı olur: WhatsApp'taki kodu
        // girdiyse WhatsApp'ı var demektir; WhatsApp'ı seçip kodu SMS'le aldıysa (WhatsApp'a gitmedi) SMS.
        const pick = offersWhatsApp(notifyChannels) ? { notifyChannel: ok.channel } : {};
        const c = existing
          ? await tx.customer.update({ where: { id: existing.id }, data: { phoneVerifiedAt: now, ...pick, ...(body.name ? { name: body.name } : {}) } })
          : await tx.customer.create({ data: { shopId: s.db.shopId, phone: body.phone, name: body.name!, phoneVerifiedAt: now, ...pick } });
        if (existing && pick.notifyChannel && pick.notifyChannel !== existing.notifyChannel) await rerouteJobs(tx, notifyChannels, [c.id]);
        return { customer: c, shopChannels: notifyChannels };
      });
      const token = await d.tokens.sign({ typ: 'customer', sub: customer.id, shopId: s.db.shopId }, '30d');
      return {
        token,
        customer: { id: customer.id, name: customer.name, phone: customer.phone, notifyChannel: shownChannel(shopChannels, customer.notifyChannel) },
      };
    });

    f.post('/shops/:slug/appointments', async (req, reply) => {
      const { slug } = Slug.parse(req.params);
      const body = z
        .object({
          serviceId: z.uuid(),
          staffId: z.uuid().optional(),
          startsAt: z.iso.datetime({ offset: true }),
          note: z.string().trim().max(300).optional(),
          notifyChannel: Channel.optional(),
        })
        .parse(req.body);
      const s = await shopFromSlug(d, slug);
      const customer = await requireCustomer(d, req, s.db.shopId);
      // Kodsuz açılmış oturum: kod sonradan açıldıysa yeniden doğrulama (müşteri sayfası 401'de doğrulamaya döner)
      if (customer.nv && (await verificationOn())) throw new HttpError(401, 'VERIFICATION_REQUIRED');
      const shopChannels = await s.db.run(async (tx) => {
        if (!(await isBookingOpen(tx, nowOf(d)))) throw new HttpError(403, 'BOOKING_CLOSED');
        if (customer.nv) {
          // Telefonu doğrulanmamış numara dükkânın takvimini dolduramasın
          const upcoming = await tx.appointment.count({ where: { customerId: customer.sub, status: { in: ['BOOKED', 'CHECKED_IN'] }, startsAt: { gt: nowOf(d) } } });
          if (upcoming >= UNVERIFIED_MAX_UPCOMING) throw new HttpError(409, 'TOO_MANY_BOOKINGS', { max: UNVERIFIED_MAX_UPCOMING });
        }
        return (await tx.shop.findUniqueOrThrow({ where: { id: s.db.shopId }, select: { notifyChannels: true } })).notifyChannels;
      });
      const a = await bookAppointment(s.db, {
        serviceId: body.serviceId,
        staffId: body.staffId,
        customerId: customer.sub,
        startsAt: new Date(body.startsAt),
        note: body.note,
        // Seçenek sunulmuyorsa (dükkân yalnızca SMS ya da platformda WhatsApp yok) müşterinin seçimi kaydedilmez
        notifyChannel: offersWhatsApp(shopChannels) ? body.notifyChannel : undefined,
      });
      return reply.code(201).send({
        id: a.id,
        status: a.status,
        startsAt: a.startsAt,
        endsAt: a.endsAt,
        staffId: a.staffId,
        serviceName: a.serviceName,
        priceMinor: a.priceMinor,
        manageToken: a.manageToken,
        // Onay ve hatırlatmalar nereden gelecek (müşteriye "WhatsApp'tan hatırlatacağız" demek için)
        notifyChannel: shownChannel(shopChannels, a.customerChannel),
      });
    });

    // SMS'teki bağlantı: dükkân henüz bilinmediği için randevu sistem istemcisiyle bulunur,
    // sonraki her şey o dükkânın bağlamında yapılır.
    // SMS'teki kısa biçim (22 karakter) ya da UUID; ikisi de aynı randevuyu açar
    const ManageToken = z.object({ token: z.string().max(64) }).transform(({ token }) => {
      const full = expandToken(token);
      if (!full) throw new HttpError(404, 'NOT_FOUND');
      return { token: full };
    });

    f.get('/appointments/:token', async (req) => {
      const { token } = ManageToken.parse(req.params);
      const a = await d.system.appointment.findUnique({
        where: { manageToken: token },
        include: {
          shop: {
            select: {
              name: true, slug: true, timezone: true, currency: true, phone: true, address: true, logoUrl: true, latitude: true, longitude: true, mapsUrl: true,
              pushOnlyReminder1h: true, notifyChannels: true,
            },
          },
          staff: { select: { name: true } },
          customer: { select: { notifyChannel: true } },
        },
      });
      if (!a) throw new HttpError(404, 'NOT_FOUND');
      const cancellable = (a.status === 'BOOKED' || a.status === 'CHECKED_IN') && +a.startsAt > +nowOf(d);
      return {
        id: a.id,
        status: a.status,
        startsAt: a.startsAt,
        endsAt: a.endsAt,
        serviceName: a.serviceName,
        priceMinor: a.priceMinor,
        staffName: a.staff.name,
        shop: {
          name: a.shop.name, slug: a.shop.slug, timezone: a.shop.timezone, currency: a.shop.currency, phone: a.shop.phone, address: a.shop.address,
          logoUrl: a.shop.logoUrl, location: locationOf(a.shop),
        },
        cancellable,
        pushKey: d.push?.publicKey ?? null,
        pushOnly1h: a.shop.pushOnlyReminder1h,
        // Mesajlar şu an nereden geliyor; whatsapp: müşteri değiştirebilir mi
        messages: { channel: shownChannel(a.shop.notifyChannels, a.customer.notifyChannel), whatsapp: offersWhatsApp(a.shop.notifyChannels) },
      };
    });

    // Takvim dosyası (iPhone Safari "Takvime Ekle" penceresini açar; bilgisayarda takvim uygulaması). Bağlantıyı bilen
    // randevunun sahibidir (iptal bağlantısı gibi). İptal edilmiş randevu takvimden kaldırılmak üzere CANCEL olarak gelir.
    f.get('/appointments/:token/calendar.ics', async (req, reply) => {
      const { token } = ManageToken.parse(req.params);
      const a = await d.system.appointment.findUnique({
        where: { manageToken: token },
        include: { shop: { select: { name: true, address: true, latitude: true, longitude: true, mapsUrl: true } }, staff: { select: { name: true } } },
      });
      if (!a) throw new HttpError(404, 'NOT_FOUND');
      const origin = process.env.PUBLIC_URL?.replace(/\/+$/, '') || (req.headers.origin ?? '');
      const manage = origin ? `${origin}/r/${token}` : null;
      const maps =
        a.shop.mapsUrl ?? (a.shop.latitude !== null && a.shop.longitude !== null ? `https://www.google.com/maps/search/?api=1&query=${a.shop.latitude}%2C${a.shop.longitude}` : null);
      const ics = buildIcs({
        uid: a.id,
        start: a.startsAt,
        end: a.endsAt,
        title: `${a.serviceName} · ${a.shop.name}`,
        location: a.shop.address ?? a.shop.name,
        geo: a.shop.latitude !== null && a.shop.longitude !== null ? { latitude: a.shop.latitude, longitude: a.shop.longitude } : null,
        description: [`Berber: ${a.staff.name}`, maps ? `Yol tarifi: ${maps}` : null, manage ? `Randevunu görmek ya da iptal etmek için: ${manage}` : null]
          .filter(Boolean)
          .join('\n'),
        url: manage,
        canceled: a.status === 'CANCELED',
      });
      return reply
        .header('content-type', 'text/calendar; charset=utf-8')
        .header('content-disposition', 'inline; filename="randevu.ics"')
        .header('cache-control', 'no-store')
        .header('x-content-type-options', 'nosniff')
        .send(ics);
    });

    // Müşteri mesajların nereden geleceğini değiştirir (randevu sayfası). Bütün randevularının bekleyen mesajları
    // yeni kanala geçer. Bağlantı yalnızca o müşteriye gittiği için randevu bağlantısı kimlik yerine geçer
    // (iptal ve bildirim gibi).
    f.post('/appointments/:token/channel', async (req) => {
      const { token } = ManageToken.parse(req.params);
      const body = z.object({ channel: Channel }).parse(req.body);
      const a = await d.system.appointment.findUnique({ where: { manageToken: token }, select: { shopId: true, customerId: true } });
      if (!a) throw new HttpError(404, 'NOT_FOUND');
      return forShop(d.app, a.shopId).run(async (tx) => {
        const { notifyChannels } = await tx.shop.findUniqueOrThrow({ where: { id: a.shopId }, select: { notifyChannels: true } });
        if (!offersWhatsApp(notifyChannels)) throw new HttpError(409, 'WHATSAPP_OFF');
        await tx.customer.update({ where: { id: a.customerId }, data: { notifyChannel: body.channel } });
        await rerouteJobs(tx, notifyChannels, [a.customerId]);
        return { channel: body.channel };
      });
    });

    // iPhone'da bildirim yalnızca ana ekrana eklenen uygulamada çalışır. Ana ekrana bu manifest'le eklenirse
    // simge bu randevunun sayfasını açar; müşteri orada "Bildirimleri aç" der (Safari ile uygulama ayrı saklar).
    f.get('/appointments/:token/manifest.webmanifest', async (req, reply) => {
      const { token } = ManageToken.parse(req.params);
      const a = await d.system.appointment.findUnique({ where: { manageToken: token }, select: { shop: { select: { name: true, slug: true } } } });
      if (!a) throw new HttpError(404, 'NOT_FOUND');
      const name = a.shop.name;
      return reply
        .header('content-type', 'application/manifest+json; charset=utf-8')
        .header('cache-control', 'private, max-age=300')
        .send({
          id: `/${a.shop.slug}`,
          name: `${name} · Randevu`,
          short_name: name.length <= 14 ? name : name.slice(0, 13) + '…',
          lang: 'tr',
          start_url: `/r/${shortToken(token)}?kaynak=ana-ekran`,
          scope: '/',
          display: 'standalone',
          background_color: '#F6F7F9',
          theme_color: '#1E7A70',
          icons: APP_ICONS,
        });
    });

    // ───────────── bildirim (Web Push) ─────────────

    const pushOn = () => {
      if (!d.push) throw new HttpError(404, 'PUSH_DISABLED');
      return d.push;
    };
    const byToken = async (token: string) => {
      const a = await d.system.appointment.findUnique({ where: { manageToken: token }, select: { shopId: true, customerId: true } });
      if (!a) throw new HttpError(404, 'NOT_FOUND');
      return { db: forShop(d.app, a.shopId), customerId: a.customerId };
    };

    f.get('/push/key', async () => ({ publicKey: d.push?.publicKey ?? null }));

    f.get('/appointments/:token/push', async (req) => {
      const { token } = ManageToken.parse(req.params);
      const q = z.object({ endpoint: z.string().max(1024).optional() }).parse(req.query);
      const a = await byToken(token);
      if (!d.push || !q.endpoint) return { available: Boolean(d.push), enabled: false };
      return { available: true, enabled: await isSubscribed(a.db, { customerId: a.customerId, endpoint: q.endpoint }) };
    });

    f.post('/appointments/:token/push', async (req, reply) => {
      const push = pushOn();
      const { token } = ManageToken.parse(req.params);
      const body = Subscription.parse(req.body);
      const problem = subscriptionProblem(body, push.extraHosts);
      if (problem) throw new HttpError(400, problem);
      const a = await byToken(token);
      const r = await subscribe(a.db, { customerId: a.customerId, sub: body, userAgent: req.headers['user-agent'], now: nowOf(d) });
      return reply.code(201).send(r);
    });

    f.post('/appointments/:token/push/off', async (req) => {
      const { token } = ManageToken.parse(req.params);
      const body = z.object({ endpoint: z.string().max(1024) }).parse(req.body);
      const a = await byToken(token);
      return unsubscribe(a.db, { customerId: a.customerId, endpoint: body.endpoint });
    });

    // Tarayıcı aboneliği kendiliğinden yeniledi (service worker 'pushsubscriptionchange'). Eski adres, yalnızca o
    // tarayıcının bildiği uzun ve tahmin edilemez bir adres olduğu için kimlik yerine geçer.
    f.post('/push/renew', async (req) => {
      const push = pushOn();
      const body = z.object({ oldEndpoint: z.string().max(1024), subscription: Subscription }).parse(req.body);
      const problem = subscriptionProblem(body.subscription, push.extraHosts);
      if (problem) throw new HttpError(400, problem);
      const rows = await d.system.pushSubscription.findMany({ where: { endpoint: body.oldEndpoint }, select: { id: true, customerId: true } });
      const s = body.subscription;
      for (const r of rows) {
        const dup = await d.system.pushSubscription.findUnique({ where: { customerId_endpoint: { customerId: r.customerId, endpoint: s.endpoint } }, select: { id: true } });
        if (dup) await d.system.pushSubscription.delete({ where: { id: r.id } });
        else await d.system.pushSubscription.update({ where: { id: r.id }, data: { endpoint: s.endpoint, p256dh: s.keys.p256dh, auth: s.keys.auth } });
      }
      return { renewed: rows.length };
    });

    f.post('/appointments/:token/cancel', async (req) => {
      const { token } = ManageToken.parse(req.params);
      const a = await d.system.appointment.findUnique({ where: { manageToken: token }, select: { id: true, shopId: true } });
      if (!a) throw new HttpError(404, 'NOT_FOUND');
      return cancelByCustomer(forShop(d.app, a.shopId), { appointmentId: a.id, now: nowOf(d) });
    });
  };
}
