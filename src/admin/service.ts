/**
 * Süper Admin işlemleri. Hepsi sistem istemcisiyle (berber_system, RLS'i atlar) çalışır, çünkü dükkânlar arası
 * çalışır; her değişiklik aynı transaction'da AuditLog'a yazılır ("kim, ne zaman, ne yaptı").
 *
 * Abonelik satırı değiştiren işlemler satırı FOR UPDATE ile kilitler: iki yönetici aynı anda ödeme kaydederse
 * ikincisi birincinin uzattığı tarihten devam eder, bir uzatma kaybolmaz.
 */
import type { Prisma, PrismaClient } from '../../generated/prisma/client';
import { hashPassword } from '../api/auth';
import { HttpError } from '../api/errors';
import { effectiveStatus } from '../api/subscription';
import { publish } from '../calendar.service';
import { STAFF_COLORS } from '../catalog.service';
import { GRACE_DAYS, addDaysMs, applyPayment, canExtendTrial, resumeStatus } from './billing';
import { randomShortCode, slugProblem, temporaryPassword } from './slug';

type Tx = Prisma.TransactionClient;

export const PAYMENT_METHODS = ['HAVALE', 'NAKIT', 'KART', 'DIGER'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

async function audit(tx: Tx, p: { actorId: string; shopId: string | null; action: string; entity: string; entityId?: string | null; data?: Prisma.InputJsonValue }) {
  await tx.auditLog.create({ data: { actorId: p.actorId, shopId: p.shopId, action: p.action, entity: p.entity, entityId: p.entityId ?? null, data: p.data } });
}

/** Aboneliği kilitleyerek okur; yoksa (eski kayıtlarda olabilir) deneme süresi bitmiş bir satır açar. */
async function lockSubscription(tx: Tx, shopId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Subscription" WHERE "shopId" = ${shopId}::uuid FOR UPDATE`;
  if (rows.length) return tx.subscription.findUniqueOrThrow({ where: { shopId } });
  const shop = await tx.shop.findUnique({ where: { id: shopId }, select: { id: true } });
  if (!shop) throw new HttpError(404, 'SHOP_NOT_FOUND');
  return tx.subscription.create({ data: { shopId, status: 'TRIAL', trialEndsAt: null } });
}

/** Online randevu açıldı / kapandı: müşteri sayfası akıştan haber alıp yenilensin. */
const announce = (tx: Tx, shopId: string) => publish(tx, shopId, { type: 'availability.changed' });

// ───────────────────────── dükkân aç ─────────────────────────

export interface NewShop {
  name: string;
  slug: string;
  phone?: string | null;
  address?: string | null;
  ownerName: string;
  ownerEmail: string;
  planId?: string | null;
  trialDays: number;
}

/**
 * Dükkânı deneme süresiyle açar: sahibin hesabı (geçici şifre, bir kez gösterilir), sahibin kendisi çalışan
 * olarak, haftalık mesai Pzt–Cmt 09:00–19:00, Pazar kapalı. Hizmetleri dükkân sahibi kendi panelinden ekler.
 */
export async function createShop(system: PrismaClient, input: NewShop, actorId: string, now: Date) {
  const problem = slugProblem(input.slug);
  if (problem) throw new HttpError(400, 'INVALID_SLUG', { message: problem });
  const email = input.ownerEmail.trim().toLowerCase();
  const password = temporaryPassword();
  const passwordHash = await hashPassword(password);

  for (let attempt = 0; ; attempt++) {
    try {
      return await system.$transaction(async (tx) => {
        // Transaction tek bağlantı kullanır: sorgular sırayla
        const slugTaken = await tx.shop.findUnique({ where: { slug: input.slug }, select: { id: true } });
        const aliasTaken = await tx.shopSlugAlias.findUnique({ where: { slug: input.slug }, select: { slug: true } });
        const emailTaken = await tx.user.findUnique({ where: { email }, select: { id: true } });
        if (slugTaken || aliasTaken) throw new HttpError(409, 'SLUG_TAKEN');
        if (emailTaken) throw new HttpError(409, 'EMAIL_TAKEN');
        if (input.planId) {
          const plan = await tx.plan.findUnique({ where: { id: input.planId } });
          if (!plan || !plan.isActive) throw new HttpError(400, 'PLAN_NOT_FOUND');
        }
        const shop = await tx.shop.create({
          data: {
            slug: input.slug,
            shortCode: randomShortCode(),
            name: input.name.trim(),
            phone: input.phone || null,
            address: input.address || null,
            subscription: { create: { status: 'TRIAL', trialEndsAt: addDaysMs(now, input.trialDays), planId: input.planId || null } },
          },
        });
        const owner = await tx.user.create({ data: { shopId: shop.id, email, passwordHash, passwordTemporary: true, name: input.ownerName.trim(), role: 'OWNER' } });
        await tx.staff.create({ data: { shopId: shop.id, name: input.ownerName.trim().split(/\s+/)[0], userId: owner.id, sortOrder: 1, color: STAFF_COLORS[0] } });
        for (let weekday = 1; weekday <= 7; weekday++) {
          await tx.workingDay.create({
            data: { shopId: shop.id, weekday, isOpen: weekday !== 7, intervals: { create: [{ startMin: 9 * 60, endMin: 19 * 60 }] } },
          });
        }
        await audit(tx, {
          actorId,
          shopId: shop.id,
          action: 'admin.shop.create',
          entity: 'Shop',
          entityId: shop.id,
          data: { slug: shop.slug, ownerEmail: email, trialDays: input.trialDays, planId: input.planId ?? null },
        });
        return { shop: { id: shop.id, slug: shop.slug, shortCode: shop.shortCode, name: shop.name }, owner: { id: owner.id, email }, password };
      });
    } catch (e) {
      // QR kısa kodu (31^6 olasılık) nadiren çakışabilir: yeni kodla tekrar dene
      const target = String((e as { meta?: { target?: unknown } }).meta?.target ?? (e as Error).message);
      if ((e as { code?: string }).code === 'P2002' && /shortCode/.test(target) && attempt < 5) continue;
      throw e;
    }
  }
}

export async function setPublished(system: PrismaClient, shopId: string, isPublished: boolean, actorId: string) {
  return system.$transaction(async (tx) => {
    const shop = await tx.shop.update({ where: { id: shopId }, data: { isPublished }, select: { id: true, isPublished: true } });
    await audit(tx, { actorId, shopId, action: isPublished ? 'admin.shop.publish' : 'admin.shop.unpublish', entity: 'Shop', entityId: shopId });
    await announce(tx, shopId);
    return shop;
  });
}

/** Dükkânın aylık SMS hakkı: sayı = bu dükkâna özel; null = planın kotası. Hemen (bu ay dahil) geçerli olur. */
export async function setSmsQuota(system: PrismaClient, shopId: string, quota: number | null, actorId: string) {
  return system.$transaction(async (tx) => {
    const before = await tx.shop.findUnique({ where: { id: shopId }, select: { smsQuotaOverride: true } });
    if (!before) throw new HttpError(404, 'NOT_FOUND');
    await tx.shop.update({ where: { id: shopId }, data: { smsQuotaOverride: quota } });
    await audit(tx, { actorId, shopId, action: 'admin.shop.sms_quota', entity: 'Shop', entityId: shopId, data: { from: before.smsQuotaOverride, to: quota } });
  });
}

/** Dükkân sahibine yeni geçici şifre (bir kez gösterilir). Sahip panelden girip değiştirmelidir. */
export async function resetOwnerPassword(system: PrismaClient, shopId: string, actorId: string) {
  const password = temporaryPassword();
  const passwordHash = await hashPassword(password);
  return system.$transaction(async (tx) => {
    const owner = await tx.user.findFirst({ where: { shopId, role: 'OWNER' }, orderBy: { createdAt: 'asc' } });
    if (!owner) throw new HttpError(404, 'OWNER_NOT_FOUND');
    await tx.user.update({ where: { id: owner.id }, data: { passwordHash, passwordTemporary: true } });
    await audit(tx, { actorId, shopId, action: 'admin.owner.reset_password', entity: 'User', entityId: owner.id });
    return { email: owner.email, password };
  });
}

// ───────────────────────── abonelik ─────────────────────────

export type SubscriptionAction =
  | { action: 'EXTEND_TRIAL'; days: number }
  | { action: 'EXTEND_GRACE'; days: number }
  | { action: 'SUSPEND'; reason: string }
  | { action: 'RESUME' }
  | { action: 'CHANGE_PLAN'; planId: string | null };

export async function subscriptionAction(system: PrismaClient, shopId: string, a: SubscriptionAction, actorId: string, now: Date) {
  return system.$transaction(async (tx) => {
    const sub = await lockSubscription(tx, shopId);
    const before = effectiveStatus(sub, now);
    let data: Prisma.SubscriptionUpdateInput;
    switch (a.action) {
      case 'EXTEND_TRIAL': {
        if (!canExtendTrial(sub, now)) throw new HttpError(409, 'HAS_PAID_PERIOD');
        const from = sub.trialEndsAt && sub.trialEndsAt > now ? sub.trialEndsAt : now;
        data = { status: 'TRIAL', trialEndsAt: addDaysMs(from, a.days), canceledAt: null };
        break;
      }
      case 'EXTEND_GRACE': {
        if (!sub.currentPeriodEnd) throw new HttpError(409, 'NO_PAID_PERIOD');
        const from = sub.graceEndsAt && sub.graceEndsAt > now ? sub.graceEndsAt : now;
        data = { graceEndsAt: addDaysMs(from, a.days), ...(sub.status === 'PASSIVE' ? {} : { status: 'ACTIVE' }) };
        break;
      }
      case 'SUSPEND':
        if (sub.status === 'PASSIVE') throw new HttpError(409, 'ALREADY_SUSPENDED');
        data = { status: 'PASSIVE', canceledAt: now };
        break;
      case 'RESUME': {
        if (sub.status !== 'PASSIVE') throw new HttpError(409, 'NOT_SUSPENDED');
        const status = resumeStatus(sub, now);
        if (!status) throw new HttpError(409, 'NOTHING_TO_RESUME');
        data = { status, canceledAt: null };
        break;
      }
      case 'CHANGE_PLAN': {
        if (a.planId) {
          const plan = await tx.plan.findUnique({ where: { id: a.planId } });
          if (!plan || !plan.isActive) throw new HttpError(400, 'PLAN_NOT_FOUND');
        }
        data = { plan: a.planId ? { connect: { id: a.planId } } : { disconnect: true } };
        break;
      }
    }
    const updated = await tx.subscription.update({ where: { id: sub.id }, data });
    const after = effectiveStatus(updated, now);
    await audit(tx, {
      actorId,
      shopId,
      action: `admin.subscription.${a.action.toLowerCase()}`,
      entity: 'Subscription',
      entityId: sub.id,
      data: { ...a, before, after },
    });
    if ((before === 'PASSIVE') !== (after === 'PASSIVE')) await announce(tx, shopId);
    return updated;
  });
}

// ───────────────────────── ödemeler ─────────────────────────

export interface ManualPayment {
  months: number;
  amountMinor: number;
  method: PaymentMethod;
  planId?: string | null;
  paidAt?: Date | null;
  invoiceNo?: string | null;
  note?: string | null;
}

/** Havale, nakit vb. elle alınan ödeme: dönemi uzatır, aboneliği Aktif yapar (askıdaysa askıdan da alır). */
export async function recordPayment(system: PrismaClient, shopId: string, p: ManualPayment, actorId: string, now: Date) {
  return system.$transaction(async (tx) => {
    const sub = await lockSubscription(tx, shopId);
    const before = effectiveStatus(sub, now);
    const planId = p.planId === undefined ? sub.planId : p.planId;
    if (planId) {
      const plan = await tx.plan.findUnique({ where: { id: planId } });
      if (!plan) throw new HttpError(400, 'PLAN_NOT_FOUND');
    }
    const next = applyPayment(sub, now, p.months);
    const payment = await tx.payment.create({
      data: {
        shopId,
        subscriptionId: sub.id,
        amountMinor: p.amountMinor,
        status: 'PAID',
        provider: 'manual',
        method: p.method,
        note: p.note || null,
        invoiceNo: p.invoiceNo || null,
        recordedById: actorId,
        periodStart: next.periodStart,
        periodEnd: next.periodEnd,
        paidAt: p.paidAt ?? now,
      },
    });
    const updated = await tx.subscription.update({ where: { id: sub.id }, data: { ...next.subscription, planId } });
    await audit(tx, {
      actorId,
      shopId,
      action: 'admin.payment.record',
      entity: 'Payment',
      entityId: payment.id,
      data: { amountMinor: p.amountMinor, months: p.months, method: p.method, periodEnd: next.periodEnd.toISOString(), before },
    });
    if (before === 'PASSIVE') await announce(tx, shopId);
    return { payment, subscription: updated };
  });
}

/**
 * İade: ödeme REFUNDED olur. rollback=true ise bu ödemenin uzattığı dönem de geri alınır; bu yalnızca en son
 * ödeme için yapılabilir (arada başka ödeme varsa önce o iade edilmeli).
 */
export async function refundPayment(system: PrismaClient, paymentId: string, p: { reason: string; rollback: boolean }, actorId: string, now: Date) {
  return system.$transaction(async (tx) => {
    const found = await tx.payment.findUnique({ where: { id: paymentId } });
    if (!found) throw new HttpError(404, 'NOT_FOUND');
    const sub = await lockSubscription(tx, found.shopId);
    const payment = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
    if (payment.status !== 'PAID') throw new HttpError(409, 'NOT_REFUNDABLE');
    const before = effectiveStatus(sub, now);

    if (p.rollback) {
      if (!payment.periodStart || !payment.periodEnd || sub.currentPeriodEnd?.getTime() !== payment.periodEnd.getTime()) {
        throw new HttpError(409, 'NOT_LATEST_PAYMENT');
      }
      const otherPaid = await tx.payment.count({ where: { subscriptionId: sub.id, status: 'PAID', id: { not: payment.id } } });
      const start = payment.periodStart;
      const data: Prisma.SubscriptionUpdateInput =
        otherPaid > 0
          ? { currentPeriodEnd: start, graceEndsAt: addDaysMs(start, GRACE_DAYS) }
          : { status: sub.status === 'PASSIVE' ? 'PASSIVE' : 'TRIAL', currentPeriodStart: null, currentPeriodEnd: null, graceEndsAt: null };
      await tx.subscription.update({ where: { id: sub.id }, data });
    }
    const refunded = await tx.payment.update({
      where: { id: payment.id },
      data: { status: 'REFUNDED', failureReason: p.reason, recordedById: actorId },
    });
    const updated = await tx.subscription.findUniqueOrThrow({ where: { id: sub.id } });
    const after = effectiveStatus(updated, now);
    await audit(tx, {
      actorId,
      shopId: payment.shopId,
      action: 'admin.payment.refund',
      entity: 'Payment',
      entityId: payment.id,
      data: { amountMinor: payment.amountMinor, reason: p.reason, rollback: p.rollback, before, after },
    });
    if ((before === 'PASSIVE') !== (after === 'PASSIVE')) await announce(tx, payment.shopId);
    return { payment: refunded, subscription: updated };
  });
}

// ───────────────────────── planlar ─────────────────────────

export interface PlanInput {
  code: string;
  name: string;
  priceMinor: number;
  intervalMonths: number;
  maxStaff: number;
  smsQuotaMonthly: number;
  isActive: boolean;
}

export async function savePlan(system: PrismaClient, id: string | null, p: PlanInput, actorId: string) {
  return system.$transaction(async (tx) => {
    const plan = id ? await tx.plan.update({ where: { id }, data: p }) : await tx.plan.create({ data: { ...p, currency: 'TRY' } });
    await audit(tx, { actorId, shopId: null, action: id ? 'admin.plan.update' : 'admin.plan.create', entity: 'Plan', entityId: plan.id, data: { ...p } });
    return plan;
  });
}
