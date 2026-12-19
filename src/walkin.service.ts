/**
 * Tezgâhtan (canlı sıra ekranı) yapılan işler:
 *  - Kapıdan gelen müşteri: adıyla (telefon isteğe bağlı) bir koltuğa hemen alınır ya da o koltuğun sırasına eklenir.
 *  - Boş koltuğa al: başka çalışanı bekleyen, gelmiş müşteri boş koltuktaki çalışana geçer ve işlem başlar.
 *  - Koltuk ekle: yeni çalışan (koltuk) açılır; plan sınırı geçerlidir.
 *
 * Müşteri karşıda olduğu için mesaj (onay / hatırlatma) gönderilmez. Bir çalışanın aktif randevuları veritabanında
 * çakışamaz (001_constraints.sql): "hemen başla" bir sonraki randevuya taşıyorsa 409 OVERLAPS_BOOKING döner.
 */
import { HttpError } from './api/errors';
import { CONFLICT_NAMES, lockStaff, publish } from './calendar.service';
import { STAFF_COLORS, saveStaff } from './catalog.service';
import type { TenantDb, Tx } from './tenant';

const MIN = 60_000;
const NON_BLOCKING = ['CANCELED', 'NO_SHOW'] as const;

/** Hizmeti bu çalışan veriyor mu: hizmetin hiç satırı yoksa herkes verir, varsa yalnızca listedekiler. */
async function offers(tx: Tx, serviceId: string, staffId: string) {
  const rows = await tx.staffService.findMany({ where: { serviceId }, select: { staffId: true } });
  return rows.length === 0 || rows.some((r) => r.staffId === staffId);
}

async function activeStaff(tx: Tx, staffId: string) {
  const s = await tx.staff.findFirst({ where: { id: staffId, isActive: true }, select: { id: true, name: true } });
  if (!s) throw new HttpError(404, 'STAFF_NOT_FOUND');
  return s;
}

async function chairFree(tx: Tx, staffId: string) {
  const busy = await tx.appointment.findFirst({ where: { staffId, status: 'IN_PROGRESS' }, include: { customer: { select: { name: true } } } });
  if (busy) throw new HttpError(409, 'CHAIR_BUSY', { customerName: busy.customer.name });
}

/**
 * Erken biten işin ayrılmış saati (endsAt) hâlâ ileride olabilir: koltuk boşaldıysa o saat bırakılır ki
 * kapıdan gelen ya da başka koltuktan gelen müşteri hemen oturabilsin (çakışma kısıtı bitmiş randevuyu da sayar).
 */
async function releaseFinished(tx: Tx, staffId: string, now: number) {
  await tx.appointment.updateMany({
    where: { staffId, status: 'COMPLETED', startsAt: { lt: new Date(now) }, endsAt: { gt: new Date(now) } },
    data: { endsAt: new Date(now) },
  });
}

/** [start, end) bu çalışanın başka bir aktif randevusuyla çakışıyorsa onu söyler. */
async function overlapCheck(tx: Tx, staffId: string, start: number, end: number, exceptId?: string) {
  const next = await tx.appointment.findFirst({
    where: {
      staffId,
      status: { notIn: [...NON_BLOCKING] },
      startsAt: { lt: new Date(end) },
      endsAt: { gt: new Date(start) },
      ...(exceptId ? { id: { not: exceptId } } : {}),
    },
    orderBy: { startsAt: 'asc' },
    include: CONFLICT_NAMES,
  });
  if (next) {
    throw new HttpError(409, 'OVERLAPS_BOOKING', {
      startsAt: next.startsAt,
      customerName: next.customer.name,
      freeMin: Math.max(0, Math.floor((+next.startsAt - start) / MIN)),
    });
  }
}

/** Çalışanın şu andan sonraki ilk boşluğu (sıraya eklemek için): mesai saatine bakılmaz, müşteri karşıda. */
async function firstGap(tx: Tx, staffId: string, from: number, durationMin: number) {
  const busy = await tx.appointment.findMany({
    where: { staffId, status: { notIn: [...NON_BLOCKING] }, endsAt: { gt: new Date(from) } },
    orderBy: { startsAt: 'asc' },
    select: { startsAt: true, endsAt: true, status: true, startedAt: true, durationMin: true },
  });
  let t = from;
  for (const b of busy) {
    // Koltuktaki işlem gecikmiş olabilir: tahmini bitiş, başladığı an + süresi
    const end = b.status === 'IN_PROGRESS' && b.startedAt ? Math.max(+b.endsAt, +b.startedAt + b.durationMin * MIN, from) : +b.endsAt;
    if (t + durationMin * MIN <= +b.startsAt) break;
    t = Math.max(t, end);
  }
  return t;
}

export async function addWalkIn(
  db: TenantDb,
  p: { name: string; phone: string | null; serviceId: string; staffId: string; start: 'now' | 'queue'; actorId: string | null; deviceId: string | null; now: Date },
) {
  const shopId = db.shopId;
  return db.run(async (tx) => {
    await lockStaff(tx, shopId, p.staffId);
    const staff = await activeStaff(tx, p.staffId);
    const service = await tx.service.findFirst({ where: { id: p.serviceId, isActive: true } });
    if (!service) throw new HttpError(404, 'SERVICE_NOT_FOUND');
    if (!(await offers(tx, service.id, staff.id))) throw new HttpError(409, 'SERVICE_NOT_OFFERED', { staffName: staff.name, serviceName: service.name });

    const now = Math.floor(+p.now / 1000) * 1000; // saniye: aynı dakikada biten işin bıraktığı saatle çakışmasın
    await releaseFinished(tx, staff.id, now);
    let startsAt: number;
    if (p.start === 'now') {
      await chairFree(tx, staff.id);
      startsAt = now;
      await overlapCheck(tx, staff.id, startsAt, startsAt + service.durationMin * MIN);
    } else {
      startsAt = await firstGap(tx, staff.id, now, service.durationMin);
    }

    // Telefon verildiyse müşteri kaydı bulunur (geçmişi birikir); kodla doğrulanmış müşterinin adı değişmez
    const existing = p.phone ? await tx.customer.findUnique({ where: { shopId_phone: { shopId, phone: p.phone } } }) : null;
    const customer = existing
      ? existing.phoneVerifiedAt || existing.name === p.name
        ? existing
        : await tx.customer.update({ where: { id: existing.id }, data: { name: p.name } })
      : await tx.customer.create({ data: { shopId, name: p.name, phone: p.phone } });

    const nowDate = new Date(+p.now);
    const appt = await tx.appointment.create({
      data: {
        shopId,
        staffId: staff.id,
        serviceId: service.id,
        customerId: customer.id,
        startsAt: new Date(startsAt),
        endsAt: new Date(startsAt + service.durationMin * MIN),
        status: p.start === 'now' ? 'IN_PROGRESS' : 'CHECKED_IN',
        statusChangedAt: nowDate,
        source: 'WALK_IN',
        serviceName: service.name,
        durationMin: service.durationMin,
        priceMinor: service.priceMinor,
        checkedInAt: nowDate,
        startedAt: p.start === 'now' ? nowDate : null,
      },
    });
    await tx.auditLog.create({
      data: {
        shopId,
        actorId: p.actorId,
        action: 'appointment.walk_in',
        entity: 'Appointment',
        entityId: appt.id,
        data: { staffId: staff.id, start: p.start, phone: Boolean(p.phone), ...(p.deviceId ? { deviceId: p.deviceId } : {}) },
      },
    });
    await publish(tx, shopId, { type: 'availability.changed', staffId: staff.id, from: appt.startsAt.toISOString(), to: appt.endsAt.toISOString() });
    await publish(tx, shopId, { type: 'queue.updated', appointmentId: appt.id, status: appt.status, revision: appt.revision });
    return { id: appt.id, status: appt.status, startsAt: appt.startsAt, staffName: staff.name, customerName: customer.name };
  });
}

/** Gelmiş (CHECKED_IN) müşteriyi boş koltuktaki çalışana geçirip işlemi hemen başlatır. */
export async function moveToChair(
  db: TenantDb,
  p: { appointmentId: string; staffId: string; revision: number; actorId: string | null; deviceId: string | null; now: Date },
) {
  const shopId = db.shopId;
  return db.run(async (tx) => {
    await lockStaff(tx, shopId, null);
    const a = await tx.appointment.findFirst({ where: { id: p.appointmentId } });
    if (!a) throw new HttpError(404, 'NOT_FOUND');
    if (a.revision !== p.revision) throw new HttpError(409, 'STALE_REVISION');
    if (a.status !== 'CHECKED_IN') throw new HttpError(409, 'NOT_ARRIVED');
    if (a.staffId === p.staffId) throw new HttpError(409, 'SAME_CHAIR');
    const staff = await activeStaff(tx, p.staffId);
    if (!(await offers(tx, a.serviceId, staff.id))) throw new HttpError(409, 'SERVICE_NOT_OFFERED', { staffName: staff.name, serviceName: a.serviceName });
    await chairFree(tx, staff.id);
    const start = Math.floor(+p.now / 1000) * 1000;
    const end = start + a.durationMin * MIN;
    await releaseFinished(tx, staff.id, start);
    await overlapCheck(tx, staff.id, start, end, a.id);

    const now = new Date(+p.now);
    const moved = await tx.appointment.update({
      where: { id: a.id },
      data: {
        staffId: staff.id,
        startsAt: new Date(start),
        endsAt: new Date(end),
        status: 'IN_PROGRESS',
        prevStatus: null, // başka koltuğa geçiş "Geri Al" ile geri alınmaz
        statusChangedAt: now,
        startedAt: now,
        revision: { increment: 1 },
      },
    });
    // Müşteri koltukta: bekleyen hatırlatmalar artık gereksiz
    await tx.notificationJob.updateMany({ where: { appointmentId: a.id, status: 'PENDING' }, data: { status: 'SKIPPED', lastError: 'STARTED' } });
    await tx.auditLog.create({
      data: {
        shopId,
        actorId: p.actorId,
        action: 'appointment.move',
        entity: 'Appointment',
        entityId: a.id,
        data: { fromStaffId: a.staffId, toStaffId: staff.id, ...(p.deviceId ? { deviceId: p.deviceId } : {}) },
      },
    });
    // Eski çalışanın saati boşaldı, yeni çalışanın şimdiki saati doldu
    await publish(tx, shopId, { type: 'availability.changed', staffId: a.staffId, from: a.startsAt.toISOString(), to: a.endsAt.toISOString() });
    await publish(tx, shopId, { type: 'availability.changed', staffId: staff.id, from: moved.startsAt.toISOString(), to: moved.endsAt.toISOString() });
    await publish(tx, shopId, { type: 'queue.updated', appointmentId: a.id, status: 'IN_PROGRESS', revision: moved.revision });
    return { status: moved.status, revision: moved.revision, staffName: staff.name };
  });
}

/** Tezgâhtan yeni koltuk (çalışan): bütün hizmetleri verir, dükkân saatlerinde çalışır; plan sınırı geçerlidir. */
export async function addChair(db: TenantDb, p: { name: string; actorId: string | null; now: Date }) {
  const { used, services } = await db.run(async (tx) => ({
    used: (await tx.staff.findMany({ where: { isActive: true }, select: { color: true } })).map((s) => s.color),
    services: (await tx.service.findMany({ where: { isActive: true }, select: { id: true } })).map((s) => s.id),
  }));
  const color = STAFF_COLORS.find((c) => !used.includes(c)) ?? STAFF_COLORS[used.length % STAFF_COLORS.length];
  const r = await saveStaff(db, null, { name: p.name, color, isActive: true, serviceIds: services }, 'REJECT', p.actorId, p.now);
  if (!r.ok) throw new HttpError(409, 'HAS_APPOINTMENTS');
  return { id: r.staff.id, name: r.staff.name, color: r.staff.color };
}
