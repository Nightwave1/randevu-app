/**
 * Berber paneli: hizmetler (süre, fiyat, kimin yaptığı) ve çalışanlar (renk, hizmetler, panel girişi).
 * Hepsi kiracı bağlamında (RLS) çalışır; her değişiklik AuditLog'a yazılır, müsaitlik sürümü artar ve müşteri
 * sayfası akıştan haber alır.
 *
 * Hizmeti kimin yaptığı (StaffService):
 *   - eşleme satırı YOK  → "Herkes": dükkânın bütün aktif çalışanları, sonradan eklenenler dahil
 *   - eşleme satırı VAR  → yalnızca listedekiler
 * Bu yüzden açık listeden son kişi çıkarılamaz (satır kalmazsa hizmet "Herkes"e dönerdi): SERVICE_NEEDS_STAFF.
 *
 * Hizmetin adı, süresi ve fiyatı randevuya kopyalanır: değişiklik yalnızca yeni randevuları etkiler.
 * Randevusu olan hizmet ya da çalışan silinmez, pasife alınır (geçmiş kayıtlar ona bağlı).
 */
import type { Prisma } from '../generated/prisma/client';
import { hashPassword, verifyPassword } from './api/auth';
import { HttpError } from './api/errors';
import { temporaryPassword } from './admin/slug';
import { CONFLICT_NAMES, bump, cancelAppointments, publish } from './calendar.service';
import { inOrder } from './tenant';
import type { TenantDb, Tx } from './tenant';

/** Takvim ve sıra ekranında çalışanı ayırt eden renkler (beyaz yazıyla okunur, birbirinden ayrışır). */
export const STAFF_COLORS = ['#1E7A70', '#2F5DD3', '#B4531B', '#7A3FB8', '#B3264F', '#3F7D20', '#8A6A00', '#4A5568'] as const;

export interface ServiceInput {
  name: string;
  durationMin: number;
  priceMinor: number;
  isActive: boolean;
  staffIds: string[] | null; // null = herkes
}

export interface StaffInput {
  name: string;
  color: string | null;
  isActive: boolean;
  serviceIds: string[]; // yaptığı (aktif) hizmetler
}

const ACTIVE_FUTURE = ['BOOKED', 'CHECKED_IN'] as const;
const trLower = (s: string) => s.trim().toLocaleLowerCase('tr-TR');

const audit = (tx: Tx, a: { shopId: string; actorId: string | null; action: string; entity: string; entityId?: string; data?: Prisma.InputJsonValue }) =>
  tx.auditLog.create({ data: a });

async function changed(tx: Tx, shopId: string, what: Record<string, unknown>) {
  const { scheduleVersion } = await bump(tx, shopId);
  await publish(tx, shopId, { type: 'availability.changed', ...what, version: scheduleVersion });
}

/** Aynı anda iki pencereden çalışan eklenirse plan sınırı aşılmasın: dükkân satırı kilitlenir. */
const lockShop = (tx: Tx, shopId: string) => tx.$queryRaw`SELECT id FROM "Shop" WHERE id = ${shopId}::uuid FOR UPDATE`;

// ───────────────────────── okuma ─────────────────────────

export async function getCatalog(db: TenantDb, now: Date) {
  return db.run(async (tx) => {
    const [shop, sub, services, staff, links, serviceUse, staffUse, future] = await inOrder(
      () => tx.shop.findUniqueOrThrow({ where: { id: db.shopId }, select: { name: true, slug: true, currency: true } }),
      () => tx.subscription.findFirst({ include: { plan: { select: { name: true, maxStaff: true } } } }),
      () => tx.service.findMany({ orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] }),
      () =>
        tx.staff.findMany({
          orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
          include: { user: { select: { id: true, email: true, role: true, isActive: true, lastLoginAt: true, passwordTemporary: true } } },
        }),
      () => tx.staffService.findMany(),
      () => tx.appointment.groupBy({ by: ['serviceId'], _count: { _all: true } }),
      () => tx.appointment.groupBy({ by: ['staffId'], _count: { _all: true } }),
      () => tx.appointment.groupBy({ by: ['staffId'], where: { startsAt: { gte: now }, status: { in: [...ACTIVE_FUTURE] } }, _count: { _all: true } }),
    );
    const activeStaff = staff.filter((m) => m.isActive);
    const linksOf = (serviceId: string) => links.filter((l) => l.serviceId === serviceId).map((l) => l.staffId);
    const doers = (serviceId: string) => {
      const ids = linksOf(serviceId);
      return ids.length ? activeStaff.filter((m) => ids.includes(m.id)) : activeStaff;
    };
    const serviceCount = new Map(serviceUse.map((r) => [r.serviceId, r._count._all]));
    const staffCount = new Map(staffUse.map((r) => [r.staffId, r._count._all]));
    const upcomingCount = new Map(future.map((r) => [r.staffId, r._count._all]));
    return {
      shop,
      plan: sub?.plan ? { name: sub.plan.name, maxStaff: sub.plan.maxStaff } : null,
      activeStaff: activeStaff.length,
      colors: STAFF_COLORS,
      services: services.map((x) => {
        const ids = linksOf(x.id);
        return {
          id: x.id,
          name: x.name,
          durationMin: x.durationMin,
          priceMinor: x.priceMinor,
          isActive: x.isActive,
          staffIds: ids.length ? ids : null,
          // Müşteri sayfasında görünür mü: satışta ve yapan en az bir aktif çalışan var
          bookable: x.isActive && doers(x.id).length > 0,
          appointments: serviceCount.get(x.id) ?? 0,
        };
      }),
      staff: staff.map((m) => ({
        id: m.id,
        name: m.name,
        color: m.color,
        isActive: m.isActive,
        isOwner: m.user?.role === 'OWNER',
        account:
          m.user && m.user.role === 'STAFF'
            ? { email: m.user.email, isActive: m.user.isActive, lastLoginAt: m.user.lastLoginAt, temporary: m.user.passwordTemporary }
            : null,
        serviceIds: services.filter((x) => x.isActive && (linksOf(x.id).length === 0 || linksOf(x.id).includes(m.id))).map((x) => x.id),
        appointments: staffCount.get(m.id) ?? 0,
        upcoming: upcomingCount.get(m.id) ?? 0,
      })),
    };
  });
}

// ───────────────────────── hizmetler ─────────────────────────

async function checkStaffIds(tx: Tx, ids: string[] | null) {
  if (ids === null) return;
  if (ids.length === 0) throw new HttpError(400, 'SERVICE_NEEDS_STAFF');
  const n = await tx.staff.count({ where: { id: { in: ids } } });
  if (n !== new Set(ids).size) throw new HttpError(400, 'UNKNOWN_STAFF');
}

export async function saveService(db: TenantDb, id: string | null, p: ServiceInput, actorId: string) {
  const shopId = db.shopId;
  return db.run(async (tx) => {
    await checkStaffIds(tx, p.staffIds);
    const all = await tx.service.findMany({ select: { id: true, name: true, sortOrder: true } });
    if (id && !all.some((x) => x.id === id)) throw new HttpError(404, 'NOT_FOUND');
    if (all.some((x) => x.id !== id && trLower(x.name) === trLower(p.name))) throw new HttpError(409, 'SERVICE_NAME_TAKEN');
    const data = { name: p.name.trim(), durationMin: p.durationMin, priceMinor: p.priceMinor, isActive: p.isActive };
    const service = id
      ? await tx.service.update({ where: { id }, data })
      : await tx.service.create({ data: { ...data, shopId, sortOrder: Math.max(0, ...all.map((x) => x.sortOrder)) + 1 } });
    await tx.staffService.deleteMany({ where: { serviceId: service.id } });
    if (p.staffIds) await tx.staffService.createMany({ data: [...new Set(p.staffIds)].map((staffId) => ({ shopId, staffId, serviceId: service.id })) });
    await audit(tx, { shopId, actorId, action: id ? 'service.update' : 'service.create', entity: 'Service', entityId: service.id, data: { ...p } });
    await changed(tx, shopId, { serviceId: service.id });
    return service;
  });
}

export async function deleteService(db: TenantDb, id: string, actorId: string) {
  const shopId = db.shopId;
  return db.run(async (tx) => {
    const service = await tx.service.findFirst({ where: { id } });
    if (!service) throw new HttpError(404, 'NOT_FOUND');
    if ((await tx.appointment.count({ where: { serviceId: id } })) > 0) throw new HttpError(409, 'SERVICE_IN_USE');
    await tx.service.delete({ where: { id } });
    await audit(tx, { shopId, actorId, action: 'service.delete', entity: 'Service', entityId: id, data: { name: service.name } });
    await changed(tx, shopId, { serviceId: id });
  });
}

/** Müşteri sayfasındaki sıra. ids dükkânın bütün hizmetleri (ya da çalışanları) olmalı. */
export async function reorder(db: TenantDb, kind: 'service' | 'staff', ids: string[], actorId: string) {
  const shopId = db.shopId;
  return db.run(async (tx) => {
    const current = kind === 'service' ? await tx.service.findMany({ select: { id: true } }) : await tx.staff.findMany({ select: { id: true } });
    const want = new Set(ids);
    if (want.size !== ids.length || current.length !== ids.length || !current.every((c) => want.has(c.id))) throw new HttpError(400, 'ORDER_MISMATCH');
    for (const [i, rowId] of ids.entries()) {
      if (kind === 'service') await tx.service.update({ where: { id: rowId }, data: { sortOrder: i + 1 } });
      else await tx.staff.update({ where: { id: rowId }, data: { sortOrder: i + 1 } });
    }
    await audit(tx, { shopId, actorId, action: `${kind}.reorder`, entity: kind === 'service' ? 'Service' : 'Staff' });
    await changed(tx, shopId, {});
  });
}

// ───────────────────────── çalışanlar ─────────────────────────

/** Çalışanın yaptığı aktif hizmetleri istenen kümeye getirir ("Herkes" hizmeti gerekirse açık listeye dönüşür). */
async function setStaffServices(tx: Tx, shopId: string, staffId: string, wanted: string[]) {
  const [services, links, others] = await inOrder(
    () => tx.service.findMany({ where: { isActive: true }, select: { id: true, name: true } }),
    () => tx.staffService.findMany(),
    () => tx.staff.findMany({ where: { isActive: true, id: { not: staffId } }, select: { id: true } }),
  );
  const unknown = wanted.filter((w) => !services.some((s) => s.id === w));
  if (unknown.length) throw new HttpError(400, 'UNKNOWN_SERVICE');
  for (const svc of services) {
    const rows = links.filter((l) => l.serviceId === svc.id);
    const explicit = rows.length > 0;
    const does = !explicit || rows.some((r) => r.staffId === staffId);
    const want = wanted.includes(svc.id);
    if (want === does) continue;
    if (want) {
      await tx.staffService.create({ data: { shopId, staffId, serviceId: svc.id } });
    } else if (explicit) {
      if (rows.length === 1) throw new HttpError(409, 'SERVICE_NEEDS_STAFF', { service: svc.name });
      await tx.staffService.delete({ where: { staffId_serviceId: { staffId, serviceId: svc.id } } });
    } else {
      // "Herkes" hizmetini bu çalışan yapmayacak: diğer aktif çalışanlarla açık liste
      if (others.length === 0) throw new HttpError(409, 'SERVICE_NEEDS_STAFF', { service: svc.name });
      await tx.staffService.createMany({ data: others.map((o) => ({ shopId, staffId: o.id, serviceId: svc.id })) });
    }
  }
}

async function checkLimit(tx: Tx, shopId: string) {
  await lockShop(tx, shopId);
  const sub = await tx.subscription.findFirst({ include: { plan: { select: { name: true, maxStaff: true } } } });
  if (!sub?.plan) return;
  const active = await tx.staff.count({ where: { isActive: true } });
  if (active >= sub.plan.maxStaff) throw new HttpError(409, 'STAFF_LIMIT', { maxStaff: sub.plan.maxStaff, plan: sub.plan.name });
}

/**
 * Çalışan ekler ya da günceller. Pasife alınırken ileri tarihli randevuları varsa policy=REJECT ile
 * { ok: false, conflicts } döner; CANCEL_AND_NOTIFY randevuları iptal eder ve müşterilere haber verir.
 * Pasife alınan çalışanın panel girişi de kapanır (dükkân sahibininki hariç).
 */
export async function saveStaff(db: TenantDb, id: string | null, p: StaffInput, policy: 'REJECT' | 'CANCEL_AND_NOTIFY', actorId: string | null, now: Date) {
  const shopId = db.shopId;
  return db.run(async (tx) => {
    const before = id ? await tx.staff.findFirst({ where: { id }, include: { user: { select: { id: true, role: true } } } }) : null;
    if (id && !before) throw new HttpError(404, 'NOT_FOUND');
    if (p.isActive && (!before || !before.isActive)) await checkLimit(tx, shopId);

    let canceled = 0;
    if (before?.isActive && !p.isActive) {
      const conflicts = await tx.appointment.findMany({
        where: { staffId: before.id, startsAt: { gte: now }, status: { in: [...ACTIVE_FUTURE] } },
        orderBy: { startsAt: 'asc' },
        include: CONFLICT_NAMES,
      });
      if (conflicts.length && policy === 'REJECT') return { ok: false as const, conflicts };
      const shop = await tx.shop.findUniqueOrThrow({ where: { id: shopId }, select: { notifyChannels: true } });
      await cancelAppointments(tx, shop.notifyChannels, conflicts, 'SHOP_MANUAL');
      canceled = conflicts.length;
      if (before.user?.role === 'STAFF') await tx.user.update({ where: { id: before.user.id }, data: { isActive: false } });
    }

    const data = { name: p.name.trim(), color: p.color, isActive: p.isActive };
    const staff = before
      ? await tx.staff.update({ where: { id: before.id }, data })
      : await tx.staff.create({
          data: { ...data, shopId, sortOrder: Math.max(0, ...(await tx.staff.findMany({ select: { sortOrder: true } })).map((x) => x.sortOrder)) + 1 },
        });
    await setStaffServices(tx, shopId, staff.id, p.serviceIds);
    await audit(tx, {
      shopId,
      actorId,
      action: before ? 'staff.update' : 'staff.create',
      entity: 'Staff',
      entityId: staff.id,
      data: { name: p.name, isActive: p.isActive, services: p.serviceIds.length, canceled },
    });
    await changed(tx, shopId, { staffId: staff.id });
    return { ok: true as const, staff, canceled };
  });
}

export async function deleteStaff(db: TenantDb, id: string, actorId: string) {
  const shopId = db.shopId;
  return db.run(async (tx) => {
    const staff = await tx.staff.findFirst({ where: { id }, include: { user: { select: { id: true, role: true } } } });
    if (!staff) throw new HttpError(404, 'NOT_FOUND');
    if ((await tx.appointment.count({ where: { staffId: id } })) > 0) throw new HttpError(409, 'STAFF_IN_USE');
    // Açık listesinde yalnızca bu çalışan olan hizmet, satır silinince "Herkes"e dönerdi
    const links = await tx.staffService.findMany({ include: { service: { select: { name: true } } } });
    for (const l of links.filter((x) => x.staffId === id)) {
      if (links.filter((x) => x.serviceId === l.serviceId).length === 1) throw new HttpError(409, 'SERVICE_NEEDS_STAFF', { service: l.service.name });
    }
    if (staff.user?.role === 'STAFF') await tx.user.update({ where: { id: staff.user.id }, data: { isActive: false } });
    await tx.staff.delete({ where: { id } });
    await audit(tx, { shopId, actorId, action: 'staff.delete', entity: 'Staff', entityId: id, data: { name: staff.name } });
    await changed(tx, shopId, { staffId: id });
  });
}

// ───────────────────────── panel girişi ─────────────────────────

/**
 * Çalışana panel girişi açar (ya da kapalı girişini yeniden açar, e-postasını değiştirir) ve geçici şifre verir.
 * Çalışan ilk girişte kendi şifresini belirler. Dükkân sahibinin girişi buradan değiştirilmez.
 */
export async function setStaffAccount(db: TenantDb, staffId: string, emailRaw: string, actorId: string) {
  const shopId = db.shopId;
  const email = emailRaw.trim().toLowerCase();
  const password = temporaryPassword();
  const passwordHash = await hashPassword(password);
  try {
    return await db.run(async (tx) => {
      const staff = await tx.staff.findFirst({ where: { id: staffId }, include: { user: true } });
      if (!staff) throw new HttpError(404, 'NOT_FOUND');
      if (!staff.isActive) throw new HttpError(409, 'STAFF_INACTIVE');
      if (staff.user?.role === 'OWNER') throw new HttpError(409, 'OWNER_ACCOUNT');
      const data = { email, passwordHash, passwordTemporary: true, isActive: true, name: staff.name };
      const user = staff.user
        ? await tx.user.update({ where: { id: staff.user.id }, data })
        : await tx.user.create({ data: { ...data, shopId, role: 'STAFF' } });
      if (!staff.user) await tx.staff.update({ where: { id: staff.id }, data: { userId: user.id } });
      await audit(tx, { shopId, actorId, action: 'staff.account.set', entity: 'User', entityId: user.id, data: { staffId, email } });
      return { email, password };
    });
  } catch (e) {
    // E-posta başka bir hesapta (bu dükkânda ya da başka dükkânda) kullanılıyor
    if ((e as { code?: string }).code === 'P2002') throw new HttpError(409, 'EMAIL_TAKEN');
    throw e;
  }
}

export async function disableStaffAccount(db: TenantDb, staffId: string, actorId: string) {
  const shopId = db.shopId;
  return db.run(async (tx) => {
    const staff = await tx.staff.findFirst({ where: { id: staffId }, include: { user: { select: { id: true, role: true } } } });
    if (!staff) throw new HttpError(404, 'NOT_FOUND');
    if (staff.user?.role !== 'STAFF') throw new HttpError(409, staff.user ? 'OWNER_ACCOUNT' : 'NO_ACCOUNT');
    await tx.user.update({ where: { id: staff.user.id }, data: { isActive: false } });
    await audit(tx, { shopId, actorId, action: 'staff.account.disable', entity: 'User', entityId: staff.user.id, data: { staffId } });
  });
}

/** Kullanıcı kendi şifresini değiştirir; geçici şifre işareti kalkar. */
export async function changePassword(db: TenantDb, userId: string, current: string, next: string) {
  const shopId = db.shopId;
  if (next.length < 8) throw new HttpError(400, 'WEAK_PASSWORD');
  const user = await db.run((tx) => tx.user.findFirst({ where: { id: userId } }));
  if (!user || !(await verifyPassword(current, user.passwordHash))) throw new HttpError(400, 'WRONG_PASSWORD');
  if (current === next) throw new HttpError(400, 'SAME_PASSWORD');
  const passwordHash = await hashPassword(next);
  await db.run(async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { passwordHash, passwordTemporary: false } });
    await audit(tx, { shopId, actorId: userId, action: 'user.password_change', entity: 'User', entityId: userId });
  });
}
