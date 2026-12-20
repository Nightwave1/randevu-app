/**
 * Berber paneli: dükkân ayarları. Bilgiler (ad, telefon, adres, haritadaki yer; logo src/logo.ts'te), müşteri bağlantısı (adres / slug), randevu kuralları
 * (en erken, en geç, saat aralığı) ve bildirim kanalı. Kiracı bağlamında (RLS) çalışır; dükkân kayıtları ve eski
 * adresler herkese okunur olduğu için adresin başka dükkânda kullanılıp kullanılmadığı buradan görülebilir.
 *
 * Adres değişince eski adres ShopSlugAlias'a düşer ve müşteri sayfası yeni adrese yönlendirir (301). QR kodu adrese
 * değil değişmeyen kısa koda bağlıdır (/q/<kısa kod>), basılı QR'lar bozulmaz. Dükkân kendi eski adresine dönebilir.
 */
import type { Prisma } from '../generated/prisma/client';
import { normalizeShopPhone } from './api/phone';
import { HttpError } from './api/errors';
import { slugProblem } from './admin/slug';
import { bump, publish } from './calendar.service';
import { render, renderPush, smsParts } from './notify/templates';
import { pushCustomerCount } from './push.service';
import { inOrder } from './tenant';
import { rerouteJobs } from './channels';
import type { TenantDb } from './tenant';
import { addDays, localDateOf, localToUtc } from './availability';
import { checkLocation } from './maps';

export const CHANNELS = ['SMS', 'WHATSAPP'] as const;
export const SLOT_STEPS = [5, 10, 15, 20, 30, 60] as const;
type Channel = (typeof CHANNELS)[number];

export interface SettingsPatch {
  name?: string;
  phone?: string | null;
  address?: string | null;
  bookingLeadMin?: number;
  bookingHorizonDays?: number;
  slotStepMin?: number;
  notifyChannels?: Channel[];
  pushOnlyReminder1h?: boolean;
  /** Google Haritalar konumu; null kaldırır */
  location?: { latitude: number; longitude: number; mapsUrl?: string | null } | null;
}

/** Platformda hangi kanalların gerçekten bağlı olduğu (.env): dükkân tercih etse de bağlı değilse SMS'e düşer. */
export function channelStatus(env: NodeJS.ProcessEnv) {
  const sms = (env.SMS_PROVIDER ?? 'console').toLowerCase();
  const wa = (env.WHATSAPP_PROVIDER ?? 'none').toLowerCase();
  return {
    SMS: { available: sms !== 'none', live: sms === 'netgsm' },
    WHATSAPP: { available: wa !== 'none', live: wa === 'cloud' },
    // Ücretsiz bildirim: VAPID anahtarları varsa müşteri sayfasında "Bildirimleri aç" görünür
    WEB_PUSH: { available: Boolean(env.VAPID_PUBLIC_KEY?.trim() && env.VAPID_PRIVATE_KEY?.trim()), live: true },
  };
}

const SELECT = {
  id: true,
  name: true,
  slug: true,
  shortCode: true,
  phone: true,
  address: true,
  logoUrl: true,
  latitude: true,
  longitude: true,
  mapsUrl: true,
  timezone: true,
  currency: true,
  isPublished: true,
  bookingLeadMin: true,
  bookingHorizonDays: true,
  slotStepMin: true,
  notifyChannels: true,
  pushOnlyReminder1h: true,
} as const;

export async function getSettings(db: TenantDb, p: { now: Date; publicUrl: string | null; env: NodeJS.ProcessEnv }) {
  return db.run(async (tx) => {
    const [shop, aliases, service, staff, pushCustomers, smsSaved, byChannel] = await inOrder(
      () => tx.shop.findUniqueOrThrow({ where: { id: db.shopId }, select: SELECT }),
      () => tx.shopSlugAlias.findMany({ where: { shopId: db.shopId }, orderBy: { createdAt: 'desc' }, select: { slug: true } }),
      () => tx.service.findFirst({ where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }], select: { name: true } }),
      () => tx.staff.findFirst({ where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }], select: { name: true } }),
      () => pushCustomerCount(tx),
      // Son 30 günde bildirim gittiği için gönderilmeyen 1 saat önceki SMS / WhatsApp
      () => tx.notificationJob.count({ where: { status: 'SKIPPED', lastError: 'PUSH_SENT', runAt: { gte: new Date(+p.now - 30 * 864e5) } } }),
      // Mesajlarını WhatsApp'tan / SMS'ten almayı seçen müşteriler
      () => tx.customer.groupBy({ by: ['notifyChannel'], where: { notifyChannel: { not: null } }, _count: { _all: true } }),
    );
    const chose = (c: 'SMS' | 'WHATSAPP') => byChannel.find((r) => r.notifyChannel === c)?._count._all ?? 0;
    // Müşteriye giden mesajın örneği: yarın 14:30, ilk hizmet ve ilk çalışanla
    const base = p.publicUrl ?? '';
    const tomorrow = addDays(localDateOf(+p.now, shop.timezone), 1);
    const sample = {
      shopName: shop.name,
      timezone: shop.timezone,
      startsAt: new Date(localToUtc(tomorrow, 14 * 60 + 30, shop.timezone)),
      serviceName: service?.name ?? 'Saç kesimi',
      staffName: staff?.name ?? shop.name,
      manageUrl: `${base}/r/ZPSmWnhYRhyu3p7fDTs09g`,
      bookUrl: `${base}/${shop.slug}`,
      now: p.now,
    };
    const preview = (['CONFIRMATION', 'REMINDER_24H'] as const).map((kind) => {
      const text = render({ ...sample, kind }).text;
      return { kind, text, smsParts: smsParts(text) };
    });
    const pushPreview = renderPush({ ...sample, kind: 'REMINDER_1H', now: new Date(+sample.startsAt - 60 * 60_000) });
    return {
      shop,
      aliases: aliases.map((a) => a.slug),
      publicUrl: p.publicUrl,
      channels: channelStatus(p.env),
      preview,
      push: { customers: pushCustomers, smsSavedLast30: smsSaved, preview: { title: pushPreview.title, body: pushPreview.body } },
      choices: { whatsapp: chose('WHATSAPP'), sms: chose('SMS') },
    };
  });
}

export async function updateSettings(db: TenantDb, patch: SettingsPatch, actorId: string) {
  const shopId = db.shopId;
  const data: Prisma.ShopUpdateInput = {};
  if (patch.name !== undefined) data.name = patch.name.trim();
  if (patch.address !== undefined) data.address = patch.address?.trim() || null;
  if (patch.location !== undefined) {
    const loc = patch.location ? checkLocation(patch.location) : { latitude: null, longitude: null, mapsUrl: null };
    Object.assign(data, loc);
  }
  if (patch.phone !== undefined) {
    if (patch.phone === null || patch.phone.trim() === '') data.phone = null;
    else {
      const phone = normalizeShopPhone(patch.phone);
      if (!phone) throw new HttpError(400, 'INVALID_PHONE');
      data.phone = phone;
    }
  }
  if (patch.bookingLeadMin !== undefined) data.bookingLeadMin = patch.bookingLeadMin;
  if (patch.bookingHorizonDays !== undefined) data.bookingHorizonDays = patch.bookingHorizonDays;
  if (patch.slotStepMin !== undefined) data.slotStepMin = patch.slotStepMin;
  if (patch.pushOnlyReminder1h !== undefined) data.pushOnlyReminder1h = patch.pushOnlyReminder1h;
  if (patch.notifyChannels !== undefined) {
    if (patch.notifyChannels.length === 0 || new Set(patch.notifyChannels).size !== patch.notifyChannels.length) throw new HttpError(400, 'INVALID_CHANNELS');
    data.notifyChannels = patch.notifyChannels;
  }

  return db.run(async (tx) => {
    const before = await tx.shop.findUniqueOrThrow({ where: { id: shopId }, select: SELECT });
    const lead = patch.bookingLeadMin ?? before.bookingLeadMin;
    const horizon = patch.bookingHorizonDays ?? before.bookingHorizonDays;
    // En erken, en geçten önce olmalı (yoksa hiç saat kalmaz)
    if (lead >= horizon * 24 * 60) throw new HttpError(400, 'INVALID_RULES');

    const shop = await tx.shop.update({ where: { id: shopId }, data, select: SELECT });
    const changed = (Object.keys(data) as (keyof typeof before)[]).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(shop[k]));
    if (changed.length === 0) return shop;

    // Kanal değişince sıradaki mesajlar da yeni ayarla gider: WhatsApp kapandıysa herkese SMS, açıldıysa her müşteriye
    // kendi seçtiği kanaldan (işçi gerekirse yine SMS'e düşer). Push işleri (WEB_PUSH) bu kurala girmez.
    if (changed.includes('notifyChannels')) await rerouteJobs(tx, shop.notifyChannels);
    await tx.auditLog.create({
      data: {
        shopId,
        actorId,
        action: 'shop.settings',
        entity: 'Shop',
        entityId: shopId,
        data: Object.fromEntries(changed.map((k) => [k, { from: before[k], to: shop[k] }])) as Prisma.InputJsonValue,
      },
    });
    // Kurallar ya da ad değişince müşteri ekranı saatleri ve bilgileri yeniler
    const { scheduleVersion } = await bump(tx, shopId);
    await publish(tx, shopId, { type: 'availability.changed', settings: changed, version: scheduleVersion });
    return shop;
  });
}

/** Yeni adres uygun mu: biçim, ayrılmış adlar, başka dükkânın adresi ya da eski adresi. Kendi eski adresi uygundur. */
export async function checkSlug(db: TenantDb, raw: string) {
  const slug = raw.trim().toLowerCase();
  const problem = slugProblem(slug);
  if (problem) return { slug, ok: false, problem };
  return db.run(async (tx) => {
    const [shop, alias] = await inOrder(
      () => tx.shop.findUnique({ where: { slug }, select: { id: true } }),
      () => tx.shopSlugAlias.findUnique({ where: { slug }, select: { shopId: true } }),
    );
    if (shop?.id === db.shopId) return { slug, ok: false, problem: 'Şu anki adresin zaten bu', current: true };
    if (shop || (alias && alias.shopId !== db.shopId)) {
      for (let i = 2; i < 30; i++) {
        const s = `${slug.slice(0, 37)}-${i}`;
        const [a, b] = await inOrder(
          () => tx.shop.findUnique({ where: { slug: s }, select: { id: true } }),
          () => tx.shopSlugAlias.findUnique({ where: { slug: s }, select: { shopId: true } }),
        );
        if (!a && (!b || b.shopId === db.shopId)) return { slug, ok: false, problem: 'Bu adres başka bir dükkânda', suggestion: s };
      }
      return { slug, ok: false, problem: 'Bu adres başka bir dükkânda' };
    }
    return { slug, ok: true, ownAlias: !!alias };
  });
}

export async function changeSlug(db: TenantDb, raw: string, actorId: string) {
  const shopId = db.shopId;
  const slug = raw.trim().toLowerCase();
  const problem = slugProblem(slug);
  if (problem) throw new HttpError(400, 'INVALID_SLUG', { message: problem });
  try {
    return await db.run(async (tx) => {
      const current = await tx.shop.findUniqueOrThrow({ where: { id: shopId }, select: { slug: true } });
      if (current.slug === slug) return { slug, previous: null };
      const [other, alias] = await inOrder(
        () => tx.shop.findUnique({ where: { slug }, select: { id: true } }),
        () => tx.shopSlugAlias.findUnique({ where: { slug }, select: { shopId: true } }),
      );
      if (other || (alias && alias.shopId !== shopId)) throw new HttpError(409, 'SLUG_TAKEN');
      if (alias) await tx.shopSlugAlias.delete({ where: { slug } }); // kendi eski adresine dönüyor
      await tx.shopSlugAlias.create({ data: { slug: current.slug, shopId } });
      await tx.shop.update({ where: { id: shopId }, data: { slug } });
      await tx.auditLog.create({ data: { shopId, actorId, action: 'shop.slug', entity: 'Shop', entityId: shopId, data: { from: current.slug, to: slug } } });
      return { slug, previous: current.slug };
    });
  } catch (e) {
    // Aynı anda başka bir dükkân aynı adresi aldıysa
    if ((e as { code?: string }).code === 'P2002') throw new HttpError(409, 'SLUG_TAKEN');
    throw e;
  }
}
