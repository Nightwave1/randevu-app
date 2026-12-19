/**
 * Canlı sıra ekranı servisi (Prisma 7 + PostgreSQL).
 * Saf mantık queue.ts'te, veritabanlı akış test/integration.test.ts'te (gerçek PostgreSQL) test edilir.
 *
 * Her dokunuş: PATCH /appointments/:id/status { action, revision }
 *  • revision uyuşmazsa 409 STALE_REVISION → ekran güncel listeyi çeker (iki tablet aynı anda dokundu).
 *  • "İşleme Al" basıldığında aynı çalışanda işlemde biri varsa 409 ANOTHER_IN_PROGRESS → ekran
 *    "Önce Ahmet Y. tamamlansın mı?" diye sorar; evet → completeCurrent: true ile tekrar.
 *  • Veritabanı da çalışan başına tek IN_PROGRESS'i kısmi unique index ile garanti eder.
 */
import type { Prisma } from '../generated/prisma/client';
import type { TenantDb } from './tenant';
import { publish } from './calendar.service';
import { canUndo, nextStatus } from './queue';
import type { Action, Status } from './queue';

export class StaleRevisionError extends Error {
  constructor() {
    super('STALE_REVISION');
  }
}

export class AnotherInProgressError extends Error {
  readonly current: { appointmentId: string; customerName: string };
  constructor(appointmentId: string, customerName: string) {
    super('ANOTHER_IN_PROGRESS');
    this.current = { appointmentId, customerName };
  }
}

export class UndoExpiredError extends Error {
  constructor() {
    super('UNDO_EXPIRED');
  }
}

function stampsFor(to: Status, now: Date): Prisma.AppointmentUpdateManyMutationInput {
  switch (to) {
    case 'CHECKED_IN':
      return { checkedInAt: now };
    case 'IN_PROGRESS':
      return { startedAt: now };
    case 'COMPLETED':
      return { completedAt: now };
    case 'CANCELED':
      return { canceledAt: now, cancelReason: 'SHOP_MANUAL' };
    default:
      return {};
  }
}

const freesSlot = (s: Status) => s === 'CANCELED' || s === 'NO_SHOW';

export async function changeStatus(
  db: TenantDb,
  p: { appointmentId: string; action: Action; revision: number; actorId: string | null; deviceId?: string | null; completeCurrent?: boolean },
) {
  const shopId = db.shopId;
  return db.run(async (tx) => {
    const a = await tx.appointment.findFirstOrThrow({ where: { id: p.appointmentId, shopId: shopId } });
    if (a.revision !== p.revision) throw new StaleRevisionError();
    const to = nextStatus(a.status, p.action); // geçersizse TransitionError → 422
    const now = new Date();

    if (to === 'IN_PROGRESS') {
      const current = await tx.appointment.findFirst({
        where: { shopId: shopId, staffId: a.staffId, status: 'IN_PROGRESS' },
        include: { customer: { select: { name: true } } },
      });
      if (current && !p.completeCurrent) throw new AnotherInProgressError(current.id, current.customer.name);
      if (current) {
        await tx.appointment.update({
          where: { id: current.id },
          data: { status: 'COMPLETED', prevStatus: 'IN_PROGRESS', statusChangedAt: now, completedAt: now, revision: { increment: 1 } },
        });
        await publish(tx, shopId, { type: 'queue.updated', appointmentId: current.id, status: 'COMPLETED', revision: current.revision + 1 });
      }
    }

    const res = await tx.appointment.updateMany({
      where: { id: a.id, revision: p.revision },
      data: { status: to, prevStatus: a.status, statusChangedAt: now, revision: { increment: 1 }, ...stampsFor(to, now) },
    });
    if (res.count === 0) throw new StaleRevisionError();

    if (freesSlot(to)) {
      // Hatırlatmalar durur; boşalan saat yeniden müşteriye açılır.
      await tx.notificationJob.updateMany({ where: { appointmentId: a.id, status: 'PENDING' }, data: { status: 'SKIPPED' } });
      await publish(tx, shopId, { type: 'availability.changed', staffId: a.staffId, from: a.startsAt.toISOString(), to: a.endsAt.toISOString() });
    }
    await tx.auditLog.create({
      data: { shopId: shopId, actorId: p.actorId, action: 'appointment.status', entity: 'Appointment', entityId: a.id, data: { from: a.status, to, ...(p.deviceId ? { deviceId: p.deviceId } : {}) } },
    });
    await publish(tx, shopId, { type: 'queue.updated', appointmentId: a.id, status: to, revision: p.revision + 1 });
    return { status: to, revision: p.revision + 1 };
  });
}

/** "Geri Al": son geçiş 10 saniye içindeyse önceki duruma döner. Veritabanı kısıtları yine geçerlidir. */
export async function undoStatus(db: TenantDb, p: { appointmentId: string; revision: number; actorId: string | null; deviceId?: string | null }) {
  const shopId = db.shopId;
  return db.run(async (tx) => {
    const a = await tx.appointment.findFirstOrThrow({ where: { id: p.appointmentId, shopId: shopId } });
    if (a.revision !== p.revision) throw new StaleRevisionError();
    const changedAt = a.statusChangedAt ? +a.statusChangedAt : null;
    if (!a.prevStatus || !canUndo({ status: a.status, prevStatus: a.prevStatus, statusChangedAt: changedAt }, Date.now())) throw new UndoExpiredError();

    const back = a.prevStatus;
    const res = await tx.appointment.updateMany({
      where: { id: a.id, revision: p.revision },
      data: { status: back, prevStatus: null, statusChangedAt: new Date(), revision: { increment: 1 } },
    });
    if (res.count === 0) throw new StaleRevisionError();

    if (freesSlot(a.status)) {
      await tx.notificationJob.updateMany({ where: { appointmentId: a.id, status: 'SKIPPED', runAt: { gt: new Date() } }, data: { status: 'PENDING' } });
      await publish(tx, shopId, { type: 'availability.changed', staffId: a.staffId, from: a.startsAt.toISOString(), to: a.endsAt.toISOString() });
    }
    await tx.auditLog.create({
      data: { shopId: shopId, actorId: p.actorId, action: 'appointment.status.undo', entity: 'Appointment', entityId: a.id, data: { from: a.status, to: back, ...(p.deviceId ? { deviceId: p.deviceId } : {}) } },
    });
    await publish(tx, shopId, { type: 'queue.updated', appointmentId: a.id, status: back, revision: p.revision + 1 });
    return { status: back, revision: p.revision + 1 };
  });
}
