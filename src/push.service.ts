/**
 * Web Push abonelikleri ve kuyruğu (dükkân bağlamında; RLS geçerli).
 *
 * Push, SMS'in yanında ayrı bir iş olarak kuyruğa girer (kanal WEB_PUSH, aynı runAt). Böylece işçinin karar
 * kuralları (iptal edilen randevuya gitmez, gece 22:00–08:00 arası 24 saatlik hatırlatma sabaha kalır) ve
 * iptalde bekleyen işlerin atlanması push için de aynen geçerlidir. Onay mesajı push ile gitmez.
 *
 *   abone olunca     müşterinin bekleyen hatırlatmalarının push kopyası açılır
 *   randevu alınınca aboneliği olan müşteriye hatırlatmaların push kopyası da açılır
 *   dükkân iptalinde aboneliği olan müşteriye "iptal edildi" bildirimi de gider
 *   abonelik kapanınca (müşteri kapattı ya da push sunucusu "bitti" dedi, son cihaz) bekleyen push işleri atlanır
 */
import type { Prisma } from '../generated/prisma/client';
import type { TenantDb, Tx } from './tenant';
import { shortAgent } from './notify/push';
import type { SubscriptionInput } from './notify/push';

type JobKind = Prisma.NotificationJobCreateManyInput['kind'];
type Appt = { id: string; shopId: string; customerId: string };

/** Bir müşteri için en fazla bu kadar cihaz; fazlası en eskiden silinir. */
export const MAX_DEVICES = 10;
const REMINDERS: JobKind[] = ['REMINDER_24H', 'REMINDER_1H'];

export function pushJob(a: Appt, kind: JobKind, runAt: Date): Prisma.NotificationJobCreateManyInput {
  return { shopId: a.shopId, appointmentId: a.id, customerId: a.customerId, kind, channel: 'WEB_PUSH', runAt, dedupeKey: `${a.id}:${kind}:WEB_PUSH` };
}

/** Verilen müşterilerden en az bir cihazı abone olanlar. */
export async function customersWithPush(tx: Tx, customerIds: string[]): Promise<Set<string>> {
  if (customerIds.length === 0) return new Set();
  const rows = await tx.pushSubscription.findMany({ where: { customerId: { in: [...new Set(customerIds)] } }, select: { customerId: true }, distinct: ['customerId'] });
  return new Set(rows.map((r) => r.customerId));
}

/** Müşterinin bekleyen SMS / WhatsApp hatırlatmalarının push kopyasını açar (kapatıp yeniden açtıysa eskileri canlanır). */
async function mirrorPendingReminders(tx: Tx, customerId: string): Promise<number> {
  const pending = await tx.notificationJob.findMany({
    where: { customerId, status: 'PENDING', kind: { in: REMINDERS }, channel: { not: 'WEB_PUSH' } },
    select: { appointmentId: true, shopId: true, customerId: true, kind: true, runAt: true },
  });
  if (pending.length === 0) return 0;
  const jobs = pending.map((j) => pushJob({ id: j.appointmentId, shopId: j.shopId, customerId: j.customerId }, j.kind, j.runAt));
  await tx.notificationJob.createMany({ data: jobs, skipDuplicates: true });
  await tx.notificationJob.updateMany({
    where: { dedupeKey: { in: jobs.map((j) => j.dedupeKey) }, status: 'SKIPPED', lastError: 'UNSUBSCRIBED' },
    data: { status: 'PENDING', lastError: null, attempts: 0 },
  });
  return pending.length;
}

export async function subscribe(db: TenantDb, p: { customerId: string; sub: SubscriptionInput; userAgent?: string; now?: Date }) {
  return db.run(async (tx) => {
    const data = { p256dh: p.sub.keys.p256dh, auth: p.sub.keys.auth, userAgent: shortAgent(p.userAgent) };
    await tx.pushSubscription.upsert({
      where: { customerId_endpoint: { customerId: p.customerId, endpoint: p.sub.endpoint } },
      update: data,
      create: { shopId: db.shopId, customerId: p.customerId, endpoint: p.sub.endpoint, ...data, createdAt: p.now ?? new Date() },
    });
    const extra = await tx.pushSubscription.findMany({ where: { customerId: p.customerId }, orderBy: { createdAt: 'desc' }, skip: MAX_DEVICES, select: { id: true } });
    if (extra.length) await tx.pushSubscription.deleteMany({ where: { id: { in: extra.map((x) => x.id) } } });
    const reminders = await mirrorPendingReminders(tx, p.customerId);
    return { enabled: true as const, reminders };
  });
}

/** Müşteri bu cihazda kapattı. Başka cihazı kalmadıysa bekleyen push işleri atlanır. */
export async function unsubscribe(db: TenantDb, p: { customerId: string; endpoint: string }) {
  return db.run(async (tx) => {
    await tx.pushSubscription.deleteMany({ where: { customerId: p.customerId, endpoint: p.endpoint } });
    await skipIfNoDevice(tx, p.customerId);
    return { enabled: false as const };
  });
}

export async function skipIfNoDevice(tx: Tx, customerId: string) {
  if ((await tx.pushSubscription.count({ where: { customerId } })) > 0) return;
  await tx.notificationJob.updateMany({ where: { customerId, channel: 'WEB_PUSH', status: 'PENDING' }, data: { status: 'SKIPPED', lastError: 'UNSUBSCRIBED' } });
}

export async function isSubscribed(db: TenantDb, p: { customerId: string; endpoint: string }) {
  return db.run(async (tx) => (await tx.pushSubscription.count({ where: { customerId: p.customerId, endpoint: p.endpoint } })) > 0);
}

/** Panel: bildirimi açık müşteri sayısı. */
export async function pushCustomerCount(tx: Tx): Promise<number> {
  return (await tx.pushSubscription.groupBy({ by: ['customerId'] })).length;
}
