// API uç noktaları: gerçek PostgreSQL üzerinde, ağ açmadan (Fastify inject).
// Çalıştırma: APP_DATABASE_URL ve SYSTEM_DATABASE_URL test veritabanını göstermeli → npm run test:api
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '../generated/prisma/client';
import { pgAdapter } from '../src/pg'; // .env okumaz: testler yalnızca verilen test veritabanına bağlanır
import { addDays, localDateOf, localToUtc } from '../src/availability';
import { buildApp } from '../src/api/app';
import { Tokens, hashPassword } from '../src/api/auth';
import type { SmsSender } from '../src/api/otp';
import { forShop } from '../src/tenant';

const appUrl = process.env.APP_DATABASE_URL;
const systemUrl = process.env.SYSTEM_DATABASE_URL;
if (!appUrl || !systemUrl) throw new Error('APP_DATABASE_URL ve SYSTEM_DATABASE_URL tanımlanmalı');

const app = new PrismaClient({ adapter: pgAdapter(appUrl) });
const system = new PrismaClient({ adapter: pgAdapter(systemUrl) });
const tokens = new Tokens('test-anahtari-en-az-otuz-iki-karakter-uzunlugunda');
const sent: { to: string; text: string }[] = [];
const sms: SmsSender = { async send(to, text) { sent.push({ to, text }); } };
let api: Awaited<ReturnType<typeof buildApp>>;

const TZ = 'Europe/Istanbul';
const D = addDays(localDateOf(Date.now(), TZ), 7);
const at = (hhmm: string, date = D) => {
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(localToUtc(date, h * 60 + m, TZ)).toISOString();
};
const run = Date.now();
const lastCode = () => /(\d{6})/.exec(sent.at(-1)!.text)![1];

let A = { id: '', slug: '', mehmet: '', emre: '', sac: '', sakal: '' };
let bShopId = '';
let cSlug = '';
let cCustomerToken = '';
let bCustomerToken = '';
let bAppointmentId = '';

async function req(method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, opts: { body?: unknown; token?: string } = {}) {
  const r = await api.inject({ method, url, payload: opts.body as object | undefined, headers: opts.token ? { authorization: `Bearer ${opts.token}` } : {} });
  return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null, headers: r.headers };
}

/** Süper Admin dükkânı açar; içeriği dükkân bağlamında doldurulur. */
async function openShop(name: string, opts: { trial: boolean }) {
  const shop = await system.shop.create({
    data: {
      slug: `${name}-${run}`,
      shortCode: `${name}-${run}`,
      name,
      ...(opts.trial ? { subscription: { create: { status: 'TRIAL' as const, trialEndsAt: new Date(Date.now() + 14 * 864e5) } } } : {}),
    },
  });
  return { shop, db: forShop(app, shop.id) };
}

before(async () => {
  // Bu testler müşteri oturumunu doğrulama koduyla açar: kod açık (Süper Admin → Sistem)
  await system.platformSetting.upsert({ where: { id: 1 }, update: { phoneVerification: true }, create: { id: 1, phoneVerification: true } });
  api = await buildApp({ app, system, tokens, sms });

  const a = await openShop('api-a', { trial: true });
  const ownerHash = await hashPassword('sahip12345');
  const staffHash = await hashPassword('calisan12345');
  await a.db.run(async (tx) => {
    const owner = await tx.user.create({ data: { shopId: a.shop.id, email: `sahip-${run}@ornek.test`, passwordHash: ownerHash, name: 'Mehmet', role: 'OWNER' } });
    const staffUser = await tx.user.create({ data: { shopId: a.shop.id, email: `calisan-${run}@ornek.test`, passwordHash: staffHash, name: 'Emre', role: 'STAFF' } });
    const mehmet = await tx.staff.create({ data: { shopId: a.shop.id, name: 'Mehmet', userId: owner.id, sortOrder: 1 } });
    const emre = await tx.staff.create({ data: { shopId: a.shop.id, name: 'Emre', userId: staffUser.id, sortOrder: 2 } });
    const sac = await tx.service.create({ data: { shopId: a.shop.id, name: 'Saç kesimi', durationMin: 30, priceMinor: 40000 } });
    const sakal = await tx.service.create({ data: { shopId: a.shop.id, name: 'Sakal', durationMin: 20, priceMinor: 20000 } });
    await tx.staffService.create({ data: { shopId: a.shop.id, staffId: emre.id, serviceId: sakal.id } }); // sakalı yalnızca Emre yapar
    for (let weekday = 1; weekday <= 7; weekday++) {
      await tx.workingDay.create({ data: { shopId: a.shop.id, weekday, intervals: { create: [{ startMin: 540, endMin: 1140 }] } } });
    }
    A = { id: a.shop.id, slug: a.shop.slug, mehmet: mehmet.id, emre: emre.id, sac: sac.id, sakal: sakal.id };
  });
  await system.shopSlugAlias.create({ data: { slug: `eski-adres-${run}`, shopId: a.shop.id } });

  const b = await openShop('api-b', { trial: true });
  bShopId = b.shop.id;
  await b.db.run(async (tx) => {
    const staff = await tx.staff.create({ data: { shopId: b.shop.id, name: 'Ali' } });
    const service = await tx.service.create({ data: { shopId: b.shop.id, name: 'Saç kesimi', durationMin: 30, priceMinor: 40000 } });
    const customer = await tx.customer.create({ data: { shopId: b.shop.id, name: 'Can', phone: '+905550000077' } });
    const appt = await tx.appointment.create({
      data: { shopId: b.shop.id, staffId: staff.id, serviceId: service.id, customerId: customer.id, startsAt: at('10:00'), endsAt: at('10:30'), serviceName: 'Saç kesimi', durationMin: 30, priceMinor: 40000 },
    });
    bAppointmentId = appt.id;
    bCustomerToken = await tokens.sign({ typ: 'customer', sub: customer.id, shopId: b.shop.id }, '1h');
  });

  const c = await openShop('api-c', { trial: false }); // aboneliği yok: pasif
  cSlug = c.shop.slug;
  await c.db.run(async (tx) => {
    const customer = await tx.customer.create({ data: { shopId: c.shop.id, name: 'Deniz', phone: '+905550000088' } });
    cCustomerToken = await tokens.sign({ typ: 'customer', sub: customer.id, shopId: c.shop.id }, '1h');
  });
});

after(async () => {
  await api.close();
  await Promise.all([app.$disconnect(), system.$disconnect()]);
});

// ───────────────────────── müşteri: dükkân ve saatler ─────────────────────────

test('dükkân sayfası: hizmetler, çalışanlar ve kimin hangi hizmeti verdiği', async () => {
  const r = await req('GET', `/public/shops/${A.slug.toUpperCase()}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.bookingOpen, true);
  assert.equal(r.body.services.length, 2);
  const byName = Object.fromEntries(r.body.staff.map((s: { name: string; serviceIds: string[] }) => [s.name, s.serviceIds]));
  assert.deepEqual(byName.Mehmet, [A.sac]);
  assert.deepEqual(new Set(byName.Emre), new Set([A.sac, A.sakal]));
});

test('dükkân sayfası: eski adres yönlendirilir, olmayan dükkân 404', async () => {
  const old = await req('GET', `/public/shops/eski-adres-${run}`);
  assert.equal(old.status, 301);
  assert.equal(old.headers.location, `/public/shops/${A.slug}`);
  assert.equal((await req('GET', '/public/shops/olmayan-dukkan')).status, 404);
});

test('saatler: berber seçilince ve "fark etmez" ile; hizmeti vermeyen berber için boş', async () => {
  const one = await req('GET', `/public/shops/${A.slug}/slots?date=${D}&serviceId=${A.sac}&staffId=${A.mehmet}`);
  assert.equal(one.status, 200);
  assert.equal(one.body.slots.length, 39);
  const any = await req('GET', `/public/shops/${A.slug}/slots?date=${D}&serviceId=${A.sac}`);
  assert.equal(any.body.slots.length, 39);
  const wrong = await req('GET', `/public/shops/${A.slug}/slots?date=${D}&serviceId=${A.sakal}&staffId=${A.mehmet}`);
  assert.deepEqual(wrong.body.slots, []);
  assert.equal((await req('GET', `/public/shops/${A.slug}/slots?date=17-12-2026&serviceId=${A.sac}`)).status, 400);
});

test('pasif dükkân: saat gösterilmez, randevu alınamaz', async () => {
  const r = await req('GET', `/public/shops/${cSlug}`);
  assert.equal(r.body.bookingOpen, false);
  const book = await req('POST', `/public/shops/${cSlug}/appointments`, { token: cCustomerToken, body: { serviceId: A.sac, startsAt: at('10:00') } });
  assert.equal(book.status, 403);
  assert.equal(book.body.error, 'BOOKING_CLOSED');
});

test('dükkân yanıtı: para birimi ve dükkânın yerel bugünü', async () => {
  const r = await req('GET', `/public/shops/${A.slug}`);
  assert.equal(r.body.currency, 'TRY');
  assert.equal(r.body.today, localDateOf(Date.now(), TZ));
});

test('gün şeridi: açık gün, kapatılmış gün ve geçersiz istek', async () => {
  const next = addDays(D, 1);
  await forShop(app, A.id).run((tx) =>
    tx.timeBlock.create({ data: { shopId: A.id, startsAt: at('00:00', next), endsAt: at('00:00', addDays(next, 1)), allDay: true, kind: 'HOLIDAY' } }),
  );
  const r = await req('GET', `/public/shops/${A.slug}/days?from=${D}&count=2&serviceId=${A.sac}`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.days, [
    { date: D, status: 'OPEN', slots: 39 },
    { date: next, status: 'CLOSED', slots: 0 },
  ]);
  const emre = await req('GET', `/public/shops/${A.slug}/days?from=${D}&count=1&serviceId=${A.sakal}&staffId=${A.emre}`);
  assert.equal(emre.body.days[0].status, 'OPEN');
  const notHis = await req('GET', `/public/shops/${A.slug}/days?from=${D}&count=1&serviceId=${A.sakal}&staffId=${A.mehmet}`);
  assert.equal(notHis.body.days[0].status, 'CLOSED');
  assert.equal((await req('GET', `/public/shops/${A.slug}/days?from=${D}&count=40&serviceId=${A.sac}`)).status, 400);
  const passive = await req('GET', `/public/shops/${cSlug}/days?from=${D}&count=2&serviceId=${A.sac}`);
  assert.equal(passive.body.bookingOpen, false);
  assert.deepEqual(passive.body.days.map((x: { status: string }) => x.status), ['CLOSED', 'CLOSED']);
});

test('ana ekran manifesti ve QR kısa kodu', async () => {
  const m = await api.inject({ method: 'GET', url: `/public/shops/${A.slug}/manifest.webmanifest` });
  assert.equal(m.statusCode, 200);
  assert.match(String(m.headers['content-type']), /application\/manifest\+json/);
  const body = JSON.parse(m.body);
  assert.equal(body.start_url, `/${A.slug}?kaynak=ana-ekran`);
  assert.equal(body.display, 'standalone');
  assert.equal(body.icons.length, 3);

  const q = await req('GET', `/public/q/api-a-${run}`);
  assert.deepEqual(q.body, { slug: A.slug });
  assert.equal((await req('GET', '/public/q/YOK-BOYLE-KOD')).status, 404);
});

// ───────────────────────── müşteri: telefon doğrulama ─────────────────────────

let customerToken = '';

test('doğrulama kodu: numara düzeltilir, kod SMS ile gider; isim, yanlış kod ve doğru kod', async () => {
  assert.equal((await req('POST', `/public/shops/${A.slug}/otp`, { body: { phone: '0212 000 00 00' } })).status, 400);
  const r = await req('POST', `/public/shops/${A.slug}/otp`, { body: { phone: '0555 111 22 33' } });
  assert.equal(r.status, 202);
  assert.equal(sent.at(-1)!.to, '+905551112233');
  const code = lastCode();

  const noName = await req('POST', `/public/shops/${A.slug}/otp/verify`, { body: { phone: '05551112233', code } });
  assert.equal(noName.body.error, 'NAME_REQUIRED');
  const wrong = await req('POST', `/public/shops/${A.slug}/otp/verify`, { body: { phone: '05551112233', code: code === '000000' ? '111111' : '000000', name: 'Ahmet Yılmaz' } });
  assert.equal(wrong.body.error, 'INVALID_CODE');
  const ok = await req('POST', `/public/shops/${A.slug}/otp/verify`, { body: { phone: '+90 555 111 22 33', code, name: 'Ahmet Yılmaz' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.customer.phone, '+905551112233');
  customerToken = ok.body.token;
  // Kod bir kez kullanılır
  const again = await req('POST', `/public/shops/${A.slug}/otp/verify`, { body: { phone: '05551112233', code } });
  assert.equal(again.body.error, 'INVALID_CODE');
});

test('doğrulama kodu: aynı numaraya 10 dakikada en fazla 3 kod', async () => {
  for (let i = 0; i < 3; i++) assert.equal((await req('POST', `/public/shops/${A.slug}/otp`, { body: { phone: '05559998877' } })).status, 202);
  const fourth = await req('POST', `/public/shops/${A.slug}/otp`, { body: { phone: '05559998877' } });
  assert.equal(fourth.status, 429);
  assert.equal(fourth.body.error, 'TOO_MANY_CODES');
});

// ───────────────────────── müşteri: randevu ─────────────────────────

let manageToken = '';

test('randevu: belirteç gerekir, başka dükkânın belirteci geçmez', async () => {
  const body = { serviceId: A.sac, staffId: A.mehmet, startsAt: at('10:00') };
  assert.equal((await req('POST', `/public/shops/${A.slug}/appointments`, { body })).status, 401);
  const other = await req('POST', `/public/shops/${A.slug}/appointments`, { body, token: bCustomerToken });
  assert.equal(other.status, 403);
  assert.equal(other.body.error, 'WRONG_SHOP');
});

test('randevu: alınır; aynı saat ikinci kez alınamaz; "fark etmez" boş berbere düşer', async () => {
  const first = await req('POST', `/public/shops/${A.slug}/appointments`, { token: customerToken, body: { serviceId: A.sac, staffId: A.mehmet, startsAt: at('10:00') } });
  assert.equal(first.status, 201);
  assert.equal(first.body.staffId, A.mehmet);
  manageToken = first.body.manageToken;

  const dup = await req('POST', `/public/shops/${A.slug}/appointments`, { token: customerToken, body: { serviceId: A.sac, staffId: A.mehmet, startsAt: at('10:00') } });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.error, 'SLOT_UNAVAILABLE');

  const any = await req('POST', `/public/shops/${A.slug}/appointments`, { token: customerToken, body: { serviceId: A.sac, startsAt: at('10:00') } });
  assert.equal(any.status, 201);
  assert.equal(any.body.staffId, A.emre);

  const full = await req('POST', `/public/shops/${A.slug}/appointments`, { token: customerToken, body: { serviceId: A.sac, startsAt: at('10:00') } });
  assert.equal(full.status, 409);

  const slots = await req('GET', `/public/shops/${A.slug}/slots?date=${D}&serviceId=${A.sac}`);
  assert.ok(!slots.body.slots.includes(at('10:00')));
});

test('SMS bağlantısı: randevu görülür, iptal edilir, saat yeniden açılır', async () => {
  const view = await req('GET', `/public/appointments/${manageToken}`);
  assert.equal(view.status, 200);
  assert.equal(view.body.cancellable, true);
  assert.equal(view.body.staffName, 'Mehmet');

  const cancel = await req('POST', `/public/appointments/${manageToken}/cancel`);
  assert.equal(cancel.status, 200);
  assert.equal(cancel.body.status, 'CANCELED');
  assert.equal((await req('POST', `/public/appointments/${manageToken}/cancel`)).body.error, 'NOT_CANCELLABLE');

  const slots = await req('GET', `/public/shops/${A.slug}/slots?date=${D}&serviceId=${A.sac}&staffId=${A.mehmet}`);
  assert.ok(slots.body.slots.includes(at('10:00')));
  assert.equal((await req('GET', '/public/appointments/00000000-0000-4000-8000-000000000000')).status, 404);
});

// ───────────────────────── panel ─────────────────────────

let ownerToken = '';
let staffToken = '';

test('giriş: yanlış şifre ve olmayan e-posta aynı yanıtı alır; doğru giriş belirteç verir', async () => {
  const bad = await req('POST', '/auth/login', { body: { email: `sahip-${run}@ornek.test`, password: 'yanlis-sifre' } });
  const none = await req('POST', '/auth/login', { body: { email: `yok-${run}@ornek.test`, password: 'yanlis-sifre' } });
  assert.equal(bad.status, 401);
  assert.deepEqual(bad.body, none.body);

  const ok = await req('POST', '/auth/login', { body: { email: `SAHIP-${run}@ornek.test`, password: 'sahip12345' } });
  assert.equal(ok.status, 200);
  ownerToken = ok.body.token;
  staffToken = (await req('POST', '/auth/login', { body: { email: `calisan-${run}@ornek.test`, password: 'calisan12345' } })).body.token;

  const me = await req('GET', '/panel/me', { token: ownerToken });
  assert.equal(me.body.shop.slug, A.slug);
  assert.equal(me.body.user.role, 'OWNER');
  assert.equal((await req('GET', '/panel/me')).status, 401);
  assert.equal((await req('GET', '/panel/me', { token: customerToken })).status, 401);
});

test('canlı ekran: günün randevuları, durum değişikliği, eski revizyon ve geçersiz geçiş', async () => {
  const list = await req('GET', `/panel/appointments?date=${D}`, { token: staffToken });
  assert.equal(list.status, 200);
  assert.equal(list.body.appointments.length, 1); // iptal edilen listede yok
  const a = list.body.appointments[0];
  assert.equal(a.customer.name, 'Ahmet Yılmaz');
  assert.deepEqual(a.actions, { primary: 'CHECK_IN', secondary: ['START', 'NO_SHOW'] });

  const r1 = await req('PATCH', `/panel/appointments/${a.id}/status`, { token: staffToken, body: { action: 'CHECK_IN', revision: a.revision } });
  assert.equal(r1.status, 200);
  assert.equal(r1.body.status, 'CHECKED_IN');
  const stale = await req('PATCH', `/panel/appointments/${a.id}/status`, { token: staffToken, body: { action: 'START', revision: a.revision } });
  assert.equal(stale.body.error, 'STALE_REVISION');
  const invalid = await req('PATCH', `/panel/appointments/${a.id}/status`, { token: staffToken, body: { action: 'COMPLETE', revision: r1.body.revision } });
  assert.equal(invalid.status, 422);
  const undo = await req('POST', `/panel/appointments/${a.id}/undo`, { token: staffToken, body: { revision: r1.body.revision } });
  assert.equal(undo.body.status, 'BOOKED');
});

test('panel: başka dükkânın randevusuna dokunulamaz', async () => {
  const r = await req('PATCH', `/panel/appointments/${bAppointmentId}/status`, { token: ownerToken, body: { action: 'CHECK_IN', revision: 0 } });
  assert.equal(r.status, 404);
  const still = await system.appointment.findUniqueOrThrow({ where: { id: bAppointmentId } });
  assert.equal(still.status, 'BOOKED');
  assert.equal(still.shopId, bShopId);
});

test('kapatma: çalışan yapamaz; sahip önce randevu listesini alır, sonra "kalsın" ile kapatır', async () => {
  const range = { start: at('09:30'), end: at('11:00') };
  assert.equal((await req('POST', '/panel/time-blocks', { token: staffToken, body: range })).status, 403);

  const ask = await req('POST', '/panel/time-blocks', { token: ownerToken, body: range });
  assert.equal(ask.status, 409);
  assert.equal(ask.body.error, 'HAS_APPOINTMENTS');
  assert.equal(ask.body.conflicts.length, 1);

  const keep = await req('POST', '/panel/time-blocks', { token: ownerToken, body: { ...range, policy: 'KEEP', kind: 'EMERGENCY' } });
  assert.equal(keep.status, 201);
  assert.equal(keep.body.kept, 1);
  const slots = await req('GET', `/public/shops/${A.slug}/slots?date=${D}&serviceId=${A.sac}`);
  assert.ok(!slots.body.slots.includes(at('09:30')) && !slots.body.slots.includes(at('10:30')));

  const reopen = await req('POST', '/panel/time-blocks/reopen', { token: ownerToken, body: range });
  assert.deepEqual(reopen.body, { removed: 1, created: 0 });
});

test('haftalık gün: geçersiz gün reddedilir; çalışan değiştiremez', async () => {
  assert.equal((await req('PUT', '/panel/weekdays/8', { token: ownerToken, body: { isOpen: false } })).status, 400);
  assert.equal((await req('PUT', '/panel/weekdays/7', { token: staffToken, body: { isOpen: false } })).status, 403);
  assert.equal((await req('GET', '/health')).status, 200);
});
