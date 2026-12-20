/**
 * Süper Admin uç noktaları. Hepsi sistem istemcisiyle çalışır (dükkânlar arası); her değişiklik AuditLog'a yazılır.
 *
 *  POST  /admin/auth/login                    e-posta + şifre → bilet (ilk girişte doğrulama uygulaması kurulumu)
 *  POST  /admin/auth/totp                     bilet + 6 haneli kod → oturum (8 saat)
 *  GET   /admin/me
 *  GET   /admin/overview                      durum kartları, aylık gelir, MRR
 *  PUT   /admin/shops/:id/sms-quota           aylık SMS hakkı { quota: sayı | null (planın) }
 *  GET   /admin/shops?q&status&sms            dükkân listesi (sms: warn | over | attention; bu ayki SMS ve kota)
 *  POST  /admin/shops                         yeni dükkân (deneme süresiyle) + sahibin geçici şifresi
 *  GET   /admin/slug-check?slug               adres uygun mu
 *  GET   /admin/shops/:id                     ayrıntı: abonelik, kullanım, ödemeler, geçmiş
 *  PATCH /admin/shops/:id                     { isPublished }
 *  POST  /admin/shops/:id/subscription        { action: EXTEND_TRIAL | EXTEND_GRACE | SUSPEND | RESUME | CHANGE_PLAN }
 *  POST  /admin/shops/:id/payments            elle ödeme kaydı (havale, nakit…)
 *  POST  /admin/shops/:id/reset-owner-password
 *  GET   /admin/payments?status&from&to&q
 *  POST  /admin/payments/:id/refund           { reason, rollback }
 *  GET   /admin/revenue?months=12
 *  GET   /admin/plans · POST /admin/plans · PATCH /admin/plans/:id
 *  GET   /admin/system                        kullanım, bildirim kuyruğu sağlığı, işlem geçmişi
 *  GET   /admin/settings · PUT /admin/settings   platform ayarları { phoneVerification } (müşteri doğrulama kodu)
 *  GET   /admin/board-layout · PUT /admin/board-layout   salon ekranı (TV) görünümü: çözünürlüğe göre profiller; bağlı TV'lerin boyutları
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { auditLog, listPayments, listShops, overview, revenueByMonth, shopDetail, systemStats } from '../../admin/queries';
import { PAYMENT_METHODS, createShop, recordPayment, refundPayment, resetOwnerPassword, setSmsQuota, savePlan, setPublished, subscriptionAction } from '../../admin/service';
import { slugProblem, slugify } from '../../admin/slug';
import { generateSecret, otpauthUrl, verifyCode } from '../../admin/totp';
import { platformSettings, setPhoneVerification } from '../../platform';
import { BoardLayoutSchema, DEFAULT_BOARD_LAYOUT, boardLayout, setBoardLayout } from '../../board-layout';
import { DUMMY_HASH, bearer, signAdmin, verifyAdmin, verifyPassword } from '../auth';
import { HttpError } from '../errors';
import { Limiter } from '../ratelimit';
import { nowOf } from '../context';
import type { Deps } from '../context';

const Id = z.object({ id: z.uuid() });
const Status = z.enum(['TRIAL', 'ACTIVE', 'PAST_DUE', 'PASSIVE']);
const Money = z.number().int().min(0).max(100_000_000); // kuruş: en fazla 1.000.000 ₺
const Text = (max: number) => z.string().trim().max(max);
const SESSION = '8h';

async function requireAdmin(d: Deps, req: FastifyRequest) {
  const token = bearer(req.headers.authorization);
  const t = token ? await verifyAdmin(d.tokens, token, 'admin') : null;
  if (!t) throw new HttpError(401, 'UNAUTHORIZED');
  // Hesap kapatıldıysa ya da yetkisi alındıysa açık oturum da hemen geçersiz olur
  const user = await d.system.user.findUnique({ where: { id: t.sub }, select: { id: true, name: true, email: true, role: true, isActive: true } });
  if (!user || !user.isActive || user.role !== 'SUPER_ADMIN') throw new HttpError(401, 'UNAUTHORIZED');
  return user;
}

export function adminRoutes(d: Deps) {
  // Şifre: aynı adres + e-posta için 15 dakikada 5 hatalı deneme. Kod: aynı hesap için 15 dakikada 5 hatalı kod.
  const passwordTries = new Limiter(5, 15 * 60_000);
  const codeTries = new Limiter(5, 15 * 60_000);
  const tooMany = (wait: number) => new HttpError(429, 'TOO_MANY_ATTEMPTS', { retryAfterSec: wait });

  return async (f: FastifyInstance) => {
    // ───────────── giriş ─────────────

    f.post('/admin/auth/login', async (req) => {
      const body = z.object({ email: z.email().max(200), password: z.string().min(1).max(200) }).parse(req.body);
      const email = body.email.trim().toLowerCase();
      const key = `${req.ip}|${email}`;
      const wait = passwordTries.check(key);
      if (wait) throw tooMany(wait);
      const user = await d.system.user.findUnique({ where: { email } });
      const ok = await verifyPassword(body.password, user?.passwordHash ?? DUMMY_HASH);
      // Berber hesabıyla gelinirse de aynı yanıt: hangi adresin yönetici olduğu dışarıdan anlaşılmasın
      if (!user || !ok || !user.isActive || user.role !== 'SUPER_ADMIN') {
        passwordTries.hit(key);
        throw new HttpError(401, 'INVALID_CREDENTIALS');
      }
      passwordTries.reset(key);
      if (!user.totpSecret) {
        const secret = generateSecret();
        const ticket = await signAdmin(d.tokens, { typ: 'admin-ticket', sub: user.id, enroll: secret }, '10m');
        return { step: 'TOTP_SETUP', ticket, secret, otpauthUrl: otpauthUrl(secret, user.email) };
      }
      return { step: 'TOTP', ticket: await signAdmin(d.tokens, { typ: 'admin-ticket', sub: user.id }, '10m') };
    });

    f.post('/admin/auth/totp', async (req) => {
      const body = z.object({ ticket: z.string().min(1).max(2000), code: z.string().min(6).max(12) }).parse(req.body);
      const t = await verifyAdmin(d.tokens, body.ticket, 'admin-ticket');
      if (!t) throw new HttpError(401, 'TICKET_EXPIRED');
      const wait = codeTries.check(t.sub);
      if (wait) throw tooMany(wait);
      const user = await d.system.user.findUnique({ where: { id: t.sub } });
      if (!user || !user.isActive || user.role !== 'SUPER_ADMIN') throw new HttpError(401, 'UNAUTHORIZED');

      const secret = t.enroll ?? user.totpSecret;
      if (!secret) throw new HttpError(409, 'TOTP_NOT_SET');
      if (t.enroll && user.totpSecret) throw new HttpError(409, 'ALREADY_ENROLLED');
      const step = verifyCode(secret, body.code, nowOf(d).getTime());
      if (step === null) {
        codeTries.hit(t.sub);
        throw new HttpError(401, 'INVALID_CODE');
      }
      // Aynı kod ikinci kez kullanılamaz (ekran görüntüsü / omuz üstünden görülen kodla giriş olmasın)
      const saved = await d.system.user.updateMany({
        where: {
          id: user.id,
          OR: [{ totpLastStep: null }, { totpLastStep: { lt: step } }],
          ...(t.enroll ? { totpSecret: null } : {}),
        },
        data: { totpLastStep: step, lastLoginAt: nowOf(d), ...(t.enroll ? { totpSecret: t.enroll } : {}) },
      });
      if (saved.count === 0) throw new HttpError(401, t.enroll ? 'ALREADY_ENROLLED' : 'CODE_USED');
      codeTries.reset(t.sub);
      await d.system.auditLog.create({ data: { actorId: user.id, action: t.enroll ? 'admin.totp.enroll' : 'admin.login', entity: 'User', entityId: user.id, data: { ip: req.ip } } });
      const token = await signAdmin(d.tokens, { typ: 'admin', sub: user.id }, SESSION);
      return { token, user: { id: user.id, name: user.name, email: user.email } };
    });

    f.get('/admin/me', async (req) => {
      const u = await requireAdmin(d, req);
      return { user: { id: u.id, name: u.name, email: u.email } };
    });

    // ───────────── özet ve dükkânlar ─────────────

    f.get('/admin/overview', async (req) => {
      await requireAdmin(d, req);
      return overview(d.system, nowOf(d));
    });

    f.get('/admin/shops', async (req) => {
      await requireAdmin(d, req);
      const q = z.object({ q: Text(100).optional(), status: Status.optional(), sms: z.enum(['warn', 'over', 'attention']).optional() }).parse(req.query);
      return listShops(d.system, q, nowOf(d));
    });

    f.get('/admin/slug-check', async (req) => {
      await requireAdmin(d, req);
      const q = z.object({ slug: z.string().max(80).optional(), name: z.string().max(120).optional() }).parse(req.query);
      const slug = q.slug ?? slugify(q.name ?? '');
      const problem = slugProblem(slug);
      if (problem) return { slug, ok: false, problem };
      const [shop, alias] = await Promise.all([
        d.system.shop.findUnique({ where: { slug }, select: { id: true } }),
        d.system.shopSlugAlias.findUnique({ where: { slug }, select: { slug: true } }),
      ]);
      if (shop || alias) {
        // Boştaki ilk numaralı öneri
        for (let i = 2; i < 50; i++) {
          const s = `${slug.slice(0, 37)}-${i}`;
          const [a, b] = await Promise.all([d.system.shop.findUnique({ where: { slug: s } }), d.system.shopSlugAlias.findUnique({ where: { slug: s } })]);
          if (!a && !b) return { slug, ok: false, problem: 'Bu adres kullanılıyor', suggestion: s };
        }
        return { slug, ok: false, problem: 'Bu adres kullanılıyor' };
      }
      return { slug, ok: true };
    });

    f.post('/admin/shops', async (req, reply) => {
      const admin = await requireAdmin(d, req);
      const body = z
        .object({
          name: Text(120).min(2),
          slug: z.string().trim().toLowerCase().max(40),
          phone: Text(30).optional().nullable(),
          address: Text(300).optional().nullable(),
          ownerName: Text(120).min(2),
          ownerEmail: z.email().max(200),
          planId: z.uuid().optional().nullable(),
          trialDays: z.number().int().min(0).max(180).default(14),
        })
        .parse(req.body);
      const created = await createShop(d.system, body, admin.id, nowOf(d));
      return reply.code(201).send(created);
    });

    f.get('/admin/shops/:id', async (req) => {
      await requireAdmin(d, req);
      const { id } = Id.parse(req.params);
      return shopDetail(d.system, id, nowOf(d));
    });

    f.patch('/admin/shops/:id', async (req) => {
      const admin = await requireAdmin(d, req);
      const { id } = Id.parse(req.params);
      const body = z.object({ isPublished: z.boolean() }).parse(req.body);
      return setPublished(d.system, id, body.isPublished, admin.id);
    });

    f.post('/admin/shops/:id/subscription', async (req) => {
      const admin = await requireAdmin(d, req);
      const { id } = Id.parse(req.params);
      const Days = z.number().int().min(1).max(365);
      const body = z
        .discriminatedUnion('action', [
          z.object({ action: z.literal('EXTEND_TRIAL'), days: Days }),
          z.object({ action: z.literal('EXTEND_GRACE'), days: Days }),
          z.object({ action: z.literal('SUSPEND'), reason: Text(300).min(3) }),
          z.object({ action: z.literal('RESUME') }),
          z.object({ action: z.literal('CHANGE_PLAN'), planId: z.uuid().nullable() }),
        ])
        .parse(req.body);
      await subscriptionAction(d.system, id, body, admin.id, nowOf(d));
      return shopDetail(d.system, id, nowOf(d));
    });

    f.post('/admin/shops/:id/payments', async (req, reply) => {
      const admin = await requireAdmin(d, req);
      const { id } = Id.parse(req.params);
      const body = z
        .object({
          months: z.number().int().min(1).max(36),
          amountMinor: Money.min(1),
          method: z.enum(PAYMENT_METHODS),
          planId: z.uuid().nullable().optional(),
          paidAt: z.iso.datetime({ offset: true }).transform((v) => new Date(v)).optional().nullable(),
          invoiceNo: Text(60).optional().nullable(),
          note: Text(300).optional().nullable(),
        })
        .parse(req.body);
      const now = nowOf(d);
      if (body.paidAt && body.paidAt.getTime() > now.getTime() + 60_000) throw new HttpError(400, 'VALIDATION', { message: 'Ödeme tarihi ileride olamaz' });
      const r = await recordPayment(d.system, id, body, admin.id, now);
      return reply.code(201).send({ payment: r.payment, detail: await shopDetail(d.system, id, now) });
    });

    // Aylık SMS hakkı: { quota: sayı } bu dükkâna özel, { quota: null } planın kotası
    f.put('/admin/shops/:id/sms-quota', async (req) => {
      const admin = await requireAdmin(d, req);
      const { id } = Id.parse(req.params);
      const body = z.object({ quota: z.number().int().min(0).max(1_000_000).nullable() }).parse(req.body);
      await setSmsQuota(d.system, id, body.quota, admin.id);
      return shopDetail(d.system, id, nowOf(d));
    });

    f.post('/admin/shops/:id/reset-owner-password', async (req) => {
      const admin = await requireAdmin(d, req);
      const { id } = Id.parse(req.params);
      return resetOwnerPassword(d.system, id, admin.id);
    });

    // ───────────── ödemeler ─────────────

    f.get('/admin/payments', async (req) => {
      await requireAdmin(d, req);
      const q = z
        .object({
          status: z.enum(['PENDING', 'PAID', 'FAILED', 'REFUNDED']).optional(),
          from: z.iso.datetime({ offset: true }).transform((v) => new Date(v)).optional(),
          to: z.iso.datetime({ offset: true }).transform((v) => new Date(v)).optional(),
          q: Text(100).optional(),
          limit: z.coerce.number().int().min(1).max(500).default(200),
        })
        .parse(req.query);
      return listPayments(d.system, q);
    });

    f.post('/admin/payments/:id/refund', async (req) => {
      const admin = await requireAdmin(d, req);
      const { id } = Id.parse(req.params);
      const body = z.object({ reason: Text(300).min(3), rollback: z.boolean().default(true) }).parse(req.body);
      const r = await refundPayment(d.system, id, body, admin.id, nowOf(d));
      return { payment: r.payment, detail: await shopDetail(d.system, r.payment.shopId, nowOf(d)) };
    });

    f.get('/admin/revenue', async (req) => {
      await requireAdmin(d, req);
      const q = z.object({ months: z.coerce.number().int().min(1).max(36).default(12) }).parse(req.query);
      return { months: await revenueByMonth(d.system, q.months, nowOf(d)) };
    });

    // ───────────── planlar ─────────────

    const PlanBody = z.object({
      code: z.string().trim().toLowerCase().regex(/^[a-z0-9-]{2,30}$/, 'Küçük harf, rakam ve tire; 2–30 karakter'),
      name: Text(60).min(2),
      priceMinor: Money,
      intervalMonths: z.number().int().min(1).max(24),
      maxStaff: z.number().int().min(1).max(100),
      smsQuotaMonthly: z.number().int().min(0).max(100_000),
      isActive: z.boolean().default(true),
    });

    f.get('/admin/plans', async (req) => {
      await requireAdmin(d, req);
      const [plans, usage] = await Promise.all([
        d.system.plan.findMany({ orderBy: [{ isActive: 'desc' }, { priceMinor: 'asc' }] }),
        d.system.subscription.groupBy({ by: ['planId'], _count: { _all: true } }),
      ]);
      const used = new Map(usage.map((u) => [u.planId, u._count._all]));
      return { plans: plans.map((p) => ({ ...p, shops: used.get(p.id) ?? 0 })) };
    });

    f.post('/admin/plans', async (req, reply) => {
      const admin = await requireAdmin(d, req);
      return reply.code(201).send(await savePlan(d.system, null, PlanBody.parse(req.body), admin.id));
    });

    f.patch('/admin/plans/:id', async (req) => {
      const admin = await requireAdmin(d, req);
      const { id } = Id.parse(req.params);
      return savePlan(d.system, id, PlanBody.parse(req.body), admin.id);
    });

    // ───────────── sistem ─────────────

    f.get('/admin/system', async (req) => {
      await requireAdmin(d, req);
      return systemStats(d.system, nowOf(d));
    });

    // Platform ayarları: müşteriden telefon doğrulama kodu istensin mi
    f.get('/admin/settings', async (req) => {
      await requireAdmin(d, req);
      return platformSettings(d.system);
    });

    f.put('/admin/settings', async (req) => {
      const admin = await requireAdmin(d, req);
      const body = z.object({ phoneVerification: z.boolean() }).parse(req.body);
      return setPhoneVerification(d.system, body.phoneVerification, admin.id);
    });

    // Salon ekranı görünümü. Yanında dükkânlardaki TV'lerin bildirdiği ekran boyutları (hangi profile düştükleri)
    f.get('/admin/board-layout', async (req) => {
      await requireAdmin(d, req);
      const [profiles, screens] = await Promise.all([
        boardLayout(d.system),
        d.system.device.findMany({
          where: { scope: 'BOARD_TV', revokedAt: null },
          orderBy: [{ lastSeenAt: { sort: 'desc', nulls: 'last' } }],
          take: 100,
          select: { id: true, name: true, screen: true, lastSeenAt: true, shop: { select: { id: true, name: true } } },
        }),
      ]);
      return {
        profiles,
        defaults: DEFAULT_BOARD_LAYOUT,
        screens: screens.map((x) => ({ id: x.id, name: x.name, screen: x.screen, lastSeenAt: x.lastSeenAt, shopId: x.shop.id, shopName: x.shop.name })),
      };
    });

    f.put('/admin/board-layout', async (req) => {
      const admin = await requireAdmin(d, req);
      const body = z.object({ profiles: BoardLayoutSchema }).parse(req.body);
      return { profiles: await setBoardLayout(d.system, body.profiles, admin.id) };
    });

    f.get('/admin/audit', async (req) => {
      await requireAdmin(d, req);
      const q = z.object({ shopId: z.uuid().optional(), limit: z.coerce.number().int().min(1).max(500).default(100) }).parse(req.query);
      return { entries: await auditLog(d.system, q) };
    });
  };
}
