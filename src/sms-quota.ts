/**
 * Dükkânın aylık SMS hakkı. Süper Admin dükkâna özel bir sayı verebilir (Shop.smsQuotaOverride); vermediyse planın
 * kotası (Plan.smsQuotaMonthly) geçerlidir; ikisi de yoksa sınır yoktur.
 *
 * Hakka sayılan: bu ay gönderilen hatırlatma / onay / iptal SMS'leri (uzun mesaj kaç SMS tuttuysa) ve müşteri
 * doğrulama kodları. Hak bitince işçi hatırlatma / onay / iptal SMS'ini göndermez (SKIPPED, SMS_QUOTA); doğrulama
 * kodları her zaman gider (yoksa müşteri online randevu alamaz), bildirim (Web Push) ve WhatsApp hakka girmez.
 * Ay, platform saatine göre (Europe/Istanbul) takvim ayıdır.
 */
import type { PrismaClient } from '../generated/prisma/client';
import type { Tx } from './tenant';

export const SMS_TZ = 'Europe/Istanbul';
export const SMS_WARN_RATIO = 0.8;

/** Kalan hakka göre durum: planı da özel hakkı da yoksa null; %80'e kadar rahat, sonra dolmak üzere, hak dolunca bitti. */
export type SmsLevel = 'ok' | 'warn' | 'over';
export function smsLevel(used: number, quota: number | null): SmsLevel | null {
  if (quota === null) return null;
  if (used >= quota) return 'over'; // 0 hak: hiç SMS gitmez
  return used >= quota * SMS_WARN_RATIO ? 'warn' : 'ok';
}

export type QuotaSource = 'shop' | 'plan' | null;
export function effectiveSmsQuota(override: number | null | undefined, planQuota: number | null | undefined): { quota: number | null; source: QuotaSource } {
  if (override !== null && override !== undefined) return { quota: override, source: 'shop' };
  if (planQuota !== null && planQuota !== undefined) return { quota: planQuota, source: 'plan' };
  return { quota: null, source: null };
}

type Db = PrismaClient | Tx;

/**
 * Bir dükkânın bu ay hakkından düşülen SMS. reserved: işçinin şu an gönderdiği (hakkından ayrılmış) SMS'ler de sayılır,
 * böylece aynı anda giden birkaç mesaj hakkı aşamaz.
 */
export async function smsUsedForShop(db: Db, shopId: string, now: Date, reserved = false): Promise<number> {
  const [r] = await db.$queryRaw<{ used: number }[]>`
    WITH m AS (SELECT (date_trunc('month', ${now}::timestamptz AT TIME ZONE ${SMS_TZ}) AT TIME ZONE ${SMS_TZ}) AS m0)
    SELECT (
      COALESCE((SELECT SUM(COALESCE(j."smsParts", 1)) FROM "NotificationJob" j, m
                WHERE j."shopId" = ${shopId}::uuid AND j.channel = 'SMS'
                  AND ((j.status = 'SENT' AND j."sentAt" >= m.m0) OR (${reserved} AND j.status = 'SENDING' AND j."smsParts" IS NOT NULL))), 0)
      + (SELECT COUNT(*) FROM "OtpCode" o, m WHERE o."shopId" = ${shopId}::uuid AND o.channel = 'SMS' AND o."createdAt" >= m.m0)
    )::int AS used`;
  return r?.used ?? 0;
}

/** Dükkânın şu anki hakkı (özel ya da planın). */
export async function shopSmsQuota(db: Db, shopId: string): Promise<{ quota: number | null; source: QuotaSource; planQuota: number | null }> {
  const s = await db.shop.findUniqueOrThrow({
    where: { id: shopId },
    select: { smsQuotaOverride: true, subscription: { select: { plan: { select: { smsQuotaMonthly: true } } } } },
  });
  const planQuota = s.subscription?.plan?.smsQuotaMonthly ?? null;
  return { ...effectiveSmsQuota(s.smsQuotaOverride, planQuota), planQuota };
}
