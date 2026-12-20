// Süper Admin uç noktaları: gerçek PostgreSQL üzerinde, ağ açmadan (Fastify inject). Saat elle ilerletilir.
// Çalıştırma: APP_DATABASE_URL ve SYSTEM_DATABASE_URL test veritabanını göstermeli → npm run test:admin
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '../generated/prisma/client';
import { pgAdapter } from '../src/pg';
import { buildApp } from '../src/api/app';
import { Tokens, hashPassword } from '../src/api/auth';
import type { SmsSender } from '../src/api/otp';
import { codeAt, stepOf } from '../src/admin/totp';

const appUrl = process.env.APP_DATABASE_URL;
const systemUrl = process.env.SYSTEM_DATABASE_URL;
if (!appUrl || !systemUrl) throw new Error('APP_DATABASE_URL ve SYSTEM_DATABASE_URL tanımlanmalı');

const app = new PrismaClient({ adapter: pgAdapter(appUrl) });
const system = new PrismaClient({ adapter: pgAdapter(systemUrl) });
const tokens = new Tokens('test-anahtari-en-az-otuz-iki-karakter-uzunlugunda');
const sms: SmsSender = { async send() {} };
const DAY = 86_400_000;
let clock = Date.now();
let api: Awaited<ReturnType<typeof buildApp>>;
const run = Date.now().toString(36);

async function req(method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, opts: { body?: unknown; token?: string } = {}) {
  const r = await api.inject({ method, url, payload: opts.body as object | undefined, headers: opts.token ? { authorization: `Bearer ${opts.token}` } : {} });
  return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null, headers: r.headers };
}

async function newAdmin(tag: string, password = 'yonetici-sifre-1') {
  const email = `admin-${tag}-${run}@ornek.test`;
  const user = await system.user.create({ data: { email, name: `Yönetici ${tag}`, role: 'SUPER_ADMIN', passwordHash: await hashPassword(password) } });
  return { user, email, password };
}

/** Şifre + kod ile oturum; ilk girişte doğrulama uygulamasını bağlar. Saati her girişte 30 sn ilerletir (kod tekrarı yok). */
const secrets = new Map<string, string>();
async function adminLogin(email: string, password: string) {
  clock += 30_000;
  const a = await req('POST', '/admin/auth/login', { body: { email, password } });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  if (a.body.step === 'TOTP_SETUP') secrets.set(email, a.body.secret);
  const b = await req('POST', '/admin/auth/totp', { body: { ticket: a.body.ticket, code: codeAt(secrets.get(email)!, stepOf(clock)) } });
  assert.equal(b.status, 200, JSON.stringify(b.body));
  return b.body.token as string;
}

let admin: Awaited<ReturnType<typeof newAdmin>>;
let token = '';

before(async () => {
  // Bu testler müşteri oturumunu doğrulama koduyla açar: kod açık (Süper Admin → Sistem)
  await system.platformSetting.upsert({ where: { id: 1 }, update: { phoneVerification: true }, create: { id: 1, phoneVerification: true } });
  api = await buildApp({ app, system, tokens, sms, now: () => new Date(clock) });
  admin = await newAdmin('ana');
});

after(async () => {
  await api.close();
  await Promise.all([app.$disconnect(), system.$disconnect()]);
});

test('Giriş: ilk girişte doğrulama uygulaması bağlanır; sonra şifre + kod; aynı kod ikinci kez geçmez', async () => {
  const first = await req('POST', '/admin/auth/login', { body: { email: admin.email.toUpperCase(), password: admin.password } });
  assert.equal(first.status, 200);
  assert.equal(first.body.step, 'TOTP_SETUP');
  assert.match(first.body.secret, /^[A-Z2-7]{32}$/);
  assert.match(first.body.otpauthUrl, /^otpauth:\/\/totp\/oleumsrandevu/);
  const secret = first.body.secret as string;
  secrets.set(admin.email, secret);

  assert.equal((await req('POST', '/admin/auth/totp', { body: { ticket: first.body.ticket, code: '000000' } })).body.error, 'INVALID_CODE');
  const ok = await req('POST', '/admin/auth/totp', { body: { ticket: first.body.ticket, code: codeAt(secret, stepOf(clock)) } });
  assert.equal(ok.status, 200);
  token = ok.body.token;
  assert.equal((await system.user.findUniqueOrThrow({ where: { id: admin.user.id } })).totpSecret, secret);
  // Kurulum bileti ikinci kez kullanılamaz (başka bir telefon bağlanamaz)
  assert.equal((await req('POST', '/admin/auth/totp', { body: { ticket: first.body.ticket, code: codeAt(secret, stepOf(clock) + 1) } })).body.error, 'ALREADY_ENROLLED');

  // Sonraki giriş: kod adımı; aynı 30 saniyelik kod tekrar kullanılamaz
  const second = await req('POST', '/admin/auth/login', { body: { email: admin.email, password: admin.password } });
  assert.equal(second.body.step, 'TOTP');
  assert.equal(second.body.secret, undefined, 'gizli anahtar bir daha gösterilmez');
  assert.equal((await req('POST', '/admin/auth/totp', { body: { ticket: second.body.ticket, code: codeAt(secret, stepOf(clock)) } })).body.error, 'CODE_USED');
  clock += 30_000;
  assert.equal((await req('POST', '/admin/auth/totp', { body: { ticket: second.body.ticket, code: codeAt(secret, stepOf(clock)) } })).status, 200);

  assert.equal((await req('GET', '/admin/me', { token })).body.user.email, admin.email);
  assert.equal((await req('GET', '/admin/me')).status, 401);
  assert.equal((await req('POST', '/admin/auth/login', { body: { email: admin.email, password: 'yanlis-sifre' } })).body.error, 'INVALID_CREDENTIALS');
  // Süper Admin berber panelinden giremez; berber hesabı da admin girişinden giremez (aynı yanıt)
  assert.equal((await req('POST', '/auth/login', { body: { email: admin.email, password: admin.password } })).body.error, 'ADMIN_LOGIN_REQUIRED');
  // Admin belirteci panelde, sahte bilet oturum olarak geçmez
  assert.equal((await req('GET', '/panel/me', { token })).status, 401);
  assert.equal((await req('GET', '/admin/me', { token: second.body.ticket })).status, 401);
});

test('Deneme sınırı: 5 hatalı şifre ya da 5 hatalı koddan sonra 429; hesap kapatılınca açık oturum düşer', async () => {
  const a = await newAdmin('sinir');
  for (let i = 0; i < 5; i++) assert.equal((await req('POST', '/admin/auth/login', { body: { email: a.email, password: 'yanlis' } })).status, 401);
  const blocked = await req('POST', '/admin/auth/login', { body: { email: a.email, password: a.password } });
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers['retry-after']) > 0);

  const b = await newAdmin('kod');
  const t = await adminLogin(b.email, b.password);
  const login = await req('POST', '/admin/auth/login', { body: { email: b.email, password: b.password } });
  for (let i = 0; i < 5; i++) assert.equal((await req('POST', '/admin/auth/totp', { body: { ticket: login.body.ticket, code: '111111' } })).body.error, 'INVALID_CODE');
  clock += 30_000;
  assert.equal((await req('POST', '/admin/auth/totp', { body: { ticket: login.body.ticket, code: codeAt(secrets.get(b.email)!, stepOf(clock)) } })).status, 429);

  assert.equal((await req('GET', '/admin/me', { token: t })).status, 200);
  await system.user.update({ where: { id: b.user.id }, data: { isActive: false } });
  assert.equal((await req('GET', '/admin/me', { token: t })).status, 401);
});

let shopId = '';
let slug = '';

test('Yeni dükkân: adres önerisi, sahibin geçici şifresi, deneme süresi, varsayılan mesai', async () => {
  slug = `yeni-berber-${run}`;
  const check = await req('GET', `/admin/slug-check?slug=${slug}`, { token });
  assert.deepEqual(check.body, { slug, ok: true });
  assert.equal((await req('GET', '/admin/slug-check?slug=panel', { token })).body.ok, false);
  assert.equal((await req('GET', `/admin/slug-check?name=${encodeURIComponent('Işık Kuaför')}`, { token })).body.slug, 'isik-kuafor');

  const plan = await system.plan.create({ data: { code: `p-${run}`, name: 'Deneme planı', priceMinor: 50_000, intervalMonths: 1, maxStaff: 3 } });
  const r = await req('POST', '/admin/shops', {
    token,
    body: { name: 'Yeni Berber', slug, phone: '+905551112233', ownerName: 'Ayşe Demir', ownerEmail: `Sahip-${run}@Ornek.test`, planId: plan.id, trialDays: 14 },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  shopId = r.body.shop.id;
  assert.match(r.body.shop.shortCode, /^[A-HJ-NP-Z2-9]{6}$/);
  assert.match(r.body.password, /^[a-z]{4}-\d{4}-[a-z]{2}\d{2}$/);

  // Sahip geçici şifreyle panele girer; abonelik "Deneme", 14 gün
  const login = await req('POST', '/auth/login', { body: { email: `sahip-${run}@ornek.test`, password: r.body.password } });
  assert.equal(login.status, 200);
  const me = await req('GET', '/panel/me', { token: login.body.token });
  assert.equal(me.body.subscription.status, 'TRIAL');
  assert.equal(me.body.subscription.plan, 'Deneme planı');
  assert.ok(Math.abs(Date.parse(me.body.subscription.endsAt) - (clock + 14 * DAY)) < 5000);
  const days = await system.workingDay.findMany({ where: { shopId, staffId: null }, orderBy: { weekday: 'asc' }, include: { intervals: true } });
  assert.deepEqual(days.map((x) => x.isOpen), [true, true, true, true, true, true, false]);
  assert.equal((await system.staff.count({ where: { shopId } })), 1);
  assert.equal((await req('GET', `/public/shops/${slug}`)).body.bookingOpen, true);

  // Aynı adres, aynı e-posta, ayrılmış ad
  assert.equal((await req('POST', '/admin/shops', { token, body: { name: 'Xy', slug, ownerName: 'X Y', ownerEmail: `x-${run}@ornek.test` } })).body.error, 'SLUG_TAKEN');
  assert.equal((await req('POST', '/admin/shops', { token, body: { name: 'Xy', slug: `baska-${run}`, ownerName: 'X Y', ownerEmail: `sahip-${run}@ornek.test` } })).body.error, 'EMAIL_TAKEN');
  assert.equal((await req('POST', '/admin/shops', { token, body: { name: 'Xy', slug: 'admin', ownerName: 'X Y', ownerEmail: `y-${run}@ornek.test` } })).body.error, 'INVALID_SLUG');
  const suggest = await req('GET', `/admin/slug-check?slug=${slug}`, { token });
  assert.equal(suggest.body.suggestion, `${slug}-2`);

  // Geçici şifre yenileme: eski şifre artık geçmez
  const reset = await req('POST', `/admin/shops/${shopId}/reset-owner-password`, { token });
  assert.notEqual(reset.body.password, r.body.password);
  assert.equal((await req('POST', '/auth/login', { body: { email: `sahip-${run}@ornek.test`, password: r.body.password } })).status, 401);
  assert.equal((await req('POST', '/auth/login', { body: { email: `sahip-${run}@ornek.test`, password: reset.body.password } })).status, 200);
});

test('Ödeme ve abonelik: denemede ödeyen gün kaybetmez, askıya alınınca randevu kapanır, iade dönemi geri alır', async () => {
  const sub0 = await system.subscription.findUniqueOrThrow({ where: { shopId } });
  const pay = (body: object) => req('POST', `/admin/shops/${shopId}/payments`, { token, body: { months: 1, amountMinor: 50_000, method: 'HAVALE', ...body } });

  const p1 = await pay({ note: 'Aralık havalesi' });
  assert.equal(p1.status, 201, JSON.stringify(p1.body));
  assert.equal(p1.body.payment.periodStart, sub0.trialEndsAt!.toISOString(), 'dönem deneme bitiminden başlar');
  assert.equal(p1.body.detail.subscription.status, 'ACTIVE');
  const end1 = new Date(p1.body.payment.periodEnd);
  assert.equal(new Date(p1.body.detail.subscription.graceEndsAt).getTime() - end1.getTime(), 7 * DAY);

  const p2 = await pay({ months: 3, amountMinor: 150_000, method: 'NAKIT' });
  assert.equal(p2.body.payment.periodStart, end1.toISOString(), 'ikinci ödeme birincinin bittiği yerden');
  assert.equal(p2.body.detail.payments.length, 2);
  assert.equal((await req('POST', `/admin/shops/${shopId}/subscription`, { token, body: { action: 'EXTEND_TRIAL', days: 7 } })).body.error, 'HAS_PAID_PERIOD');
  assert.equal((await pay({ paidAt: new Date(clock + 3 * DAY).toISOString() })).status, 400, 'ileri tarihli ödeme');

  // Askıya al → müşteri sayfasında randevu kapanır; geri aç → açılır
  const s = await req('POST', `/admin/shops/${shopId}/subscription`, { token, body: { action: 'SUSPEND', reason: 'Sözleşme ihlali (test)' } });
  assert.equal(s.body.subscription.status, 'PASSIVE');
  assert.equal(s.body.subscription.end.kind, 'SUSPENDED');
  assert.equal((await req('GET', `/public/shops/${slug}`)).body.bookingOpen, false);
  assert.equal((await req('POST', `/admin/shops/${shopId}/subscription`, { token, body: { action: 'SUSPEND', reason: 'tekrar' } })).body.error, 'ALREADY_SUSPENDED');
  const resumed = await req('POST', `/admin/shops/${shopId}/subscription`, { token, body: { action: 'RESUME' } });
  assert.equal(resumed.body.subscription.status, 'ACTIVE');
  assert.equal((await req('GET', `/public/shops/${slug}`)).body.bookingOpen, true);

  // İade: yalnızca son ödemenin dönemi geri alınabilir
  const first = p1.body.payment.id;
  const last = p2.body.payment.id;
  assert.equal((await req('POST', `/admin/payments/${first}/refund`, { token, body: { reason: 'Yanlış kayıt', rollback: true } })).body.error, 'NOT_LATEST_PAYMENT');
  const r2 = await req('POST', `/admin/payments/${last}/refund`, { token, body: { reason: 'Müşteri vazgeçti', rollback: true } });
  assert.equal(r2.body.payment.status, 'REFUNDED');
  assert.equal(r2.body.detail.subscription.currentPeriodEnd, end1.toISOString());
  assert.equal((await req('POST', `/admin/payments/${last}/refund`, { token, body: { reason: 'tekrar', rollback: false } })).body.error, 'NOT_REFUNDABLE');
  // Tek ödenmiş dönem de iade edilirse dükkân denemeye döner (deneme süresi hâlâ sürüyor)
  const r1 = await req('POST', `/admin/payments/${first}/refund`, { token, body: { reason: 'Yanlış kayıt', rollback: true } });
  assert.equal(r1.body.detail.subscription.status, 'TRIAL');
  assert.equal(r1.body.detail.subscription.currentPeriodEnd, null);

  // Yeniden öde, sonra saati dönem sonunun 2 gün sonrasına al: "Ödeme gecikti", randevu hâlâ açık
  const p3 = await pay({});
  clock = new Date(p3.body.payment.periodEnd).getTime() + 2 * DAY;
  let detail = (await req('GET', `/admin/shops/${shopId}`, { token })).body;
  assert.equal(detail.subscription.status, 'PAST_DUE');
  assert.equal(detail.subscription.end.kind, 'GRACE_END');
  assert.equal((await req('GET', `/public/shops/${slug}`)).body.bookingOpen, true);
  // Ek süre biterse pasif; ek süre uzatılırsa yeniden "Ödeme gecikti"
  clock += 6 * DAY;
  assert.equal((await req('GET', `/admin/shops/${shopId}`, { token })).body.subscription.status, 'PASSIVE');
  assert.equal((await req('GET', `/public/shops/${slug}`)).body.bookingOpen, false);
  detail = (await req('POST', `/admin/shops/${shopId}/subscription`, { token, body: { action: 'EXTEND_GRACE', days: 5 } })).body;
  assert.equal(detail.subscription.status, 'PAST_DUE');
  // Gecikmiş dönemin ödemesi dönem sonundan devam eder
  const p4 = await pay({});
  assert.equal(p4.body.payment.periodStart, p3.body.payment.periodEnd);
  assert.equal(p4.body.detail.subscription.status, 'ACTIVE');

  // Plan değiştir, yayından kaldır
  assert.equal((await req('POST', `/admin/shops/${shopId}/subscription`, { token, body: { action: 'CHANGE_PLAN', planId: null } })).body.subscription.plan, null);
  assert.equal((await req('PATCH', `/admin/shops/${shopId}`, { token, body: { isPublished: false } })).body.isPublished, false);
  assert.equal((await req('GET', `/public/shops/${slug}`)).status, 404);
  await req('PATCH', `/admin/shops/${shopId}`, { token, body: { isPublished: true } });

  // Her işlem geçmişte, yapanın adıyla
  const actions = (await req('GET', `/admin/shops/${shopId}`, { token })).body.audit.map((a: { action: string }) => a.action);
  for (const a of ['admin.shop.create', 'admin.payment.record', 'admin.subscription.suspend', 'admin.subscription.resume', 'admin.payment.refund', 'admin.subscription.extend_grace', 'admin.shop.unpublish', 'admin.owner.reset_password']) {
    assert.ok(actions.includes(a), a);
  }
  const audit = (await req('GET', `/admin/audit?shopId=${shopId}&limit=5`, { token })).body.entries;
  assert.equal(audit[0].actor.name, 'Yönetici ana');
});

test('Liste, özet kartlar, aylık gelir, planlar ve sistem durumu', async () => {
  clock = Date.now() + 60_000;
  const before = (await req('GET', '/admin/overview', { token })).body;
  const list = (await req('GET', `/admin/shops?q=${encodeURIComponent('yeni berber')}`, { token })).body.shops;
  const row = list.find((s: { id: string }) => s.id === shopId);
  assert.ok(row, 'adıyla aranır');
  assert.equal(row.status, 'ACTIVE');
  assert.equal(row.owner.email, `sahip-${run}@ornek.test`);
  assert.equal(row.staffCount, 1);
  assert.equal(row.lastPayment.status, 'PAID');
  assert.ok((await req('GET', `/admin/shops?q=${slug}`, { token })).body.shops.some((s: { id: string }) => s.id === shopId), 'adresiyle aranır');
  assert.ok((await req('GET', '/admin/shops?q=5551112233', { token })).body.shops.some((s: { id: string }) => s.id === shopId), 'telefonuyla aranır');
  assert.ok((await req('GET', '/admin/shops?status=ACTIVE', { token })).body.shops.every((s: { status: string }) => s.status === 'ACTIVE'));

  // Askıya alınca özet kartlar değişir
  await req('POST', `/admin/shops/${shopId}/subscription`, { token, body: { action: 'SUSPEND', reason: 'Özet kart testi' } });
  const after = (await req('GET', '/admin/overview', { token })).body;
  assert.equal(after.counts.ACTIVE, before.counts.ACTIVE - 1);
  assert.equal(after.counts.PASSIVE, before.counts.PASSIVE + 1);
  assert.ok(after.mrrMinor <= before.mrrMinor);
  await req('POST', `/admin/shops/${shopId}/subscription`, { token, body: { action: 'RESUME' } });

  const rev = (await req('GET', '/admin/revenue?months=12', { token })).body.months;
  assert.equal(rev.length, 12);
  assert.match(rev[11].month, /^\d{4}-\d{2}$/);
  assert.ok(rev.every((m: { amountMinor: number }) => m.amountMinor >= 0));
  const pays = (await req('GET', `/admin/payments?q=${slug}`, { token })).body;
  assert.equal(pays.payments.length, 4);
  assert.equal(pays.totals.REFUNDED.count, 2);
  assert.equal(pays.payments[0].shop.slug, slug);

  // Planlar
  const code = `x-${run}`.slice(0, 30);
  const created = await req('POST', '/admin/plans', { token, body: { code, name: 'Deneme X', priceMinor: 12_345, intervalMonths: 1, maxStaff: 2, smsQuotaMonthly: 100 } });
  assert.equal(created.status, 201);
  assert.equal((await req('POST', '/admin/plans', { token, body: { code, name: 'Aynı kod', priceMinor: 1, intervalMonths: 1, maxStaff: 1, smsQuotaMonthly: 0 } })).status, 409);
  const upd = await req('PATCH', `/admin/plans/${created.body.id}`, { token, body: { code, name: 'Deneme X+', priceMinor: 22_000, intervalMonths: 3, maxStaff: 2, smsQuotaMonthly: 100, isActive: false } });
  assert.equal(upd.body.priceMinor, 22_000);
  assert.ok((await req('GET', '/admin/plans', { token })).body.plans.some((p: { id: string; isActive: boolean }) => p.id === created.body.id && !p.isActive));
  // Pasif plan yeni dükkâna verilemez
  assert.equal((await req('POST', `/admin/shops/${shopId}/subscription`, { token, body: { action: 'CHANGE_PLAN', planId: created.body.id } })).body.error, 'PLAN_NOT_FOUND');

  const sys = (await req('GET', '/admin/system', { token })).body;
  assert.equal(sys.appointments.daily.length, 30);
  assert.ok(sys.totals.shops >= 1);
  assert.equal(typeof sys.notifications.workerHealthy, 'boolean');
  assert.ok(sys.audit.length > 0);
});

test('SMS kullanımı: bu ay kotaya sayılan SMS (uzun mesaj parçalarıyla, doğrulama kodları dahil), kalan / aşım, son 6 ay; listede işaret ve süzgeç', async () => {
  const { monthStart } = await import('../src/admin/queries');
  const now = new Date(clock);
  const m0 = monthStart(now);
  const prev = monthStart(now, -1);
  const old = monthStart(now, -7);
  const at = (d: Date, h = 1) => new Date(+d + h * 3600_000);
  const plan = await system.plan.create({ data: { code: `sms-${run}`, name: 'SMS deneme', priceMinor: 10_000, smsQuotaMonthly: 5 } });
  const shop = await system.shop.create({
    data: { slug: `sms-${run}`, shortCode: `SMS${run}`.toUpperCase(), name: `SMS Berber ${run}`, subscription: { create: { status: 'ACTIVE', planId: plan.id, currentPeriodStart: prev, currentPeriodEnd: new Date(+now + 20 * DAY) } } },
  });
  const staff = await system.staff.create({ data: { shopId: shop.id, name: 'Ali' } });
  const service = await system.service.create({ data: { shopId: shop.id, name: 'Saç', durationMin: 30, priceMinor: 30_000 } });
  const customer = await system.customer.create({ data: { shopId: shop.id, name: 'Can', phone: '+905551110000' } });
  const appt = await system.appointment.create({
    data: { shopId: shop.id, staffId: staff.id, serviceId: service.id, customerId: customer.id, startsAt: at(m0, 30), endsAt: at(m0, 30.5), serviceName: 'Saç', durationMin: 30, priceMinor: 30_000 },
  });
  let n = 0;
  const job = (kind: 'CONFIRMATION' | 'REMINDER_24H' | 'REMINDER_1H' | 'CANCELED_BY_SHOP', channel: 'SMS' | 'WHATSAPP' | 'WEB_PUSH', when: Date, extra: object = {}) =>
    system.notificationJob.create({
      data: { shopId: shop.id, appointmentId: appt.id, customerId: customer.id, kind, channel, runAt: when, status: 'SENT', sentAt: when, dedupeKey: `sms-${run}-${n++}`, ...extra },
    });
  // Bu ay: 4 SMS mesajı = 1 + 2 + 1 (eski kayıt, parça bilinmiyor) + 1 = 5 SMS; 2 doğrulama kodu → 7 (kota 5, 2 aşım)
  await job('REMINDER_24H', 'SMS', at(m0), { smsParts: 1 });
  await job('REMINDER_1H', 'SMS', at(m0, 2), { smsParts: 2 });
  await job('CONFIRMATION', 'SMS', at(m0, 3));
  await job('CANCELED_BY_SHOP', 'SMS', at(m0, 4), { smsParts: 1 });
  await job('REMINDER_24H', 'WHATSAPP', at(m0, 5));
  await job('REMINDER_1H', 'WEB_PUSH', at(m0, 6));
  await job('REMINDER_1H', 'SMS', at(m0, 6), { status: 'SKIPPED', sentAt: null, lastError: 'PUSH_SENT' });
  await job('REMINDER_1H', 'SMS', at(m0, 7), { status: 'FAILED', sentAt: null, smsParts: null });
  // Geçen ay 3 + 1 kod = 4; 7 ay önce sayılmaz
  await job('REMINDER_24H', 'SMS', at(prev, 5), { smsParts: 3 });
  await job('REMINDER_24H', 'SMS', at(old, 5), { smsParts: 1 });
  for (const d of [at(m0), at(m0, 2), at(prev, 3)]) {
    await system.otpCode.create({ data: { shopId: shop.id, phone: '+905551110000', codeHash: 'x', expiresAt: d, createdAt: d } });
  }

  const sms = (await req('GET', `/admin/shops/${shop.id}`, { token })).body.usage.sms;
  assert.equal(sms.quota, 5);
  assert.equal(sms.used, 7);
  assert.equal(sms.remaining, 0);
  assert.equal(sms.over, 2);
  assert.deepEqual(sms.breakdown, { reminders: 2, confirmations: 1, cancellations: 1, notificationParts: 5, otp: 2, whatsapp: 1, push: 1, savedByPush: 1, blockedByQuota: 0 });
  assert.equal(sms.history.length, 6);
  assert.deepEqual(sms.history.slice(-2).map((h: { used: number }) => h.used), [4, 7]);
  assert.ok(sms.history.slice(0, 4).every((h: { used: number }) => h.used === 0), '7 ay önceki pencerede değil');
  const elapsed = (+now - +m0) / (+monthStart(now, 1) - +m0);
  assert.equal(sms.projected, elapsed >= 0.1 ? Math.round(7 / elapsed) : null, 'bu hızla ay sonu tahmini');

  assert.equal(sms.level, 'over');

  // Dükkânlar listesi: aynı sayı (tek toplu sorgu), durum işareti ve SMS süzgeci
  const list = async (qs = '') => (await req('GET', `/admin/shops${qs}`, { token })).body;
  const row = (l: { shops: { id: string; sms: unknown }[] }) => l.shops.find((r) => r.id === shop.id)?.sms;
  assert.deepEqual(row(await list()), { used: 7, quota: 5, level: 'over', custom: false }, 'liste dükkân sayfasıyla aynı');
  assert.ok(row(await list('?sms=over')));
  assert.ok(row(await list('?sms=attention')));
  assert.equal(row(await list('?sms=warn')), undefined);
  // Ad her çalıştırmada farklı: test veritabanında önceki çalıştırmaların "SMS Berber" dükkânları sayıyı bozmasın
  const counted = await list(`?q=${encodeURIComponent(`SMS Berber ${run}`)}`);
  assert.deepEqual(counted.smsCounts, { warn: 0, over: 1 }, 'süzgeç düğmelerindeki sayılar aramaya göre');
  assert.equal((await req('GET', '/admin/shops?sms=hepsi', { token })).status, 400);
  // En sıkışık dükkân en üstte
  // (hakkı 0 olan dükkân sonsuz sıkışık sayılır; test veritabanında önceki çalıştırmalardan kalanlar da olabilir)
  const over = (await list('?sms=attention')).shops as { sms: { used: number; quota: number } }[];
  const ratio = (r: { sms: { used: number; quota: number } }) => (r.sms.quota ? r.sms.used / r.sms.quota : Infinity);
  for (let i = 1; i < over.length; i++) assert.ok(ratio(over[i - 1]) >= ratio(over[i]), `${i}. sıra`);

  // Kota 8 olunca 7 SMS = %87,5: dolmak üzere (liste ve dükkân sayfası aynı)
  await system.plan.update({ where: { id: plan.id }, data: { smsQuotaMonthly: 8 } });
  assert.deepEqual(row(await list('?sms=warn')), { used: 7, quota: 8, level: 'warn', custom: false });
  assert.equal((await req('GET', `/admin/shops/${shop.id}`, { token })).body.usage.sms.level, 'warn');
  assert.equal(row(await list('?sms=over')), undefined);

  // Süper Admin dükkâna özel aylık hak verir: planın kotası (8) yerine 20; hemen geçerli, kayda geçer
  const put = (quota: unknown) => req('PUT', `/admin/shops/${shop.id}/sms-quota`, { token, body: { quota } });
  assert.equal((await put(-1)).status, 400);
  assert.equal((await put(2.5)).status, 400);
  assert.equal((await req('PUT', `/admin/shops/00000000-0000-4000-8000-000000000000/sms-quota`, { token, body: { quota: 5 } })).status, 404);
  const custom = await put(20);
  assert.equal(custom.status, 200);
  assert.deepEqual([custom.body.usage.sms.quota, custom.body.usage.sms.source, custom.body.usage.sms.planQuota, custom.body.usage.sms.level], [20, 'shop', 8, 'ok']);
  assert.deepEqual(row(await list()), { used: 7, quota: 20, level: 'ok', custom: true });
  const log = await system.auditLog.findFirstOrThrow({ where: { shopId: shop.id, action: 'admin.shop.sms_quota' }, orderBy: { createdAt: 'desc' } });
  assert.deepEqual(log.data, { from: null, to: 20 });
  // Hak kullanılana eşitse bitti: SMS durur
  assert.equal((await put(7)).body.usage.sms.level, 'over');
  assert.equal((await put(0)).body.usage.sms.level, 'over', '0 hak: hiç SMS gitmez');
  // Planın kotasına dönüş
  const back = await put(null);
  assert.deepEqual([back.body.usage.sms.quota, back.body.usage.sms.source], [8, 'plan']);

  // Planı yoksa kota karşılaştırması yok; kullanım yine sayılır
  await system.subscription.update({ where: { shopId: shop.id }, data: { planId: null } });
  assert.deepEqual(row(await list()), { used: 7, quota: null, level: null, custom: false });
  assert.equal(row(await list('?sms=attention')), undefined, 'planı olmayan dükkân süzgece girmez');
  const noPlan = (await req('GET', `/admin/shops/${shop.id}`, { token })).body.usage.sms;
  assert.deepEqual([noPlan.quota, noPlan.remaining, noPlan.over, noPlan.used, noPlan.level, noPlan.source], [null, null, 0, 7, null, null]);
  // Planı olmayan dükkâna da hak verilebilir
  assert.equal((await req('PUT', `/admin/shops/${shop.id}/sms-quota`, { token, body: { quota: 10 } })).status, 200);
  assert.deepEqual(row(await list()), { used: 7, quota: 10, level: 'ok', custom: true });
});

test('Platform ayarı: müşteri doğrulama kodu Süper Admin\'den açılır / kapanır, kayda geçer', async () => {
  // Bu dosyanın başında kod açıldı (müşteri oturumları kodla açılıyor)
  assert.deepEqual((await req('GET', '/admin/settings', { token })).body, { phoneVerification: true });
  assert.equal((await req('GET', '/admin/settings')).status, 401);
  assert.equal((await req('PUT', '/admin/settings', { token, body: { phoneVerification: 'evet' } })).status, 400);
  const off = await req('PUT', '/admin/settings', { token, body: { phoneVerification: false } });
  assert.deepEqual([off.status, off.body], [200, { phoneVerification: false }]);
  const log = await system.auditLog.findFirstOrThrow({ where: { action: 'admin.platform.phone_verification', actorId: admin.user.id }, orderBy: { createdAt: 'desc' } });
  assert.deepEqual(log.data, { from: true, to: false });
  // Aynı değer yeniden kaydedilince geçmişe yeni satır düşmez
  const before = await system.auditLog.count({ where: { action: 'admin.platform.phone_verification' } });
  await req('PUT', '/admin/settings', { token, body: { phoneVerification: false } });
  assert.equal(await system.auditLog.count({ where: { action: 'admin.platform.phone_verification' } }), before);
  assert.deepEqual((await req('PUT', '/admin/settings', { token, body: { phoneVerification: true } })).body, { phoneVerification: true });
});

test('Sıra ekranı görünümü: çözünürlüğe göre profiller, doğrulama, işlem geçmişi; TV\'lerin bildirdiği boyutlar', async () => {
  await system.platformSetting.upsert({ where: { id: 1 }, update: { boardLayout: null as never }, create: { id: 1, phoneVerification: true } });
  const g = await req('GET', '/admin/board-layout', { token });
  assert.equal(g.status, 200);
  assert.deepEqual(g.body.profiles, g.body.defaults, 'ayarlanmamışsa varsayılanlar');
  assert.ok(g.body.profiles.every((p: { chairs: string }) => p.chairs === 'list'), 'varsayılan: koltuklar alt alta');
  assert.equal(g.body.profiles.at(-1).maxWidth, null);
  assert.equal((await req('GET', '/admin/board-layout')).status, 401);

  const p = (o: object) => ({ id: 'a', name: 'A', maxWidth: 1400, chairs: 'grid2', scale: 100, queueWidth: 40, queueRows: 6, showQr: true, ...o });
  for (const bad of [
    [p({ maxWidth: 1400 })], // son profil "ve üstü" olmalı
    [p({ maxWidth: 1600 }), p({ id: 'b', maxWidth: 1400 }), p({ id: 'c', maxWidth: null })], // sırasız
    [p({}), p({ id: 'a', maxWidth: null })], // aynı kimlik
    [p({ scale: 200, maxWidth: null })],
    [p({ chairs: 'grid9', maxWidth: null })],
    [],
  ]) {
    assert.equal((await req('PUT', '/admin/board-layout', { token, body: { profiles: bad } })).status, 400, JSON.stringify(bad));
  }
  const mine = [p({ id: 'kucuk', name: 'Küçük TV' }), p({ id: 'buyuk', name: 'Büyük TV', maxWidth: null, chairs: 'list', scale: 120, queueRows: 8, showQr: false })];
  const ok = await req('PUT', '/admin/board-layout', { token, body: { profiles: mine } });
  assert.equal(ok.status, 200);
  assert.deepEqual((await req('GET', '/admin/board-layout', { token })).body.profiles, mine);
  assert.ok(await system.auditLog.findFirst({ where: { action: 'admin.platform.board_layout', actorId: admin.user.id } }));

  // Dükkânlardaki TV'lerin bildirdiği boyut listede
  const shop = await system.shop.create({ data: { slug: `tv-boyut-${Date.now()}`, shortCode: `TVB${Date.now()}`.slice(0, 20), name: 'TV Boyut Berber' } });
  await system.device.create({ data: { shopId: shop.id, name: 'Salon TV', scope: 'BOARD_TV', tokenHash: `x${Date.now()}`, screen: '1920x1080', lastSeenAt: new Date() } });
  const screens = (await req('GET', '/admin/board-layout', { token })).body.screens as { shopName: string; screen: string }[];
  assert.ok(screens.some((x) => x.shopName === 'TV Boyut Berber' && x.screen === '1920x1080'));
  await system.platformSetting.update({ where: { id: 1 }, data: { boardLayout: null as never } });
});
