/**
 * Süper Admin ekranlarının okuma sorguları: dükkân listesi, özet kartlar, dükkân ayrıntısı, ödemeler, aylık gelir,
 * sistem durumu. Durum (Deneme / Aktif / Ödeme gecikti / Pasif) veritabanında değil, her istekte tarihlerden
 * hesaplanır (src/api/subscription.ts); bu yüzden durum filtresi sorgudan sonra uygulanır.
 *
 * Aylar ve günler platformun saat dilimine göre sayılır (Europe/Istanbul).
 */
import type { PrismaClient } from '../../generated/prisma/client';
import { addDays, localDateOf, localToUtc } from '../availability';
import { HttpError } from '../api/errors';
import { effectiveStatus } from '../api/subscription';
import type { EffectiveStatus } from '../api/subscription';
import { endOf } from './billing';
import { effectiveSmsQuota, smsLevel } from '../sms-quota';
import type { QuotaSource, SmsLevel } from '../sms-quota';

export const PLATFORM_TZ = 'Europe/Istanbul';
const DAY = 86_400_000;

/** Platform saatine göre ayın ilk anı; offset ile önceki / sonraki aylar. */
export function monthStart(now: Date, offset = 0): Date {
  const [y, m] = localDateOf(now.getTime(), PLATFORM_TZ).split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + offset, 1));
  return new Date(localToUtc(d.toISOString().slice(0, 10), 0, PLATFORM_TZ));
}

const monthKey = (d: Date) => localDateOf(d.getTime(), PLATFORM_TZ).slice(0, 7);

// ───────────────────────── SMS kullanımı ─────────────────────────

// Durum kuralı ve dükkânın hakkı tek yerde (işçi de aynı kuralla SMS'i durdurur)
export { SMS_WARN_RATIO, smsLevel } from '../sms-quota';
export type { SmsLevel } from '../sms-quota';

/** Bütün dükkânların bu ayki kotaya sayılan SMS'i, tek sorguda (dükkân listesi için). smsUsage ile aynı kural. */
export async function smsUsedThisMonth(system: PrismaClient, now: Date): Promise<Map<string, number>> {
  const m0 = monthStart(now);
  const m1 = monthStart(now, 1);
  const rows = await system.$queryRaw<{ shopId: string; used: number }[]>`
    SELECT "shopId", SUM(n)::int AS used FROM (
      SELECT "shopId", COALESCE("smsParts", 1) AS n FROM "NotificationJob"
      WHERE channel = 'SMS' AND status = 'SENT' AND "sentAt" >= ${m0} AND "sentAt" < ${m1}
      UNION ALL
      SELECT "shopId", 1 FROM "OtpCode" WHERE channel = 'SMS' AND "createdAt" >= ${m0} AND "createdAt" < ${m1}
    ) t GROUP BY 1`;
  return new Map(rows.map((r) => [r.shopId, r.used]));
}

/** Bir dükkânın ayda kullandığı SMS: hatırlatma / onay / iptal SMS'leri (parça sayısıyla) ve doğrulama kodları. */
export interface SmsMonth {
  month: string; // 2026-12
  used: number;
}

export interface SmsUsage {
  month: string;
  /** Dükkânın aylık SMS hakkı (özel ya da planın); ikisi de yoksa null (sınır yok) */
  quota: number | null;
  /** Hak nereden: Süper Admin'in verdiği özel sayı ya da planın kotası */
  source: QuotaSource;
  planQuota: number | null;
  /** Bu hızla hakkın biteceği gün (bu ay içinde bitecekse) */
  exhaustsAt: Date | null;
  /** Kotaya sayılan SMS: bildirim SMS'lerinin parçaları + doğrulama kodları */
  used: number;
  level: SmsLevel | null;
  remaining: number | null;
  over: number;
  /** Bu hızla ay sonunda (ayın en az %10'u geçtiyse) */
  projected: number | null;
  breakdown: {
    reminders: number; // mesaj (24 saat + 1 saat önce)
    confirmations: number;
    cancellations: number;
    notificationParts: number; // bu mesajların tuttuğu SMS (uzun mesaj 2–3)
    otp: number; // doğrulama kodu (her biri 1 SMS)
    whatsapp: number; // kotaya dahil değil
    push: number; // ücretsiz bildirim
    savedByPush: number; // "1 saat önceki SMS'i gönderme" ayarıyla gönderilmeyen
    blockedByQuota: number; // hak bittiği için gönderilmeyen
  };
  history: SmsMonth[]; // son 6 ay, eskiden yeniye (bu ay dahil)
}

export async function smsUsage(
  system: PrismaClient,
  shopId: string,
  q: { quota: number | null; source: QuotaSource; planQuota: number | null },
  now: Date,
): Promise<SmsUsage> {
  const quota = q.quota;
  const from = monthStart(now, -5);
  const m0 = monthStart(now);
  const m1 = monthStart(now, 1);
  const [jobs, otp, saved, blocked] = await Promise.all([
    system.$queryRaw<{ month: string; channel: string; kind: string; messages: number; parts: number }[]>`
      SELECT to_char("sentAt" AT TIME ZONE ${PLATFORM_TZ}, 'YYYY-MM') AS month, channel::text AS channel, kind::text AS kind,
             COUNT(*)::int AS messages, SUM(COALESCE("smsParts", 1))::int AS parts
      FROM "NotificationJob"
      WHERE "shopId" = ${shopId}::uuid AND status = 'SENT' AND "sentAt" >= ${from} AND "sentAt" < ${m1}
      GROUP BY 1, 2, 3`,
    // Doğrulama kodları: SMS ile gidenler hakka sayılır, WhatsApp ile gidenler sayılmaz (ayrıca gösterilir)
    system.$queryRaw<{ month: string; channel: string; count: number }[]>`
      SELECT to_char("createdAt" AT TIME ZONE ${PLATFORM_TZ}, 'YYYY-MM') AS month, channel::text AS channel, COUNT(*)::int AS count
      FROM "OtpCode"
      WHERE "shopId" = ${shopId}::uuid AND "createdAt" >= ${from} AND "createdAt" < ${m1}
      GROUP BY 1, 2`,
    system.notificationJob.count({ where: { shopId, status: 'SKIPPED', lastError: 'PUSH_SENT', runAt: { gte: m0, lt: m1 } } }),
    system.notificationJob.count({ where: { shopId, status: 'SKIPPED', lastError: 'SMS_QUOTA', runAt: { gte: m0, lt: m1 } } }),
  ]);
  const key = monthKey(now);
  const codes = (m: string, channel: string) => otp.find((o) => o.month === m && o.channel === channel)?.count ?? 0;
  const usedIn = (m: string) => jobs.filter((j) => j.month === m && j.channel === 'SMS').reduce((n, j) => n + j.parts, 0) + codes(m, 'SMS');
  const msgs = (channel: string, kinds: string[]) =>
    jobs.filter((j) => j.month === key && j.channel === channel && kinds.includes(j.kind)).reduce((n, j) => n + j.messages, 0);
  const all = ['CONFIRMATION', 'REMINDER_24H', 'REMINDER_1H', 'CANCELED_BY_SHOP'];
  const used = usedIn(key);
  const elapsed = (now.getTime() - m0.getTime()) / (m1.getTime() - m0.getTime());
  const projected = elapsed >= 0.1 && elapsed < 1 ? Math.round(used / elapsed) : null;
  // Bu hızla hak ne zaman biter: kullanım hızı = used / geçen süre
  const exhaustsAt =
    projected !== null && quota !== null && used > 0 && used < quota && projected > quota
      ? new Date(m0.getTime() + (quota / used) * (now.getTime() - m0.getTime()))
      : null;
  return {
    month: key,
    quota,
    source: q.source,
    planQuota: q.planQuota,
    exhaustsAt,
    used,
    level: smsLevel(used, quota),
    remaining: quota === null ? null : Math.max(0, quota - used),
    over: quota === null ? 0 : Math.max(0, used - quota),
    projected,
    breakdown: {
      reminders: msgs('SMS', ['REMINDER_24H', 'REMINDER_1H']),
      confirmations: msgs('SMS', ['CONFIRMATION']),
      cancellations: msgs('SMS', ['CANCELED_BY_SHOP']),
      notificationParts: jobs.filter((j) => j.month === key && j.channel === 'SMS').reduce((n, j) => n + j.parts, 0),
      otp: codes(key, 'SMS'),
      whatsapp: msgs('WHATSAPP', all) + codes(key, 'WHATSAPP'),
      push: msgs('WEB_PUSH', all),
      savedByPush: saved,
      blockedByQuota: blocked,
    },
    history: Array.from({ length: 6 }, (_, i) => {
      const m = monthKey(monthStart(now, i - 5));
      return { month: m, used: usedIn(m) };
    }),
  };
}

// ───────────────────────── dükkân listesi ─────────────────────────

export interface ShopRow {
  id: string;
  name: string;
  slug: string;
  isPublished: boolean;
  createdAt: Date;
  staffCount: number;
  owner: { name: string; email: string; lastLoginAt: Date | null } | null;
  plan: { id: string; name: string } | null;
  status: EffectiveStatus;
  suspended: boolean;
  end: { kind: string; at: Date | null };
  lastPayment: { at: Date; status: string; amountMinor: number } | null;
  appointmentsThisMonth: number;
  /** Bu ayki SMS: kotaya sayılan, plan kotası (planı yoksa null) ve duruma göre işaret */
  sms: { used: number; quota: number | null; level: SmsLevel | null; custom: boolean };
}

/** SMS süzgeci: dolmak üzere, aşıldı ya da ikisi (ilgilenilmesi gerekenler) */
export type SmsFilter = 'warn' | 'over' | 'attention';

export async function listShops(
  system: PrismaClient,
  p: { q?: string; status?: EffectiveStatus; sms?: SmsFilter },
  now: Date,
): Promise<{ shops: ShopRow[]; smsCounts: { warn: number; over: number } }> {
  const q = p.q?.trim();
  const digits = q?.replace(/\D/g, '') ?? '';
  const shops = await system.shop.findMany({
    where: q
      ? {
          OR: [
            { name: { contains: q, mode: 'insensitive' } },
            { slug: { contains: q.toLowerCase() } },
            { users: { some: { email: { contains: q.toLowerCase() } } } },
            ...(digits.length >= 4 ? [{ phone: { contains: digits.slice(-10) } }] : []),
          ],
        }
      : {},
    orderBy: { createdAt: 'desc' },
    include: {
      subscription: { include: { plan: { select: { id: true, name: true, smsQuotaMonthly: true } } } },
      users: { where: { role: 'OWNER' }, orderBy: { createdAt: 'asc' }, take: 1, select: { name: true, email: true, lastLoginAt: true } },
      _count: { select: { staff: { where: { isActive: true } } } },
    },
    take: 1000,
  });
  const ids = shops.map((s) => s.id);
  const [payments, counts, smsUsed] = await Promise.all([
    system.payment.findMany({
      where: { shopId: { in: ids } },
      distinct: ['shopId'],
      orderBy: [{ shopId: 'asc' }, { createdAt: 'desc' }],
      select: { shopId: true, createdAt: true, paidAt: true, status: true, amountMinor: true },
    }),
    system.appointment.groupBy({
      by: ['shopId'],
      where: { shopId: { in: ids }, startsAt: { gte: monthStart(now), lt: monthStart(now, 1) }, status: { not: 'CANCELED' } },
      _count: { _all: true },
    }),
    smsUsedThisMonth(system, now),
  ]);
  const lastPay = new Map(payments.map((x) => [x.shopId, x]));
  const monthCount = new Map(counts.map((c) => [c.shopId, c._count._all]));

  const rows = shops.map((s): ShopRow => {
    const sub = s.subscription;
    const status = effectiveStatus(sub, now);
    const pay = lastPay.get(s.id);
    const { quota, source } = effectiveSmsQuota(s.smsQuotaOverride, sub?.plan?.smsQuotaMonthly);
    const used = smsUsed.get(s.id) ?? 0;
    return {
      id: s.id,
      name: s.name,
      slug: s.slug,
      isPublished: s.isPublished,
      createdAt: s.createdAt,
      staffCount: s._count.staff,
      owner: s.users[0] ?? null,
      plan: sub?.plan ? { id: sub.plan.id, name: sub.plan.name } : null,
      status,
      suspended: sub?.status === 'PASSIVE',
      end: endOf(sub, status),
      lastPayment: pay ? { at: pay.paidAt ?? pay.createdAt, status: pay.status, amountMinor: pay.amountMinor } : null,
      appointmentsThisMonth: monthCount.get(s.id) ?? 0,
      sms: { used, quota, level: smsLevel(used, quota), custom: source === 'shop' },
    };
  });
  const byStatus = p.status ? rows.filter((r) => r.status === p.status) : rows;
  // Sayılar arama ve durum süzgecine göre, SMS süzgecinden önce: düğmelerde "Aşıldı (2)" gibi
  const smsCounts = { warn: byStatus.filter((r) => r.sms.level === 'warn').length, over: byStatus.filter((r) => r.sms.level === 'over').length };
  if (!p.sms) return { shops: byStatus, smsCounts };
  const want = p.sms === 'attention' ? ['warn', 'over'] : [p.sms];
  // SMS süzgecinde en sıkışık dükkân en üstte (kotaya oranla)
  const ratio = (r: ShopRow) => (r.sms.quota ? r.sms.used / r.sms.quota : Infinity);
  // Hakkı 0 olanlar (ratio = ∞) en üstte; ∞ − ∞ = NaN sıralamayı bozmasın diye eşit sayılır, eşitlikte çok kullanan önce
  const filtered = byStatus.filter((r) => r.sms.level && want.includes(r.sms.level)).sort((a, b) => ratio(b) - ratio(a) || b.sms.used - a.sms.used);
  return { shops: filtered, smsCounts };
}

// ───────────────────────── özet kartlar ─────────────────────────

export async function overview(system: PrismaClient, now: Date) {
  const [shopCount, subs, firstPaid, thisMonth, lastMonth] = await Promise.all([
    system.shop.count(),
    system.subscription.findMany({ include: { plan: { select: { priceMinor: true, intervalMonths: true } } } }),
    system.payment.groupBy({ by: ['shopId'], where: { status: { in: ['PAID', 'REFUNDED'] }, paidAt: { not: null } }, _min: { paidAt: true } }),
    system.payment.aggregate({ where: { status: 'PAID', paidAt: { gte: monthStart(now), lt: monthStart(now, 1) } }, _sum: { amountMinor: true }, _count: true }),
    system.payment.aggregate({ where: { status: 'PAID', paidAt: { gte: monthStart(now, -1), lt: monthStart(now) } }, _sum: { amountMinor: true } }),
  ]);
  const counts: Record<EffectiveStatus, number> = { TRIAL: 0, ACTIVE: 0, PAST_DUE: 0, PASSIVE: shopCount - subs.length };
  let trialEndingSoon = 0;
  let mrrMinor = 0;
  for (const s of subs) {
    const st = effectiveStatus(s, now);
    counts[st]++;
    if (st === 'TRIAL' && s.trialEndsAt && s.trialEndsAt.getTime() - now.getTime() <= 7 * DAY) trialEndingSoon++;
    if ((st === 'ACTIVE' || st === 'PAST_DUE') && s.plan) mrrMinor += Math.round(s.plan.priceMinor / Math.max(1, s.plan.intervalMonths));
  }
  const start = monthStart(now);
  return {
    shops: shopCount,
    counts,
    trialEndingSoon,
    newPaidThisMonth: firstPaid.filter((f) => f._min.paidAt && f._min.paidAt >= start).length,
    mrrMinor,
    revenueThisMonthMinor: thisMonth._sum.amountMinor ?? 0,
    paymentsThisMonth: thisMonth._count,
    revenueLastMonthMinor: lastMonth._sum.amountMinor ?? 0,
  };
}

// ───────────────────────── dükkân ayrıntısı ─────────────────────────

export async function shopDetail(system: PrismaClient, id: string, now: Date) {
  const shop = await system.shop.findUnique({
    where: { id },
    include: {
      subscription: { include: { plan: true } },
      users: { orderBy: [{ role: 'asc' }, { createdAt: 'asc' }], select: { id: true, name: true, email: true, role: true, isActive: true, lastLoginAt: true, createdAt: true } },
      staff: { orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }], select: { id: true, name: true, isActive: true } },
    },
  });
  if (!shop) throw new HttpError(404, 'SHOP_NOT_FOUND');
  const m0 = monthStart(now);
  const m1 = monthStart(now, 1);
  const [services, customers, apptMonth, appt30, apptAll, upcoming, sms, payments, audit] = await Promise.all([
    system.service.count({ where: { shopId: id, isActive: true } }),
    system.customer.count({ where: { shopId: id } }),
    system.appointment.count({ where: { shopId: id, startsAt: { gte: m0, lt: m1 }, status: { not: 'CANCELED' } } }),
    system.appointment.groupBy({ by: ['status'], where: { shopId: id, startsAt: { gte: new Date(now.getTime() - 30 * DAY), lt: now } }, _count: { _all: true } }),
    system.appointment.count({ where: { shopId: id, status: { not: 'CANCELED' } } }),
    system.appointment.count({ where: { shopId: id, startsAt: { gte: now }, status: { in: ['BOOKED', 'CHECKED_IN'] } } }),
    smsUsage(system, id, { ...effectiveSmsQuota(shop.smsQuotaOverride, shop.subscription?.plan?.smsQuotaMonthly), planQuota: shop.subscription?.plan?.smsQuotaMonthly ?? null }, now),
    system.payment.findMany({ where: { shopId: id }, orderBy: { createdAt: 'desc' }, take: 100 }),
    auditLog(system, { shopId: id, limit: 50 }),
  ]);
  const sub = shop.subscription;
  const status = effectiveStatus(sub, now);
  const last30 = Object.fromEntries(appt30.map((g) => [g.status, g._count._all]));
  return {
    shop: {
      id: shop.id,
      name: shop.name,
      slug: shop.slug,
      shortCode: shop.shortCode,
      phone: shop.phone,
      address: shop.address,
      timezone: shop.timezone,
      isPublished: shop.isPublished,
      notifyChannels: shop.notifyChannels,
      createdAt: shop.createdAt,
    },
    subscription: sub
      ? {
          id: sub.id,
          rawStatus: sub.status,
          status,
          suspended: sub.status === 'PASSIVE',
          suspendedAt: sub.status === 'PASSIVE' ? sub.canceledAt : null,
          end: endOf(sub, status),
          trialEndsAt: sub.trialEndsAt,
          currentPeriodStart: sub.currentPeriodStart,
          currentPeriodEnd: sub.currentPeriodEnd,
          graceEndsAt: sub.graceEndsAt,
          plan: sub.plan,
        }
      : { id: null, rawStatus: null, status, suspended: false, suspendedAt: null, end: endOf(null, status), trialEndsAt: null, currentPeriodStart: null, currentPeriodEnd: null, graceEndsAt: null, plan: null },
    users: shop.users,
    staff: shop.staff,
    usage: {
      services,
      customers,
      appointmentsThisMonth: apptMonth,
      appointmentsAll: apptAll,
      upcoming,
      last30: {
        completed: last30.COMPLETED ?? 0,
        noShow: last30.NO_SHOW ?? 0,
        canceled: last30.CANCELED ?? 0,
        total: appt30.reduce((n, g) => n + g._count._all, 0),
      },
      sms,
    },
    payments: payments.map(paymentView),
    audit,
  };
}

type PaymentRecord = {
  id: string;
  shopId: string;
  amountMinor: number;
  currency: string;
  status: string;
  provider: string;
  method: string | null;
  note: string | null;
  invoiceNo: string | null;
  periodStart: Date | null;
  periodEnd: Date | null;
  paidAt: Date | null;
  failureReason: string | null;
  createdAt: Date;
};
const paymentView = (p: PaymentRecord) => ({
  id: p.id,
  shopId: p.shopId,
  amountMinor: p.amountMinor,
  currency: p.currency,
  status: p.status,
  provider: p.provider,
  method: p.method,
  note: p.note,
  invoiceNo: p.invoiceNo,
  periodStart: p.periodStart,
  periodEnd: p.periodEnd,
  paidAt: p.paidAt,
  failureReason: p.failureReason,
  createdAt: p.createdAt,
});

// ───────────────────────── ödemeler ─────────────────────────

export async function listPayments(system: PrismaClient, p: { status?: 'PENDING' | 'PAID' | 'FAILED' | 'REFUNDED'; from?: Date; to?: Date; q?: string; limit: number }) {
  const where = {
    ...(p.status ? { status: p.status } : {}),
    ...(p.from || p.to ? { createdAt: { ...(p.from ? { gte: p.from } : {}), ...(p.to ? { lt: p.to } : {}) } } : {}),
    ...(p.q?.trim() ? { shop: { OR: [{ name: { contains: p.q.trim(), mode: 'insensitive' as const } }, { slug: { contains: p.q.trim().toLowerCase() } }] } } : {}),
  };
  const [rows, sums] = await Promise.all([
    system.payment.findMany({ where, orderBy: { createdAt: 'desc' }, take: p.limit, include: { shop: { select: { id: true, name: true, slug: true } } } }),
    system.payment.groupBy({ by: ['status'], where, _sum: { amountMinor: true }, _count: { _all: true } }),
  ]);
  return {
    payments: rows.map((r) => ({ ...paymentView(r), shop: r.shop })),
    totals: Object.fromEntries(sums.map((s) => [s.status, { amountMinor: s._sum.amountMinor ?? 0, count: s._count._all }])),
  };
}

/** Son n ayın tahsilatı (ödendi; iade edilenler düşülmüş hâliyle), boş aylar 0. */
export async function revenueByMonth(system: PrismaClient, months: number, now: Date) {
  const from = monthStart(now, -(months - 1));
  const rows = await system.$queryRaw<{ month: string; total: bigint; count: number }[]>`
    SELECT to_char("paidAt" AT TIME ZONE ${PLATFORM_TZ}, 'YYYY-MM') AS month, SUM("amountMinor")::bigint AS total, COUNT(*)::int AS count
    FROM "Payment" WHERE status = 'PAID' AND "paidAt" >= ${from}
    GROUP BY 1 ORDER BY 1`;
  const byMonth = new Map(rows.map((r) => [r.month, r]));
  return Array.from({ length: months }, (_, i) => {
    const key = monthKey(monthStart(now, i - (months - 1)));
    const r = byMonth.get(key);
    return { month: key, amountMinor: r ? Number(r.total) : 0, count: r?.count ?? 0 };
  });
}

// ───────────────────────── sistem ─────────────────────────

export async function auditLog(system: PrismaClient, p: { shopId?: string; limit: number }) {
  const rows = await system.auditLog.findMany({
    where: p.shopId ? { shopId: p.shopId } : {},
    orderBy: { createdAt: 'desc' },
    take: p.limit,
    include: { actor: { select: { name: true, role: true } }, shop: { select: { name: true, slug: true } } },
  });
  return rows.map((r) => ({
    id: r.id,
    at: r.createdAt,
    action: r.action,
    entity: r.entity,
    data: r.data,
    actor: r.actor ? { name: r.actor.name, role: r.actor.role } : null,
    shop: r.shop ? { id: r.shopId, name: r.shop.name, slug: r.shop.slug } : null,
  }));
}

export async function systemStats(system: PrismaClient, now: Date) {
  const since30 = new Date(now.getTime() - 30 * DAY);
  const since7 = new Date(now.getTime() - 7 * DAY);
  const today = localDateOf(now.getTime(), PLATFORM_TZ);
  const firstDay = addDays(today, -29);
  const [shops, staff, customers, byStatus, bySource, daily, jobs, due, oldestDue, stuck, lastSent, audit] = await Promise.all([
    system.shop.count(),
    system.staff.count({ where: { isActive: true } }),
    system.customer.count(),
    system.appointment.groupBy({ by: ['status'], where: { startsAt: { gte: since30, lt: now } }, _count: { _all: true } }),
    system.appointment.groupBy({ by: ['source'], where: { createdAt: { gte: since30 } }, _count: { _all: true } }),
    system.$queryRaw<{ day: string; count: number }[]>`
      SELECT to_char("startsAt" AT TIME ZONE ${PLATFORM_TZ}, 'YYYY-MM-DD') AS day, COUNT(*)::int AS count
      FROM "Appointment" WHERE status <> 'CANCELED' AND "startsAt" >= ${new Date(localToUtc(firstDay, 0, PLATFORM_TZ))} AND "startsAt" < ${new Date(localToUtc(addDays(today, 1), 0, PLATFORM_TZ))}
      GROUP BY 1`,
    system.notificationJob.groupBy({ by: ['status', 'channel'], where: { createdAt: { gte: since30 } }, _count: { _all: true } }),
    system.notificationJob.count({ where: { status: 'PENDING', runAt: { lte: now } } }),
    system.notificationJob.findFirst({ where: { status: 'PENDING', runAt: { lte: now } }, orderBy: { runAt: 'asc' }, select: { runAt: true } }),
    system.notificationJob.count({ where: { status: 'SENDING', lockedAt: { lt: new Date(now.getTime() - 5 * 60_000) } } }),
    system.notificationJob.findFirst({ where: { status: 'SENT' }, orderBy: { sentAt: 'desc' }, select: { sentAt: true } }),
    auditLog(system, { limit: 50 }),
  ]);
  const failed7 = await system.notificationJob.count({ where: { status: 'FAILED', createdAt: { gte: since7 } } });
  const dailyMap = new Map(daily.map((d) => [d.day, d.count]));
  const statusCount = Object.fromEntries(byStatus.map((g) => [g.status, g._count._all]));
  const done = (statusCount.COMPLETED ?? 0) + (statusCount.NO_SHOW ?? 0);
  const oldestDueMin = oldestDue ? Math.floor((now.getTime() - oldestDue.runAt.getTime()) / 60_000) : 0;
  return {
    totals: { shops, staff, customers },
    appointments: {
      last30: byStatus.reduce((n, g) => n + g._count._all, 0),
      byStatus: statusCount,
      bySource: Object.fromEntries(bySource.map((g) => [g.source, g._count._all])),
      noShowRate: done ? (statusCount.NO_SHOW ?? 0) / done : null,
      daily: Array.from({ length: 30 }, (_, i) => {
        const day = addDays(firstDay, i);
        return { day, count: dailyMap.get(day) ?? 0 };
      }),
    },
    notifications: {
      last30: jobs.map((j) => ({ status: j.status, channel: j.channel, count: j._count._all })),
      dueNow: due,
      oldestDueMinutes: oldestDueMin,
      stuck,
      failedLast7: failed7,
      lastSentAt: lastSent?.sentAt ?? null,
      // Vadesi 5 dakikadan uzun süredir geçmiş iş varsa işçi büyük olasılıkla çalışmıyor
      workerHealthy: oldestDueMin < 5 && stuck === 0,
    },
    audit,
  };
}
