/**
 * Berber paneli uç noktaları.
 *
 *  POST  /auth/login                          e-posta + şifre → panel belirteci (12 saat)
 *  GET   /panel/me                            oturumdaki kullanıcı ve dükkân
 *  GET   /panel/appointments?date             günün randevuları (canlı ekran)
 *  PATCH /panel/appointments/:id/status       Geldi / İşleme Al / Tamamla / Gelmedi / İptal
 *  POST  /panel/appointments/:id/undo         son değişikliği geri al (10 sn)
 *  GET   /panel/calendar?from&days            takvim ekranı: haftalık mesai, kapatmalar, randevular
 *  POST  /panel/time-blocks                   saat aralığı ya da gün kapat       (yalnızca dükkân sahibi)
 *  DELETE /panel/time-blocks/:id              bir kapatmayı kaldır ("Geri aç")    (yalnızca dükkân sahibi)
 *  POST  /panel/time-blocks/reopen            kapatılmış aralığı yeniden aç        (yalnızca dükkân sahibi)
 *  PUT   /panel/weekdays/:weekday             haftalık sabit gün aç / kapat         (yalnızca dükkân sahibi)
 *  PUT   /panel/hours                         dükkânın haftalık açılış / kapanış saatleri (yalnızca dükkân sahibi)
 *  POST  /panel/me/password                   kendi şifresini değiştir (geçici şifreyle girene zorunlu)
 *  GET   /panel/catalog                       hizmetler, çalışanlar, plan sınırı
 *  POST  /panel/services · PATCH/DELETE /panel/services/:id · PUT /panel/services/order     (yalnızca dükkân sahibi)
 *  POST  /panel/staff · PATCH/DELETE /panel/staff/:id · PUT /panel/staff/order              (yalnızca dükkân sahibi)
 *  PUT   /panel/staff/:id/account · DELETE /panel/staff/:id/account   çalışanın panel girişi (yalnızca dükkân sahibi)
 *  GET   /panel/settings                      dükkân ayarları, bağlantılar, mesaj örneği
 *  PATCH /panel/settings                      ad, telefon, adres, konum, randevu kuralları, bildirim kanalı (yalnızca dükkân sahibi)
 *  PUT   /panel/settings/logo · DELETE         logo yükle (gövde: PNG / JPEG / WebP, en çok 512 KB) / kaldır (yalnızca dükkân sahibi)
 *  POST  /panel/settings/location/resolve      Google Haritalar bağlantısı ya da koordinat → konum (kaydetmez) (yalnızca dükkân sahibi)
 *  GET   /panel/settings/slug-check?slug      yeni adres uygun mu                  (yalnızca dükkân sahibi)
 *  PUT   /panel/settings/slug                 müşteri adresini değiştir; eski adres yönlendirir (yalnızca dükkân sahibi)
 */
import type { FastifyInstance } from 'fastify';
import { inOrder } from '../../tenant';
import { z } from 'zod';
import { DAY_END_MAX, addDays, businessBounds, businessDate, dayBounds, isoWeekday, localDateOf, localToUtc } from '../../availability';
import { closeRange, deleteTimeBlock, getCalendar, reopenRangeTx, setShopHours, setWeekdayOpen, shopTails } from '../../calendar.service';
import { CHANNELS, SLOT_STEPS, changeSlug, checkSlug, getSettings, updateSettings } from '../../settings.service';
import { STAFF_COLORS, changePassword, deleteService, deleteStaff, disableStaffAccount, getCatalog, reorder, saveService, saveStaff, setStaffAccount } from '../../catalog.service';
import { actionsFor } from '../../queue';
import { changeStatus, undoStatus } from '../../queue.service';
import { DUMMY_HASH, verifyPassword } from '../auth';
import { HttpError } from '../errors';
import { Limiter } from '../ratelimit';
import { effectiveStatus } from '../subscription';
import { endOf } from '../../admin/billing';
import { nowOf, requireStaff } from '../context';
import type { Deps } from '../context';
import { shopSmsQuota, smsLevel, smsUsedForShop } from '../../sms-quota';
import { LOGO_MAX_BYTES, LOGO_MIME, removeLogo, saveLogo } from '../../logo';
import { MAPS_URL_MAX, resolveMapsInput } from '../../maps';

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-AA-GG biçiminde olmalı');
const When = z.iso.datetime({ offset: true }).transform((v) => new Date(v));
const Policy = z.enum(['REJECT', 'KEEP', 'CANCEL_AND_NOTIFY']).default('REJECT');

type Conflict = { id: string; startsAt: Date; endsAt: Date; staffId: string; serviceName: string; customer: { name: string }; staff: { name: string } };
const conflictView = (c: Conflict) => ({
  id: c.id,
  startsAt: c.startsAt,
  endsAt: c.endsAt,
  staffId: c.staffId,
  staffName: c.staff.name,
  serviceName: c.serviceName,
  customerName: c.customer.name,
});
const Minute = z.number().int().min(0).max(1440);
/** Kapanış gece yarısını aşabilir: en geç ertesi sabah 06:00 (1800) */
const EndMinute = z.number().int().min(1).max(DAY_END_MAX);
const Kind = z.enum(['HOLIDAY', 'SICK_LEAVE', 'EMERGENCY', 'BREAK', 'OTHER']);

export function panelRoutes(d: Deps) {
  // Aynı adres + e-posta için 15 dakikada 10 hatalı şifre denemesi
  const loginTries = new Limiter(10, 15 * 60_000);
  return async (f: FastifyInstance) => {
    f.post('/auth/login', async (req) => {
      const body = z.object({ email: z.email().max(200), password: z.string().min(1).max(200) }).parse(req.body);
      // Giriş anında dükkân henüz bilinmez: kullanıcı sistem istemcisiyle bulunur.
      // E-posta JavaScript'te küçültülür (veritabanının Türkçe ayarı "I"yı "ı" yapar).
      const email = body.email.trim().toLowerCase();
      const key = `${req.ip}|${email}`;
      const wait = loginTries.check(key);
      if (wait) throw new HttpError(429, 'TOO_MANY_ATTEMPTS', { retryAfterSec: wait });
      const user = await d.system.user.findUnique({ where: { email } });
      const ok = await verifyPassword(body.password, user?.passwordHash ?? DUMMY_HASH);
      if (!user || !ok || !user.isActive) {
        loginTries.hit(key);
        throw new HttpError(401, 'INVALID_CREDENTIALS');
      }
      loginTries.reset(key);
      if (user.role === 'SUPER_ADMIN' || !user.shopId) throw new HttpError(403, 'ADMIN_LOGIN_REQUIRED');
      await d.system.user.update({ where: { id: user.id }, data: { lastLoginAt: nowOf(d) } });
      const token = await d.tokens.sign({ typ: 'staff', sub: user.id, shopId: user.shopId, role: user.role }, '12h');
      return { token, user: { id: user.id, name: user.name, role: user.role, shopId: user.shopId } };
    });

    f.get('/panel/me', async (req) => {
      const { claims, db } = await requireStaff(d, req, undefined, { allowTemporaryPassword: true });
      return db.run(async (tx) => {
        const [user, shop, sub, services, staff, links] = await inOrder(
          () =>
            tx.user.findUniqueOrThrow({
              where: { id: claims.sub },
              select: { id: true, name: true, email: true, role: true, passwordTemporary: true, staff: { select: { id: true } } },
            }),
          () => tx.shop.findUniqueOrThrow({ where: { id: db.shopId }, select: { id: true, name: true, slug: true, shortCode: true, timezone: true } }),
          () => tx.subscription.findFirst({ include: { plan: { select: { name: true } } } }),
          () => tx.service.findMany({ where: { isActive: true }, select: { id: true } }),
          () => tx.staff.findMany({ where: { isActive: true }, select: { id: true } }),
          () => tx.staffService.findMany({ select: { serviceId: true, staffId: true } }));
        // Kurulum durumu: müşterinin seçebileceği (satışta ve yapan aktif çalışanı olan) hizmet sayısı
        const active = new Set(staff.map((m) => m.id));
        const bookable = services.filter((x) => {
          const ids = links.filter((l) => l.serviceId === x.id).map((l) => l.staffId);
          return ids.length ? ids.some((i) => active.has(i)) : active.size > 0;
        }).length;
        // Panelin üstündeki abonelik uyarısı (deneme bitiyor, ödeme gecikti, pasif)
        const status = effectiveStatus(sub, nowOf(d));
        const end = endOf(sub, status);
        // Bu ayki SMS hakkı (Süper Admin'in verdiği ya da planın): azalınca ve bitince panelde uyarı
        const q = await shopSmsQuota(tx, db.shopId);
        const used = q.quota === null ? 0 : await smsUsedForShop(tx, db.shopId, nowOf(d));
        return {
          user: { id: user.id, name: user.name, email: user.email, role: user.role, staffId: user.staff?.id ?? null, mustChangePassword: user.passwordTemporary },
          shop,
          subscription: { status, endKind: end.kind, endsAt: end.at, plan: sub?.plan?.name ?? null },
          setup: { services: services.length, bookableServices: bookable, staff: staff.length },
          sms: { quota: q.quota, used, remaining: q.quota === null ? null : Math.max(0, q.quota - used), level: smsLevel(used, q.quota) },
        };
      });
    });

    f.get('/panel/appointments', async (req) => {
      const { db } = await requireStaff(d, req);
      const q = z.object({ date: Day.optional() }).parse(req.query);
      return db.run(async (tx) => {
        const shop = await tx.shop.findUniqueOrThrow({ where: { id: db.shopId }, select: { timezone: true } });
        // İş günü: gece yarısından sonraki mesai (Cumartesi 09:00–00:30) o güne sayılır
        const tails = await shopTails(tx);
        const date = q.date ?? businessDate(+nowOf(d), shop.timezone, tails);
        const { start, end } = businessBounds(date, shop.timezone, tails);
        const rows = await tx.appointment.findMany({
          where: { startsAt: { gte: new Date(start), lt: new Date(end) }, status: { not: 'CANCELED' } },
          orderBy: [{ startsAt: 'asc' }],
          include: { customer: { select: { name: true, phone: true } }, staff: { select: { name: true } } },
        });
        return {
          date,
          appointments: rows.map((a) => ({
            id: a.id,
            startsAt: a.startsAt,
            endsAt: a.endsAt,
            status: a.status,
            revision: a.revision,
            startedAt: a.startedAt,
            durationMin: a.durationMin,
            serviceName: a.serviceName,
            staffId: a.staffId,
            staffName: a.staff.name,
            customer: a.customer,
            actions: actionsFor(a.status),
          })),
        };
      });
    });

    const Id = z.object({ id: z.uuid() });

    f.patch('/panel/appointments/:id/status', async (req) => {
      const { claims, db } = await requireStaff(d, req);
      const { id } = Id.parse(req.params);
      const body = z
        .object({ action: z.enum(['CHECK_IN', 'START', 'COMPLETE', 'NO_SHOW', 'CANCEL']), revision: z.number().int().min(0), completeCurrent: z.boolean().optional() })
        .parse(req.body);
      return changeStatus(db, { appointmentId: id, ...body, actorId: claims.sub });
    });

    f.post('/panel/appointments/:id/undo', async (req) => {
      const { claims, db } = await requireStaff(d, req);
      const { id } = Id.parse(req.params);
      const body = z.object({ revision: z.number().int().min(0) }).parse(req.body);
      return undoStatus(db, { appointmentId: id, revision: body.revision, actorId: claims.sub });
    });

    f.get('/panel/calendar', async (req) => {
      const { db } = await requireStaff(d, req);
      const q = z.object({ from: Day.optional(), days: z.coerce.number().int().min(1).max(31).default(7) }).parse(req.query);
      const now = nowOf(d);
      let from = q.from;
      if (!from) {
        // Varsayılan: bu haftanın pazartesisi (dükkânın saatiyle)
        const tz = await db.run(async (tx) => (await tx.shop.findUniqueOrThrow({ where: { id: db.shopId }, select: { timezone: true } })).timezone);
        const today = localDateOf(+now, tz);
        from = addDays(today, 1 - isoWeekday(today));
      }
      return getCalendar(db, { from, days: q.days, now });
    });

    /*
     * Kapatma iki biçimde verilebilir:
     *   { start, end }                               anlar (ISO, saat dilimiyle)
     *   { date, endDate?, startMin?, endMin? }       dükkânın yerel takvimiyle: "17 Aralık 14:00–16:00"
     *                                                ya da saat verilmezse tam gün(ler): "23–27 Aralık"
     * Yerel biçimde saat dilimi çevirisini sunucu yapar; tarayıcının saat dilimi ne olursa olsun doğrudur.
     */
    f.post('/panel/time-blocks', async (req, reply) => {
      const { claims, db } = await requireStaff(d, req, ['OWNER']);
      const common = {
        staffId: z.uuid().nullable().default(null),
        kind: Kind.optional(),
        reason: z.string().trim().max(200).optional(),
        policy: Policy,
      };
      const body = z
        .union([
          z.object({ ...common, start: When, end: When, allDay: z.boolean().optional() }),
          z.object({ ...common, date: Day, endDate: Day.optional(), startMin: Minute.optional(), endMin: EndMinute.optional() }),
        ])
        .parse(req.body);
      let range: { start: Date; end: Date; allDay: boolean };
      if ('date' in body) {
        const tz = await db.run(async (tx) => (await tx.shop.findUniqueOrThrow({ where: { id: db.shopId }, select: { timezone: true } })).timezone);
        const last = body.endDate ?? body.date;
        if (last < body.date) throw new RangeError('endDate, date\'ten önce olamaz');
        if ((body.startMin === undefined) !== (body.endMin === undefined)) throw new RangeError('startMin ve endMin birlikte verilmeli');
        range =
          body.startMin !== undefined && body.endMin !== undefined
            ? { start: new Date(localToUtc(body.date, body.startMin, tz)), end: new Date(localToUtc(last, body.endMin, tz)), allDay: false }
            : { start: new Date(dayBounds(body.date, tz).start), end: new Date(dayBounds(last, tz).end), allDay: true };
      } else {
        range = { start: body.start, end: body.end, allDay: body.allDay ?? false };
      }
      const r = await closeRange(db, { staffId: body.staffId, kind: body.kind, reason: body.reason, policy: body.policy, ...range, actorId: claims.sub });
      if (!r.ok) return reply.code(409).send({ error: 'HAS_APPOINTMENTS', conflicts: r.conflicts.map(conflictView) });
      return reply.code(201).send({ id: r.block.id, canceled: r.canceled, kept: r.kept });
    });

    f.delete('/panel/time-blocks/:id', async (req, reply) => {
      const { claims, db } = await requireStaff(d, req, ['OWNER']);
      const { id } = z.object({ id: z.uuid() }).parse(req.params);
      const r = await deleteTimeBlock(db, { id, actorId: claims.sub });
      if (!r) throw new HttpError(404, 'NOT_FOUND');
      return reply.code(204).send();
    });

    f.post('/panel/time-blocks/reopen', async (req) => {
      const { claims, db } = await requireStaff(d, req, ['OWNER']);
      const body = z.object({ staffId: z.uuid().nullable().default(null), start: When, end: When }).parse(req.body);
      return reopenRangeTx(db, { ...body, actorId: claims.sub });
    });

    f.put('/panel/weekdays/:weekday', async (req, reply) => {
      const { claims, db } = await requireStaff(d, req, ['OWNER']);
      const { weekday } = z.object({ weekday: z.coerce.number().int().min(1).max(7) }).parse(req.params);
      const body = z.object({ isOpen: z.boolean(), staffId: z.uuid().nullable().default(null), policy: Policy }).parse(req.body);
      const r = await setWeekdayOpen(db, { ...body, weekday, actorId: claims.sub });
      if (!r.ok) return reply.code(409).send({ error: 'HAS_APPOINTMENTS', conflicts: r.conflicts.map(conflictView) });
      return { weekday, isOpen: body.isOpen, canceled: r.canceled, kept: r.kept };
    });

    // Dükkânın haftalık saatleri: { days: [{ weekday, isOpen, intervals: [{ startMin, endMin }] }], policy }.
    // Yeni saatlerin dışında kalan ileriki randevu varsa 409 HAS_APPOINTMENTS (panel "koru / iptal et" sorar).
    f.put('/panel/hours', async (req, reply) => {
      const { claims, db } = await requireStaff(d, req, ['OWNER']);
      const body = z
        .object({
          days: z
            .array(
              z.object({
                weekday: z.number().int().min(1).max(7),
                isOpen: z.boolean(),
                intervals: z.array(z.object({ startMin: Minute, endMin: EndMinute })).max(3),
              }),
            )
            .min(1)
            .max(7),
          policy: Policy,
        })
        .parse(req.body);
      const r = await setShopHours(db, { ...body, actorId: claims.sub, now: nowOf(d) });
      if (!r.ok) return reply.code(409).send({ error: 'HAS_APPOINTMENTS', conflicts: r.conflicts.map(conflictView) });
      return { changed: r.changed, canceled: r.canceled, kept: r.kept };
    });

    // ───────────── şifre ─────────────

    f.post('/panel/me/password', async (req, reply) => {
      const { claims, db } = await requireStaff(d, req, undefined, { allowTemporaryPassword: true });
      const body = z.object({ currentPassword: z.string().min(1).max(200), newPassword: z.string().min(1).max(200) }).parse(req.body);
      await changePassword(db, claims.sub, body.currentPassword, body.newPassword);
      return reply.code(204).send();
    });

    // ───────────── hizmetler ve çalışanlar ─────────────

    const ServiceBody = z.object({
      name: z.string().trim().min(2).max(60),
      durationMin: z.number().int().min(5).max(480).refine((v) => v % 5 === 0, '5 dakikanın katı olmalı'),
      priceMinor: z.number().int().min(0).max(10_000_000),
      isActive: z.boolean().default(true),
      staffIds: z.array(z.uuid()).max(100).nullable().default(null),
    });
    const StaffBody = z.object({
      name: z.string().trim().min(2).max(40),
      color: z.enum(STAFF_COLORS).nullable().default(null),
      isActive: z.boolean().default(true),
      serviceIds: z.array(z.uuid()).max(200).default([]),
      policy: z.enum(['REJECT', 'CANCEL_AND_NOTIFY']).default('REJECT'),
    });
    const Order = z.object({ ids: z.array(z.uuid()).min(1).max(200) });

    f.get('/panel/catalog', async (req) => {
      const { db } = await requireStaff(d, req);
      return getCatalog(db, nowOf(d));
    });

    f.post('/panel/services', async (req, reply) => {
      const { claims, db } = await requireStaff(d, req, ['OWNER']);
      const s = await saveService(db, null, ServiceBody.parse(req.body), claims.sub);
      return reply.code(201).send({ id: s.id });
    });

    f.patch('/panel/services/:id', async (req) => {
      const { claims, db } = await requireStaff(d, req, ['OWNER']);
      const { id } = z.object({ id: z.uuid() }).parse(req.params);
      const s = await saveService(db, id, ServiceBody.parse(req.body), claims.sub);
      return { id: s.id };
    });

    f.delete('/panel/services/:id', async (req, reply) => {
      const { claims, db } = await requireStaff(d, req, ['OWNER']);
      const { id } = z.object({ id: z.uuid() }).parse(req.params);
      await deleteService(db, id, claims.sub);
      return reply.code(204).send();
    });

    f.put('/panel/services/order', async (req, reply) => {
      const { claims, db } = await requireStaff(d, req, ['OWNER']);
      await reorder(db, 'service', Order.parse(req.body).ids, claims.sub);
      return reply.code(204).send();
    });

    f.post('/panel/staff', async (req, reply) => {
      const { claims, db } = await requireStaff(d, req, ['OWNER']);
      const { policy, ...body } = StaffBody.parse(req.body);
      const r = await saveStaff(db, null, body, policy, claims.sub, nowOf(d));
      return reply.code(201).send({ id: r.ok ? r.staff.id : null });
    });

    f.patch('/panel/staff/:id', async (req, reply) => {
      const { claims, db } = await requireStaff(d, req, ['OWNER']);
      const { id } = z.object({ id: z.uuid() }).parse(req.params);
      const { policy, ...body } = StaffBody.parse(req.body);
      const r = await saveStaff(db, id, body, policy, claims.sub, nowOf(d));
      if (!r.ok) return reply.code(409).send({ error: 'HAS_APPOINTMENTS', conflicts: r.conflicts.map(conflictView) });
      return { id: r.staff.id, canceled: r.canceled };
    });

    f.delete('/panel/staff/:id', async (req, reply) => {
      const { claims, db } = await requireStaff(d, req, ['OWNER']);
      const { id } = z.object({ id: z.uuid() }).parse(req.params);
      await deleteStaff(db, id, claims.sub);
      return reply.code(204).send();
    });

    f.put('/panel/staff/order', async (req, reply) => {
      const { claims, db } = await requireStaff(d, req, ['OWNER']);
      await reorder(db, 'staff', Order.parse(req.body).ids, claims.sub);
      return reply.code(204).send();
    });

    f.put('/panel/staff/:id/account', async (req) => {
      const { claims, db } = await requireStaff(d, req, ['OWNER']);
      const { id } = z.object({ id: z.uuid() }).parse(req.params);
      const body = z.object({ email: z.email().max(200) }).parse(req.body);
      return setStaffAccount(db, id, body.email, claims.sub);
    });

    f.delete('/panel/staff/:id/account', async (req, reply) => {
      const { claims, db } = await requireStaff(d, req, ['OWNER']);
      const { id } = z.object({ id: z.uuid() }).parse(req.params);
      await disableStaffAccount(db, id, claims.sub);
      return reply.code(204).send();
    });

    // ───────────── dükkân ayarları ─────────────

    const settingsOf = (db: Parameters<typeof getSettings>[0]) => getSettings(db, { now: nowOf(d), publicUrl: process.env.PUBLIC_URL?.replace(/\/+$/, '') || null, env: process.env });

    f.get('/panel/settings', async (req) => {
      const { db } = await requireStaff(d, req);
      return settingsOf(db);
    });

    f.patch('/panel/settings', async (req) => {
      const { claims, db } = await requireStaff(d, req, ['OWNER']);
      const body = z
        .object({
          name: z.string().trim().min(2).max(60),
          phone: z.string().max(30).nullable(),
          address: z.string().max(200).nullable(),
          bookingLeadMin: z.number().int().min(0).max(7 * 24 * 60),
          pushOnlyReminder1h: z.boolean(),
          bookingHorizonDays: z.number().int().min(1).max(365),
          slotStepMin: z.number().int().refine((v) => (SLOT_STEPS as readonly number[]).includes(v), `Saat aralığı ${SLOT_STEPS.join(', ')} dakikadan biri olmalı`),
          notifyChannels: z.array(z.enum(CHANNELS)).min(1).max(CHANNELS.length),
          location: z
            .object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180), mapsUrl: z.string().max(MAPS_URL_MAX).nullable().optional() })
            .nullable(),
        })
        .partial()
        .parse(req.body);
      await updateSettings(db, body, claims.sub);
      return settingsOf(db);
    });

    // Logo: gövde resmin kendisi (Content-Type image/png | image/jpeg | image/webp), en çok 512 KB
    f.addContentTypeParser(LOGO_MIME as unknown as string[], { parseAs: 'buffer', bodyLimit: LOGO_MAX_BYTES + 1024 }, (_req, body, done) => done(null, body));
    f.put('/panel/settings/logo', { bodyLimit: LOGO_MAX_BYTES + 1024 }, async (req) => {
      const { claims, db } = await requireStaff(d, req, ['OWNER']);
      const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
      if (!Buffer.isBuffer(req.body)) throw new HttpError(415, 'LOGO_UNSUPPORTED');
      await saveLogo(db, { bytes: new Uint8Array(req.body), declaredType: type, actorId: claims.sub });
      return settingsOf(db);
    });
    f.delete('/panel/settings/logo', async (req) => {
      const { claims, db } = await requireStaff(d, req, ['OWNER']);
      await removeLogo(db, claims.sub);
      return settingsOf(db);
    });

    // Google Haritalar bağlantısı ya da koordinattan konum (kaydetmez; berber önizleyip kaydeder).
    // Kısa bağlantılar (maps.app.goo.gl) için sunucu Google'a gider: kullanıcı başına dakikada 20.
    const resolves = new Limiter(20, 60_000);
    f.post('/panel/settings/location/resolve', async (req) => {
      const { claims } = await requireStaff(d, req, ['OWNER']);
      const body = z.object({ input: z.string().trim().min(3).max(2000) }).parse(req.body);
      const wait = resolves.check(claims.sub);
      if (wait) throw new HttpError(429, 'TOO_MANY_REQUESTS', { retryAfterSec: wait });
      resolves.hit(claims.sub);
      return resolveMapsInput(body.input, d.mapsFetch);
    });

    f.get('/panel/settings/slug-check', async (req) => {
      const { db } = await requireStaff(d, req, ['OWNER']);
      const q = z.object({ slug: z.string().max(80) }).parse(req.query);
      return checkSlug(db, q.slug);
    });

    f.put('/panel/settings/slug', async (req) => {
      const { claims, db } = await requireStaff(d, req, ['OWNER']);
      const body = z.object({ slug: z.string().max(80) }).parse(req.body);
      await changeSlug(db, body.slug, claims.sub);
      return settingsOf(db);
    });
  };
}
