/**
 * Takvim servisi: veritabanlı orkestrasyon (Prisma 7 + PostgreSQL).
 *
 * Saf mantık (availability.ts) ve SQL kısıtları ayrıca test edildi; bu dosya onları bir araya getirir.
 * test/integration.test.ts gerçek PostgreSQL 16 + Prisma 7 istemcisiyle uçtan uca çalıştırır.
 *
 * Kiracı bağlamı: her fonksiyon bir TenantDb alır (src/tenant.ts). Tüm sorgular db.run() içinde,
 * app.shop_id ayarlanmış bir transaction'da çalışır; veritabanındaki RLS başka dükkânın satırlarını gizler.
 *
 * Eşzamanlılık
 *  • Takvimi değiştiren HER işlem (randevu alma, kapatma, yeniden açma, haftalık gün) önce ilgili
 *    Staff satırlarını `FOR UPDATE` ile kilitler (id sırasıyla, kilitlenme olmaz). "Müşteri randevu
 *    alırken berber kapatıyor" yarışı böylece sıraya girer: kazanan commit eder, diğeri taze veriyi görür.
 *  • Son güvence veritabanındadır: EXCLUDE kısıtı çift randevuyu, bileşik FK kiracı karışmasını engeller.
 *  • Olay (pg_notify) transaction İÇİNDE gönderilir; PostgreSQL onu yalnızca COMMIT'te iletir, geri
 *    alınan işlem için istemciye yanlış "değişti" sinyali gitmez.
 */
import type { Prisma } from '../generated/prisma/client';
import { inOrder } from './tenant';
import { customersWithPush, pushJob } from './push.service';
import { channelFor, rerouteJobs } from './channels';
import type { MsgChannel } from './channels';
import type { TenantDb, Tx } from './tenant';
import {
  DAY_END_MAX,
  DEFAULT_OPEN,
  MIN,
  OVERNIGHT_MAX_MIN,
  addDays,
  businessBounds,
  businessDate,
  dayBounds,
  freeIntervals,
  generateSlots,
  isSlotBookable,
  isoWeekday,
  localDateOf,
  localToUtc,
  overnightTails,
  reopenRange,
} from './availability';
import type { Tails } from './availability';
import type { DayInput, MinuteInterval, SlotRules, WeeklyDay } from './availability';

type Channel = Prisma.NotificationJobCreateManyInput['channel'];
type JobKind = Prisma.NotificationJobCreateManyInput['kind'];

export type ConflictPolicy = 'REJECT' | 'KEEP' | 'CANCEL_AND_NOTIFY';

const NON_BLOCKING = ['CANCELED', 'NO_SHOW'] as const; // 001_constraints.sql ile aynı küme
/** Çakışma penceresinde "14:30 · Ahmet Yılmaz · Saç kesimi · Mehmet" yazabilmek için */
export const CONFLICT_NAMES = { customer: { select: { name: true } }, staff: { select: { name: true } } } as const;

export class SlotUnavailableError extends Error {
  constructor() {
    super('SLOT_UNAVAILABLE'); // API: 409 → istemci saat listesini yeniler
  }
}

// ───────────────────────── ortak yardımcılar ─────────────────────────

/** Dükkânın (ya da tek çalışanın) takvim satırlarını kilitler; kilitlenen çalışan id'lerini döner. */
export async function lockStaff(tx: Tx, shopId: string, staffId: string | null): Promise<string[]> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "Staff"
    WHERE "shopId" = ${shopId}::uuid AND (${staffId}::uuid IS NULL OR id = ${staffId}::uuid)
    ORDER BY id
    FOR UPDATE`;
  return rows.map((r) => r.id);
}

/** Müsaitliği etkileyen her değişiklikte sürüm artar (müşteri ekranı eski listeyi ayırt eder). */
export const bump = (tx: Tx, shopId: string) =>
  tx.shop.update({ where: { id: shopId }, data: { scheduleVersion: { increment: 1 } }, select: { scheduleVersion: true } });

const audit = (tx: Tx, a: { shopId: string; actorId: string; action: string; entity: string; entityId?: string; data?: Prisma.InputJsonValue }) =>
  tx.auditLog.create({ data: a });

/** Gerçek zamanlı olay: API süreçleri LISTEN realtime ile dinler. Yük 8 KB sınırının çok altında tutulur. */
export async function publish(tx: Tx, shopId: string, event: Record<string, unknown>) {
  await tx.$executeRaw`SELECT pg_notify('realtime', ${JSON.stringify({ shopId, ...event })})`;
}

/**
 * Her bildirim türü için TEK iş: müşterinin kanalından (src/channels.ts: müşterinin seçimi, yoksa dükkânın ilk
 * tercihi). Müşteriye aynı mesaj hem WhatsApp'tan hem SMS'ten gitmez; WhatsApp kalıcı olarak başarısız olursa
 * işçi SMS'e geçer (src/notify).
 */
function notificationJobs(
  a: { id: string; shopId: string; customerId: string },
  channel: Channel,
  kinds: { kind: JobKind; runAt: Date }[],
): Prisma.NotificationJobCreateManyInput[] {
  return kinds.map(({ kind, runAt }) => ({
    shopId: a.shopId,
    appointmentId: a.id,
    customerId: a.customerId,
    kind,
    channel,
    runAt,
    dedupeKey: `${a.id}:${kind}:${channel}`,
  }));
}

/** Dükkân tarafından iptal: bekleyen hatırlatmalar atlanır, müşteriye "iptal edildi" mesajı sıraya girer. */
export async function cancelAppointments(
  tx: Tx,
  channels: Channel[],
  appts: { id: string; shopId: string; customerId: string }[],
  reason: 'SHOP_CLOSED' | 'SHOP_MANUAL' = 'SHOP_CLOSED',
) {
  if (appts.length === 0) return;
  const ids = appts.map((a) => a.id);
  const now = new Date();
  await tx.appointment.updateMany({
    where: { id: { in: ids } },
    data: { status: 'CANCELED', cancelReason: reason, canceledAt: now, statusChangedAt: now, revision: { increment: 1 } },
  });
  await tx.notificationJob.updateMany({ where: { appointmentId: { in: ids }, status: 'PENDING' }, data: { status: 'SKIPPED' } });
  // Bildirimi açık müşteriye "iptal edildi" ayrıca bildirim olarak da gider (SMS'in yanında)
  const customerIds = [...new Set(appts.map((a) => a.customerId))];
  const push = await customersWithPush(tx, customerIds);
  const prefs = new Map(
    (await tx.customer.findMany({ where: { id: { in: customerIds } }, select: { id: true, notifyChannel: true } })).map((c) => [c.id, c.notifyChannel]),
  );
  await tx.notificationJob.createMany({
    data: [
      ...appts.flatMap((a) => notificationJobs(a, channelFor(channels, prefs.get(a.customerId)), [{ kind: 'CANCELED_BY_SHOP', runAt: now }])),
      ...appts.filter((a) => push.has(a.customerId)).map((a) => pushJob(a, 'CANCELED_BY_SHOP', now)),
    ],
    skipDuplicates: true,
  });
}

// ───────────────────────── müsaitlik (liste ve doğrulama aynı yoldan) ─────────────────────────

/** Dükkânın haftalık saatlerinden, her günün gece yarısını aşan kısmı (iş günü hesabı için). */
export async function shopTails(tx: Tx): Promise<Tails> {
  const rows = await tx.workingDay.findMany({ where: { staffId: null }, include: { intervals: true } });
  return overnightTails(rows.map((r) => ({ weekday: r.weekday, isOpen: r.isOpen, intervals: r.intervals })));
}

export async function loadDayInput(tx: Tx, shop: { id: string; timezone: string }, staffId: string, date: string): Promise<DayInput> {
  const { start, end: dayEnd } = dayBounds(date, shop.timezone);
  // Mesai gece yarısını aşabilir: ertesi sabahın 06:00'sına kadarki kapatma ve randevular da hesaba girer
  const end = localToUtc(addDays(date, 1), OVERNIGHT_MAX_MIN, shop.timezone);
  const overlaps = { startsAt: { lt: new Date(end) }, endsAt: { gt: new Date(start) } };
  const [days, blocks, busy] = await inOrder(
    () => tx.workingDay.findMany({
      where: { shopId: shop.id, weekday: isoWeekday(date), OR: [{ staffId: null }, { staffId }] },
      include: { intervals: true },
    }),
    () => tx.timeBlock.findMany({ where: { shopId: shop.id, OR: [{ staffId: null }, { staffId }], ...overlaps } }),
    () => tx.appointment.findMany({
      where: { shopId: shop.id, staffId, status: { notIn: [...NON_BLOCKING] }, ...overlaps },
      select: { startsAt: true, endsAt: true },
    }));
  const weekly = (d?: (typeof days)[number]): WeeklyDay | undefined =>
    d && { isOpen: d.isOpen, intervals: d.intervals.map((i) => ({ startMin: i.startMin, endMin: i.endMin })) };
  return {
    date,
    tz: shop.timezone,
    shopDay: weekly(days.find((d) => d.staffId === null)),
    staffDay: weekly(days.find((d) => d.staffId === staffId)),
    blocks: [
      // Ertesi günün "tüm gün" kapatması bu gecenin mesaisini kesmez (Pazar tatil, Cumartesi gece 00:30'a kadar açık)
      ...blocks.filter((b) => !(b.allDay && +b.startsAt >= dayEnd)).map((b) => ({ start: +b.startsAt, end: +b.endsAt })),
      // Bu gün tümüyle kapatıldıysa gece yarısından sonraki kısmı da kapalı
      ...(blocks.some((b) => b.allDay && +b.startsAt <= start && +b.endsAt >= dayEnd) ? [{ start, end }] : []),
    ],
    busy: busy.map((b) => ({ start: +b.startsAt, end: +b.endsAt })),
  };
}

function slotRules(shop: { slotStepMin: number; bookingLeadMin: number; bookingHorizonDays: number }, durationMin: number): SlotRules {
  const now = Date.now();
  return {
    durationMin,
    stepMin: shop.slotStepMin,
    notBefore: now + shop.bookingLeadMin * MIN,
    notAfter: now + shop.bookingHorizonDays * 24 * 60 * MIN,
  };
}

/**
 * Hizmeti verebilen aktif çalışanlar (sıralı). Hizmet için StaffService eşlemesi hiç yoksa
 * dükkânın bütün aktif çalışanları o hizmeti verir sayılır.
 */
export async function eligibleStaff(tx: Tx, serviceId: string): Promise<string[]> {
  const mapped = await tx.staffService.findMany({ where: { serviceId }, select: { staffId: true } });
  const staff = await tx.staff.findMany({
    where: { isActive: true, ...(mapped.length ? { id: { in: mapped.map((m) => m.staffId) } } : {}) },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    select: { id: true },
  });
  return staff.map((s) => s.id);
}

/**
 * Müşteri ekranı için boş saatler. staffId verilmezse ("Fark etmez") hizmeti verebilen herhangi bir
 * çalışanın boş olduğu saatler birleştirilir.
 */
export async function getSlots(db: TenantDb, p: { staffId?: string; serviceId: string; date: string }): Promise<string[]> {
  return db.run(async (tx) => {
    const shop = await tx.shop.findUniqueOrThrow({ where: { id: db.shopId } });
    if (!shop.isPublished) return [];
    const service = await tx.service.findFirstOrThrow({ where: { id: p.serviceId, shopId: db.shopId, isActive: true } });
    const eligible = await eligibleStaff(tx, service.id);
    const staffIds = p.staffId ? eligible.filter((id) => id === p.staffId) : eligible;
    const rules = slotRules(shop, service.durationMin);
    const all = new Set<number>();
    for (const staffId of staffIds) {
      const input = await loadDayInput(tx, shop, staffId, p.date);
      for (const t of generateSlots(freeIntervals(input), p.date, shop.timezone, rules)) all.add(t);
    }
    return [...all].sort((a, b) => a - b).map((t) => new Date(t).toISOString());
  });
}

export type DayStatus = 'OPEN' | 'FULL' | 'CLOSED';

/**
 * Müşteri ekranındaki gün şeridi için: her gün için boş saat sayısı ve durum.
 *   CLOSED = o gün (ya da günün kalan kısmında) mesai yok veya kapatılmış
 *   FULL   = mesai var ama bu hizmete uygun boş saat kalmamış
 * Tek transaction'da, getSlots ile aynı fonksiyonlardan geçer.
 */
export async function getDaySummary(
  db: TenantDb,
  p: { staffId?: string; serviceId: string; from: string; days: number },
): Promise<{ date: string; status: DayStatus; slots: number }[]> {
  if (!(p.days >= 1 && p.days <= 31)) throw new RangeError('days 1–31 arasında olmalı');
  return db.run(async (tx) => {
    const shop = await tx.shop.findUniqueOrThrow({ where: { id: db.shopId } });
    const service = await tx.service.findFirstOrThrow({ where: { id: p.serviceId, shopId: db.shopId, isActive: true } });
    const eligible = await eligibleStaff(tx, service.id);
    const staffIds = p.staffId ? eligible.filter((id) => id === p.staffId) : eligible;
    const rules = slotRules(shop, service.durationMin);
    const out: { date: string; status: DayStatus; slots: number }[] = [];
    for (let i = 0; i < p.days; i++) {
      const date = addDays(p.from, i);
      const all = new Set<number>();
      let open = false;
      for (const staffId of staffIds) {
        const input = await loadDayInput(tx, shop, staffId, date);
        for (const t of generateSlots(freeIntervals(input), date, shop.timezone, rules)) all.add(t);
        // Randevular hariç (yalnızca mesai − kapatma), ve şimdiden ileride kalan kısmı var mı?
        const lo = rules.notBefore ?? -Infinity;
        const hi = (rules.notAfter ?? Infinity) + service.durationMin * MIN;
        if (freeIntervals({ ...input, busy: [] }).some((f) => f.end > lo && f.start < hi)) open = true;
      }
      out.push({ date, slots: all.size, status: !shop.isPublished || !open ? 'CLOSED' : all.size ? 'OPEN' : 'FULL' });
    }
    return out;
  });
}

// ───────────────────────── randevu alma ─────────────────────────

export async function bookAppointment(
  db: TenantDb,
  p: {
    staffId?: string;
    serviceId: string;
    customerId: string;
    startsAt: Date;
    source?: 'ONLINE' | 'WALK_IN' | 'MANUAL';
    note?: string;
    /** Müşteri randevuyu onaylarken mesajların nereden geleceğini seçtiyse (WhatsApp / SMS); kaydedilir. */
    notifyChannel?: MsgChannel;
  },
) {
  const shopId = db.shopId;
  const source = p.source ?? 'ONLINE';
  if (!p.staffId && source !== 'ONLINE') throw new RangeError('staffId gerekli');
  return db.run(async (tx) => {
    // Çalışan seçilmediyse ("Fark etmez") bütün çalışanlar kilitlenir; seçildiyse yalnızca o.
    await lockStaff(tx, shopId, p.staffId ?? null);
    const shop = await tx.shop.findUniqueOrThrow({ where: { id: shopId } });
    const service = await tx.service.findFirstOrThrow({ where: { id: p.serviceId, shopId: shopId, isActive: true } });
    const date = localDateOf(+p.startsAt, shop.timezone);

    // Online randevu: ızgara, bekleme süresi, ufuk, mesai, kapatma ve çakışma, hepsi taze veriyle.
    // Berberin elle ya da kapıdan gelen müşteri için eklediği randevuda bu kurallar esnetilebilir;
    // çakışmayı yine veritabanı engeller.
    let staffId = p.staffId;
    if (source === 'ONLINE') {
      const eligible = await eligibleStaff(tx, service.id);
      const candidates = p.staffId ? eligible.filter((id) => id === p.staffId) : eligible;
      const rules = slotRules(shop, service.durationMin);
      staffId = undefined;
      // Gece yarısından sonraki saat önceki günün mesaisine de ait olabilir (Cumartesi 09:00–00:30)
      search: for (const candidate of candidates) {
        for (const d of [date, addDays(date, -1)]) {
          if (isSlotBookable(await loadDayInput(tx, shop, candidate, d), +p.startsAt, rules)) {
            staffId = candidate;
            break search;
          }
        }
      }
      if (!staffId) throw new SlotUnavailableError();
    }
    if (!staffId) throw new RangeError('staffId gerekli');

    const appt = await tx.appointment.create({
      data: {
        shopId: shopId,
        staffId,
        serviceId: p.serviceId,
        customerId: p.customerId,
        startsAt: p.startsAt,
        endsAt: new Date(+p.startsAt + service.durationMin * MIN),
        source,
        serviceName: service.name,
        durationMin: service.durationMin,
        priceMinor: service.priceMinor,
        note: p.note,
      },
    });

    // Hatırlatmalar aynı transaction'da kuyruğa girer (outbox). Onay mesajının hemen ardından gelecek bir
    // hatırlatma oluşturulmaz: 24 saatlik hatırlatma en az 6 saat, 1 saatlik en az 1 saat sonraya düşmeli.
    // (Yarın sabah için gece alınan randevuya 24 saatlik hatırlatma gitmez; onay mesajı yeter.)
    const now = Date.now();
    const reminders = (
      [
        ['REMINDER_24H', 24 * 60, 6 * 60],
        ['REMINDER_1H', 60, 60],
      ] as const
    )
      .map(([kind, beforeMin, minGapMin]) => ({ kind, runAt: new Date(+p.startsAt - beforeMin * MIN), minGapMin }))
      .filter((r) => +r.runAt >= now + r.minGapMin * MIN)
      .map(({ kind, runAt }) => ({ kind, runAt }));
    // Müşterinin kanalı: randevuyu onaylarken seçtiyse önce kaydedilir; bekleyen başka randevularının mesajları da
    // yeni kanala geçer (aynı müşteriye bir randevu WhatsApp'tan, öteki SMS'ten gitmesin).
    let pref = (await tx.customer.findUniqueOrThrow({ where: { id: appt.customerId }, select: { notifyChannel: true } })).notifyChannel;
    if (p.notifyChannel && p.notifyChannel !== pref) {
      await tx.customer.update({ where: { id: appt.customerId }, data: { notifyChannel: p.notifyChannel } });
      await rerouteJobs(tx, shop.notifyChannels, [appt.customerId]);
      pref = p.notifyChannel;
    }
    // Müşteri daha önce bir cihazda bildirimi açtıysa hatırlatmalar o cihaza da gider (onay mesajı gitmez)
    const push = (await customersWithPush(tx, [appt.customerId])).has(appt.customerId);
    await tx.notificationJob.createMany({
      data: [
        ...notificationJobs(appt, channelFor(shop.notifyChannels, pref), [{ kind: 'CONFIRMATION', runAt: new Date(now) }, ...reminders]),
        ...(push ? reminders.map((r) => pushJob(appt, r.kind, r.runAt)) : []),
      ],
      skipDuplicates: true,
    });

    await publish(tx, shopId, { type: 'availability.changed', staffId, date });
    await publish(tx, shopId, { type: 'appointment.created', appointmentId: appt.id, staffId, date });
    // customerChannel: müşterinin kayıtlı seçimi (boşsa dükkânın varsayılanı geçerli)
    return { ...appt, customerChannel: pref };
  });
}

// ───────────────────────── müşterinin iptali ─────────────────────────

export class NotCancellableError extends Error {
  constructor() {
    super('NOT_CANCELLABLE'); // API: 409
  }
}

/** Müşteri, SMS'teki bağlantıdan kendi randevusunu başlamadan önce iptal eder. */
export async function cancelByCustomer(db: TenantDb, p: { appointmentId: string; now?: Date }) {
  const shopId = db.shopId;
  return db.run(async (tx) => {
    const a = await tx.appointment.findFirstOrThrow({ where: { id: p.appointmentId } });
    const now = p.now ?? new Date();
    if ((a.status !== 'BOOKED' && a.status !== 'CHECKED_IN') || +a.startsAt <= +now) throw new NotCancellableError();
    const res = await tx.appointment.updateMany({
      where: { id: a.id, revision: a.revision },
      data: { status: 'CANCELED', prevStatus: a.status, cancelReason: 'CUSTOMER', canceledAt: now, statusChangedAt: now, revision: { increment: 1 } },
    });
    if (res.count === 0) throw new NotCancellableError();
    await tx.notificationJob.updateMany({ where: { appointmentId: a.id, status: 'PENDING' }, data: { status: 'SKIPPED' } });
    await publish(tx, shopId, { type: 'availability.changed', staffId: a.staffId, from: a.startsAt.toISOString(), to: a.endsAt.toISOString() });
    await publish(tx, shopId, { type: 'queue.updated', appointmentId: a.id, status: 'CANCELED', revision: a.revision + 1 });
    return { id: a.id, status: 'CANCELED' as const };
  });
}

// ───────────────────────── anlık kapatma (saat aralığı / tam gün / çok gün) ─────────────────────────

export async function closeRange(
  db: TenantDb,
  p: {
    staffId: string | null; // null = bütün dükkân
    start: Date;
    end: Date;
    kind?: Prisma.TimeBlockCreateManyInput['kind'];
    reason?: string;
    allDay?: boolean;
    policy: ConflictPolicy;
    actorId: string;
  },
) {
  if (!(+p.start < +p.end)) throw new RangeError('INVALID_RANGE');
  const shopId = db.shopId;
  return db.run(async (tx) => {
    const staffIds = await lockStaff(tx, shopId, p.staffId);
    const shop = await tx.shop.findUniqueOrThrow({ where: { id: shopId } });

    // Bu aralıkla çakışan aktif randevular; kilit altında okunduğu için eksiksizdir. Tüm gün kapatılınca o günün gece
    // yarısından sonraki mesaisi de kapanır (Cumartesi 09:00–00:30): oradaki randevular da sorulur.
    const until = p.allDay ? Math.max(+p.end, businessBounds(localDateOf(+p.end - 1, shop.timezone), shop.timezone, await shopTails(tx)).end) : +p.end;
    const conflicts = await tx.appointment.findMany({
      where: { shopId: shopId, staffId: { in: staffIds }, status: { notIn: [...NON_BLOCKING] }, startsAt: { lt: new Date(until) }, endsAt: { gt: p.start } },
      orderBy: { startsAt: 'asc' },
      include: CONFLICT_NAMES,
    });
    // Arayüz önce REJECT ile dener → "Bu aralıkta 3 randevu var" penceresi → seçime göre tekrar çağırır.
    if (conflicts.length > 0 && p.policy === 'REJECT') return { ok: false as const, conflicts };

    const block = await tx.timeBlock.create({
      data: {
        shopId: shopId,
        staffId: p.staffId,
        startsAt: p.start,
        endsAt: p.end,
        allDay: p.allDay ?? false,
        kind: p.kind ?? 'OTHER',
        reason: p.reason,
        createdById: p.actorId,
      },
    });

    const canceled = p.policy === 'CANCEL_AND_NOTIFY' ? conflicts : [];
    await cancelAppointments(tx, shop.notifyChannels, canceled);

    const { scheduleVersion } = await bump(tx, shopId);
    await audit(tx, {
      shopId: shopId,
      actorId: p.actorId,
      action: 'timeblock.create',
      entity: 'TimeBlock',
      entityId: block.id,
      data: { policy: p.policy, canceled: canceled.length, kept: conflicts.length - canceled.length },
    });
    await publish(tx, shopId, {
      type: 'availability.changed',
      staffId: p.staffId,
      from: p.start.toISOString(),
      to: p.end.toISOString(),
      version: scheduleVersion,
    });
    return { ok: true as const, block, canceled: canceled.length, kept: conflicts.length - canceled.length };
  });
}

/** Kapatmayı (kısmen) geri al: tüm gün kapalıyken 12:00–14:00'ü açmak bloğu iki parçaya böler. */
export async function reopenRangeTx(db: TenantDb, p: { staffId: string | null; start: Date; end: Date; actorId: string }) {
  if (!(+p.start < +p.end)) throw new RangeError('INVALID_RANGE');
  const shopId = db.shopId;
  return db.run(async (tx) => {
    await lockStaff(tx, shopId, p.staffId);
    const blocks = await tx.timeBlock.findMany({
      where: { shopId: shopId, staffId: p.staffId, startsAt: { lt: p.end }, endsAt: { gt: p.start } },
    });
    const plan = reopenRange(
      blocks.map((b) => ({ id: b.id, start: +b.startsAt, end: +b.endsAt })),
      { start: +p.start, end: +p.end },
    );
    const byId = new Map(blocks.map((b) => [b.id, b]));

    await tx.timeBlock.deleteMany({ where: { id: { in: plan.remove } } });
    await tx.timeBlock.createMany({
      data: plan.create.map((piece) => {
        const src = byId.get(piece.from)!;
        return {
          shopId: shopId,
          staffId: p.staffId,
          startsAt: new Date(piece.start),
          endsAt: new Date(piece.end),
          allDay: false,
          kind: src.kind,
          reason: src.reason,
          createdById: p.actorId,
        };
      }),
    });

    const { scheduleVersion } = await bump(tx, shopId);
    await audit(tx, { shopId: shopId, actorId: p.actorId, action: 'timeblock.reopen', entity: 'TimeBlock', data: { removed: plan.remove.length, created: plan.create.length } });
    await publish(tx, shopId, { type: 'availability.changed', staffId: p.staffId, from: p.start.toISOString(), to: p.end.toISOString(), version: scheduleVersion });
    return { removed: plan.remove.length, created: plan.create.length };
  });
}

/** Bir kapatmayı tümüyle kaldır ("Geri aç"). Kapatma bulunamazsa null. */
export async function deleteTimeBlock(db: TenantDb, p: { id: string; actorId: string }) {
  const shopId = db.shopId;
  return db.run(async (tx) => {
    const b = await tx.timeBlock.findUnique({ where: { id: p.id } });
    if (!b) return null;
    await lockStaff(tx, shopId, b.staffId);
    await tx.timeBlock.delete({ where: { id: b.id } });
    const { scheduleVersion } = await bump(tx, shopId);
    await audit(tx, {
      shopId,
      actorId: p.actorId,
      action: 'timeblock.delete',
      entity: 'TimeBlock',
      entityId: b.id,
      data: { staffId: b.staffId, from: b.startsAt.toISOString(), to: b.endsAt.toISOString(), kind: b.kind },
    });
    await publish(tx, shopId, { type: 'availability.changed', staffId: b.staffId, from: b.startsAt.toISOString(), to: b.endsAt.toISOString(), version: scheduleVersion });
    return { id: b.id };
  });
}

// ───────────────────────── takvim ekranı (okuma) ─────────────────────────

export type WeekdayState = 'OPEN' | 'CLOSED' | 'INHERIT';

/**
 * Berber panelindeki takvim için tek seferde: haftalık mesai (dükkân ve çalışan başına), istenen günlerin
 * sınırları, o günlerdeki kapatmalar ve randevular, şu andan sonraki kapatmalar.
 * Dükkân satırı olmayan gün KAPALI; çalışan satırı olmayan gün dükkânı devralır (INHERIT).
 */
export async function getCalendar(db: TenantDb, p: { from: string; days: number; now: Date }) {
  if (!(p.days >= 1 && p.days <= 31)) throw new RangeError('days 1–31 arasında olmalı');
  return db.run(async (tx) => {
    const shop = await tx.shop.findUniqueOrThrow({ where: { id: db.shopId }, select: { name: true, slug: true, timezone: true } });
    const tz = shop.timezone;
    const days = Array.from({ length: p.days }, (_, i) => {
      const date = addDays(p.from, i);
      const b = dayBounds(date, tz);
      return { date, weekday: isoWeekday(date), start: new Date(b.start), end: new Date(b.end) };
    });
    const from = days[0].start;
    // Son günün gece yarısından sonraki mesaisi (ertesi sabah 06:00'ya kadar) de gelir; panel onu o günün sütununda gösterir
    const to = new Date(localToUtc(addDays(days[days.length - 1].date, 1), OVERNIGHT_MAX_MIN, tz));
    const [staff, workingDays, blocks, appointments, upcoming] = await inOrder(
      () => tx.staff.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], select: { id: true, name: true, color: true } }),
      () => tx.workingDay.findMany({ include: { intervals: { orderBy: { startMin: 'asc' } } } }),
      () => tx.timeBlock.findMany({ where: { startsAt: { lt: to }, endsAt: { gt: from } }, orderBy: { startsAt: 'asc' } }),
      () => tx.appointment.findMany({
        where: { status: { notIn: [...NON_BLOCKING] }, startsAt: { lt: to }, endsAt: { gt: from } },
        orderBy: { startsAt: 'asc' },
        include: { customer: { select: { name: true } } },
      }),
      () => tx.timeBlock.findMany({ where: { endsAt: { gt: p.now } }, orderBy: { startsAt: 'asc' }, take: 50 }));
    const weekOf = (staffId: string | null) =>
      Array.from({ length: 7 }, (_, i) => {
        const row = workingDays.find((w) => w.staffId === staffId && w.weekday === i + 1);
        const state: WeekdayState = row ? (row.isOpen ? 'OPEN' : 'CLOSED') : staffId === null ? 'CLOSED' : 'INHERIT';
        return { weekday: i + 1, state, intervals: (row?.intervals ?? []).map((x) => ({ startMin: x.startMin, endMin: x.endMin })) };
      });
    const blockView = (b: (typeof blocks)[number]) => ({ id: b.id, staffId: b.staffId, startsAt: b.startsAt, endsAt: b.endsAt, allDay: b.allDay, kind: b.kind, reason: b.reason });
    return {
      shop: { name: shop.name, slug: shop.slug, timezone: tz, today: localDateOf(+p.now, tz) },
      now: p.now,
      days,
      staff,
      week: { shop: weekOf(null), staff: Object.fromEntries(staff.map((s) => [s.id, weekOf(s.id)])) },
      blocks: blocks.map(blockView),
      upcoming: upcoming.map(blockView),
      appointments: appointments.map((a) => ({
        id: a.id,
        staffId: a.staffId,
        startsAt: a.startsAt,
        endsAt: a.endsAt,
        status: a.status,
        serviceName: a.serviceName,
        customerName: a.customer.name,
      })),
    };
  });
}

// ───────────────────────── haftalık sabit gün (tek dokunuş) ─────────────────────────

export async function setWeekdayOpen(
  db: TenantDb,
  p: { staffId: string | null; weekday: number; isOpen: boolean; policy: ConflictPolicy; actorId: string },
) {
  if (!Number.isInteger(p.weekday) || p.weekday < 1 || p.weekday > 7) throw new RangeError('INVALID_WEEKDAY');
  const shopId = db.shopId;
  return db.run(async (tx) => {
    const staffIds = await lockStaff(tx, shopId, p.staffId);
    const shop = await tx.shop.findUniqueOrThrow({ where: { id: shopId } });

    // Kapatırken: şu andan sonraki ve o haftanın gününe düşen aktif randevular (yerel saate göre; gece yarısından
    // sonraki mesai önceki güne sayılır).
    const tails = p.isOpen ? [] : await shopTails(tx);
    const conflicts = p.isOpen
      ? []
      : (
          await tx.appointment.findMany({
            where: { shopId: shopId, staffId: { in: staffIds }, status: { notIn: [...NON_BLOCKING] }, startsAt: { gte: new Date() } },
            orderBy: { startsAt: 'asc' },
            include: CONFLICT_NAMES,
          })
        ).filter((a) => isoWeekday(businessDate(+a.startsAt, shop.timezone, tails)) === p.weekday);
    if (conflicts.length > 0 && p.policy === 'REJECT') return { ok: false as const, conflicts };

    const existing = await tx.workingDay.findFirst({ where: { shopId: shopId, staffId: p.staffId, weekday: p.weekday } });
    const intervalCount = existing ? await tx.workingInterval.count({ where: { workingDayId: existing.id } }) : 0;

    if (p.staffId === null) {
      // Dükkân satırı: yoksa oluştur; açarken saati yoksa varsayılan mesaiyi ver. Kapatınca saatler SİLİNMEZ.
      const day = existing
        ? await tx.workingDay.update({ where: { id: existing.id }, data: { isOpen: p.isOpen } })
        : await tx.workingDay.create({ data: { shopId: shopId, staffId: null, weekday: p.weekday, isOpen: p.isOpen } });
      if (p.isOpen && intervalCount === 0) {
        await tx.workingInterval.createMany({ data: DEFAULT_OPEN.map((i) => ({ shopId: shopId, workingDayId: day.id, ...i })) });
      }
    } else if (p.isOpen) {
      // Çalışan satırı yoksa dükkânı devralır. Özel saati olmayan satırı silmek = "dükkânı devral";
      // saatsiz ama açık bir satır kalsaydı çalışan o gün kapalı sayılırdı.
      if (existing && intervalCount === 0) await tx.workingDay.delete({ where: { id: existing.id } });
      else if (existing) await tx.workingDay.update({ where: { id: existing.id }, data: { isOpen: true } });
    } else if (existing) {
      await tx.workingDay.update({ where: { id: existing.id }, data: { isOpen: false } });
    } else {
      // Satır yoksa çalışan dükkânı devralırdı; izin için açıkça "kapalı" satır gerekir.
      await tx.workingDay.create({ data: { shopId: shopId, staffId: p.staffId, weekday: p.weekday, isOpen: false } });
    }

    const canceled = p.policy === 'CANCEL_AND_NOTIFY' ? conflicts : [];
    await cancelAppointments(tx, shop.notifyChannels, canceled);

    const { scheduleVersion } = await bump(tx, shopId);
    await audit(tx, {
      shopId: shopId,
      actorId: p.actorId,
      action: p.isOpen ? 'weekday.open' : 'weekday.close',
      entity: 'WorkingDay',
      data: { weekday: p.weekday, staffId: p.staffId, policy: p.policy, canceled: canceled.length, kept: conflicts.length - canceled.length },
    });
    await publish(tx, shopId, { type: 'availability.changed', staffId: p.staffId, weekday: p.weekday, version: scheduleVersion });
    return { ok: true as const, canceled: canceled.length, kept: conflicts.length - canceled.length };
  });
}

// ───────────────────────── dükkânın haftalık açılış / kapanış saatleri ─────────────────────────

const WEEKDAY_TR = ['Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi', 'Pazar'];
const hhmmOf = (min: number) => `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

export interface WeekHoursInput {
  weekday: number; // 1 = Pazartesi … 7 = Pazar
  isOpen: boolean;
  /** Gece yarısından dakika; öğle arası için birden çok aralık (en fazla 3). Kapalı günde de saklanır: açılınca geri gelir. */
  intervals: MinuteInterval[];
}

/**
 * Aralıklar sıralı ve çakışmasız; açılış [00:00, 24:00), kapanış en geç ertesi sabah 06:00 (1800); açık günde en az bir
 * aralık. Hata: RangeError (API: 400).
 */
export function validateWeekHours(days: WeekHoursInput[]): WeekHoursInput[] {
  if (days.length === 0 || days.length > 7) throw new RangeError('1–7 gün gönderilmeli');
  const seen = new Set<number>();
  return days.map((d) => {
    if (!Number.isInteger(d.weekday) || d.weekday < 1 || d.weekday > 7) throw new RangeError('INVALID_WEEKDAY');
    if (seen.has(d.weekday)) throw new RangeError('Aynı gün iki kez gönderildi');
    seen.add(d.weekday);
    if (d.intervals.length > 3) throw new RangeError('Bir günde en fazla 3 çalışma aralığı olabilir');
    const list = [...d.intervals].sort((a, b) => a.startMin - b.startMin);
    list.forEach((i, k) => {
      if (!Number.isInteger(i.startMin) || !Number.isInteger(i.endMin) || i.startMin < 0 || i.startMin >= 1440 || i.startMin >= i.endMin) {
        throw new RangeError('Açılış saati kapanıştan önce olmalı');
      }
      if (i.endMin > DAY_END_MAX) throw new RangeError('Kapanış en geç ertesi sabah 06:00 olabilir');
      if (k > 0 && i.startMin < list[k - 1].endMin) throw new RangeError('Çalışma aralıkları üst üste binemez');
    });
    if (d.isOpen && list.length === 0) throw new RangeError('Açık günün en az bir çalışma aralığı olmalı');
    return { weekday: d.weekday, isOpen: d.isOpen, intervals: list };
  });
}

/** Randevunun yerel günündeki [başlangıç, bitiş) dakikası (bitiş ertesi güne taşarsa 1440'ı aşar). */
function localMinutes(a: { startsAt: Date; endsAt: Date }, tz: string) {
  const day = localDateOf(+a.startsAt, tz);
  const start = (+a.startsAt - localToUtc(day, 0, tz)) / MIN;
  return { startMin: start, endMin: start + (+a.endsAt - +a.startsAt) / MIN };
}

/**
 * Dükkânın haftalık saatlerini (Pazartesi–Pazar, açık / kapalı, öğle arası) tek seferde kaydeder. Çalışanların
 * kendi satırları dükkân saatiyle kesişir, onlara dokunulmaz. Yeni saatlerin dışında kalan ileriki randevular
 * çakışmadır: REJECT ise liste döner (panel sorar), KEEP ise kalır, CANCEL_AND_NOTIFY ise iptal edilip müşteriye
 * haber verilir. Müşteri sayfası yeni saatleri hemen gösterir.
 */
export async function setShopHours(db: TenantDb, p: { days: WeekHoursInput[]; policy: ConflictPolicy; actorId: string; now?: Date }) {
  const days = validateWeekHours(p.days);
  const shopId = db.shopId;
  const now = p.now ?? new Date();
  return db.run(async (tx) => {
    const staffIds = await lockStaff(tx, shopId, null);
    const shop = await tx.shop.findUniqueOrThrow({ where: { id: shopId } });
    const tz = shop.timezone;
    const current = await tx.workingDay.findMany({ where: { staffId: null }, include: { intervals: { orderBy: { startMin: 'asc' } } } });
    const same = (a: MinuteInterval[], b: MinuteInterval[]) => a.length === b.length && a.every((x, i) => x.startMin === b[i].startMin && x.endMin === b[i].endMin);
    const changed = days.filter((d) => {
      const row = current.find((w) => w.weekday === d.weekday);
      return !row || row.isOpen !== d.isOpen || !same(row.intervals, d.intervals);
    });
    if (changed.length === 0) return { ok: true as const, changed: 0, canceled: 0, kept: 0 };

    // Yeni haftanın tamamı: gönderilen günler + dokunulmayan günlerin kayıtlı saatleri
    const week = Array.from({ length: 7 }, (_, i) => {
      const wd = i + 1;
      const sent = days.find((d) => d.weekday === wd);
      if (sent) return sent;
      const row = current.find((w) => w.weekday === wd);
      return { weekday: wd, isOpen: row?.isOpen ?? false, intervals: (row?.intervals ?? []).map((x) => ({ startMin: x.startMin, endMin: x.endMin })) };
    });
    // Gece yarısını aşan mesai ertesi günün açılışına taşamaz
    for (const d of week) {
      const tail = d.isOpen ? Math.max(0, ...d.intervals.map((i) => i.endMin)) - 1440 : 0;
      const next = week[d.weekday % 7];
      if (tail > 0 && next.isOpen && next.intervals.length > 0 && next.intervals[0].startMin < tail) {
        throw new RangeError(
          `${WEEKDAY_TR[d.weekday - 1]} gece mesaisi ${WEEKDAY_TR[next.weekday - 1]} açılışıyla çakışıyor (gece bitişi ${hhmmOf(tail)}, ${WEEKDAY_TR[next.weekday - 1]} açılışı ${hhmmOf(next.intervals[0].startMin)})`,
        );
      }
    }

    // Çakışma: değişen günlerin mesaisine düşen (gece yarısından sonrası önceki güne sayılır) ileriki aktif
    // randevulardan yeni saatlere tam sığmayanlar
    const future = await tx.appointment.findMany({
      where: { staffId: { in: staffIds }, status: { notIn: [...NON_BLOCKING] }, startsAt: { gte: now } },
      orderBy: { startsAt: 'asc' },
      include: CONFLICT_NAMES,
    });
    const changedDays = new Set(changed.map((c) => c.weekday));
    const fits = (wd: number, startMin: number, endMin: number) => {
      const d = week[wd - 1];
      return d.isOpen && d.intervals.some((i) => i.startMin <= startMin && endMin <= i.endMin);
    };
    const conflicts = future.filter((a) => {
      const own = isoWeekday(localDateOf(+a.startsAt, tz));
      const prev = own === 1 ? 7 : own - 1;
      if (!changedDays.has(own) && !changedDays.has(prev)) return false;
      const m = localMinutes(a, tz);
      // Kendi gününün mesaisine ya da önceki günün gece yarısından sonraki kısmına sığıyor mu
      return !fits(own, m.startMin, m.endMin) && !fits(prev, m.startMin + 1440, m.endMin + 1440);
    });
    if (conflicts.length > 0 && p.policy === 'REJECT') return { ok: false as const, conflicts };

    for (const d of changed) {
      const row = current.find((w) => w.weekday === d.weekday);
      const day = row
        ? await tx.workingDay.update({ where: { id: row.id }, data: { isOpen: d.isOpen } })
        : await tx.workingDay.create({ data: { shopId, staffId: null, weekday: d.weekday, isOpen: d.isOpen } });
      await tx.workingInterval.deleteMany({ where: { workingDayId: day.id } });
      if (d.intervals.length > 0) await tx.workingInterval.createMany({ data: d.intervals.map((i) => ({ shopId, workingDayId: day.id, ...i })) });
    }

    const canceled = p.policy === 'CANCEL_AND_NOTIFY' ? conflicts : [];
    await cancelAppointments(tx, shop.notifyChannels, canceled);
    const { scheduleVersion } = await bump(tx, shopId);
    await audit(tx, {
      shopId,
      actorId: p.actorId,
      action: 'hours.update',
      entity: 'WorkingDay',
      data: {
        days: changed.map((d) => ({ weekday: d.weekday, isOpen: d.isOpen, intervals: d.intervals.map((i) => ({ startMin: i.startMin, endMin: i.endMin })) })),
        policy: p.policy,
        canceled: canceled.length,
        kept: conflicts.length - canceled.length,
      },
    });
    for (const d of changed) await publish(tx, shopId, { type: 'availability.changed', staffId: null, weekday: d.weekday, version: scheduleVersion });
    return { ok: true as const, changed: changed.length, canceled: canceled.length, kept: conflicts.length - canceled.length };
  });
}
