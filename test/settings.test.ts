// Berber paneli: dükkân ayarları (bilgiler, randevu kuralları, bildirim kanalı, müşteri adresi). Gerçek PostgreSQL üzerinde.
// Çalıştırma: npm run test:settings (APP_DATABASE_URL ve SYSTEM_DATABASE_URL test veritabanını göstermeli)
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '../generated/prisma/client';
import { pgAdapter } from '../src/pg'; // .env okumaz: testler yalnızca verilen test veritabanına bağlanır
import { addDays, localDateOf, localToUtc } from '../src/availability';
import { buildApp } from '../src/api/app';
import { Tokens, hashPassword } from '../src/api/auth';
import type { SmsSender } from '../src/api/otp';
import { RealtimeHub } from '../src/realtime';
import type { RealtimeEvent } from '../src/realtime';
import { forShop } from '../src/tenant';

const appUrl = process.env.APP_DATABASE_URL;
const systemUrl = process.env.SYSTEM_DATABASE_URL;
if (!appUrl || !systemUrl) throw new Error('APP_DATABASE_URL ve SYSTEM_DATABASE_URL tanımlanmalı');

const app = new PrismaClient({ adapter: pgAdapter(appUrl) });
const system = new PrismaClient({ adapter: pgAdapter(systemUrl) });
const tokens = new Tokens('test-anahtari-en-az-otuz-iki-karakter-uzunlugunda');
const sms: SmsSender = { async send() {} };
const realtime = new RealtimeHub(appUrl);
let api: Awaited<ReturnType<typeof buildApp>>;

const TZ = 'Europe/Istanbul';
const run = Date.now().toString(36);
const today = localDateOf(Date.now(), TZ);

async function req(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, opts: { body?: unknown; token?: string } = {}) {
  const r = await api.inject({ method, url, payload: opts.body as object | undefined, headers: opts.token ? { authorization: `Bearer ${opts.token}` } : {} });
  return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null, headers: r.headers };
}
const login = async (email: string, password: string) => (await req('POST', '/auth/login', { body: { email, password } })).body.token as string;

async function newShop(tag: string) {
  const shop = await system.shop.create({
    data: { slug: `ayar-${tag}-${run}`, shortCode: `A${tag}${run}`.toUpperCase().slice(0, 20), name: `Ayar ${tag}`, subscription: { create: { status: 'TRIAL', trialEndsAt: new Date(Date.now() + 14 * 864e5) } } },
  });
  const ids = await forShop(app, shop.id).run(async (tx) => {
    const o = await tx.user.create({ data: { shopId: shop.id, email: `sahip-ayar-${tag}-${run}@ornek.test`, passwordHash: await hashPassword('sahip12345'), name: 'Selin', role: 'OWNER' } });
    const w = await tx.user.create({ data: { shopId: shop.id, email: `calisan-ayar-${tag}-${run}@ornek.test`, passwordHash: await hashPassword('calisan12345'), name: 'Can', role: 'STAFF' } });
    const staff = await tx.staff.create({ data: { shopId: shop.id, name: 'Selin', userId: o.id, sortOrder: 1 } });
    await tx.staff.create({ data: { shopId: shop.id, name: 'Can', userId: w.id, sortOrder: 2 } });
    const service = await tx.service.create({ data: { shopId: shop.id, name: 'Fön', durationMin: 30, priceMinor: 30_000 } });
    for (let wd = 1; wd <= 7; wd++) {
      await tx.workingDay.create({ data: { shopId: shop.id, weekday: wd, isOpen: true, intervals: { create: [{ startMin: 0, endMin: 1440 }] } } });
    }
    return { staff: staff.id, service: service.id, ownerEmail: o.email, staffEmail: w.email };
  });
  return { id: shop.id, slug: shop.slug, shortCode: shop.shortCode, ...ids };
}

let A: Awaited<ReturnType<typeof newShop>>;
let B: Awaited<ReturnType<typeof newShop>>;
let owner = '';
let worker = '';

before(async () => {
  // Bu testler müşteri oturumunu doğrulama koduyla açar: kod açık (Süper Admin → Sistem)
  await system.platformSetting.upsert({ where: { id: 1 }, update: { phoneVerification: true }, create: { id: 1, phoneVerification: true } });
  await realtime.start();
  api = await buildApp({ app, system, tokens, sms, realtime });
  [A, B] = await Promise.all([newShop('a'), newShop('b')]);
  owner = await login(A.ownerEmail, 'sahip12345');
  worker = await login(A.staffEmail, 'calisan12345');
});

after(async () => {
  await api.close();
  await realtime.stop();
  await Promise.all([app.$disconnect(), system.$disconnect()]);
});

const patch = (body: object, token = owner) => req('PATCH', '/panel/settings', { token, body });

test('Bilgiler: ad, telefon (cep ya da sabit hat), adres; çalışan görür ama değiştiremez', async () => {
  const g = await req('GET', '/panel/settings', { token: worker });
  assert.equal(g.status, 200);
  assert.equal(g.body.shop.slug, A.slug);
  assert.equal(g.body.shop.shortCode, A.shortCode);
  assert.equal(g.body.shop.bookingLeadMin, 30);
  assert.deepEqual(g.body.shop.notifyChannels, ['SMS']);
  assert.equal(g.body.preview.length, 2);
  assert.match(g.body.preview[0].text, new RegExp(`^Ayar a: Randevun alındı, yarın 14:30\\. Fön \\(Selin\\)`));
  assert.equal((await patch({ name: 'Ele geçir' }, worker)).status, 403);

  const r = await patch({ name: '  Salon Selin  ', phone: '0212 555 66 77', address: 'Moda Cad. No: 12, Kadıköy' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.shop.name, 'Salon Selin');
  assert.equal(r.body.shop.phone, '+902125556677');
  assert.match(r.body.preview[0].text, /^Salon Selin: /, 'mesaj örneği yeni adla');
  const pub = (await req('GET', `/public/shops/${A.slug}`)).body;
  assert.deepEqual([pub.name, pub.phone, pub.address], ['Salon Selin', '+902125556677', 'Moda Cad. No: 12, Kadıköy']);

  assert.equal((await patch({ phone: '0532 111 22 33' })).body.shop.phone, '+905321112233');
  assert.equal((await patch({ phone: '123' })).body.error, 'INVALID_PHONE');
  assert.equal((await patch({ phone: '' })).body.shop.phone, null);
  assert.equal((await patch({ name: 'X' })).status, 400);
});

test('Randevu kuralları: en erken, en geç ve saat aralığı müşterinin gördüğü saatleri değiştirir', async () => {
  const events: RealtimeEvent[] = [];
  const off = realtime.subscribe(A.id, (e) => events.push(e));
  const r = await patch({ bookingLeadMin: 180, bookingHorizonDays: 10, slotStepMin: 20 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const pub = (await req('GET', `/public/shops/${A.slug}`)).body;
  assert.equal(pub.slotStepMin, 20);
  assert.equal(pub.bookingHorizonDays, 10);

  const slots = async (date: string) => (await req('GET', `/public/shops/${A.slug}/slots?date=${date}&serviceId=${A.service}`)).body.slots as string[];
  const tomorrow = await slots(addDays(today, 1));
  assert.ok(tomorrow.length > 0);
  assert.ok(tomorrow.every((s) => new Date(s).getUTCMinutes() % 20 === 0), 'saatler 20 dakikada bir');
  const now = Date.now();
  assert.ok((await slots(today)).every((s) => Date.parse(s) >= now + 180 * 60_000), 'en erken 3 saat sonrası');
  assert.deepEqual(await slots(addDays(today, 11)), [], '10 günden ilerisi kapalı');

  assert.equal((await patch({ bookingLeadMin: 1440, bookingHorizonDays: 1 })).body.error, 'INVALID_RULES', 'en erken en geçten önce olmalı');
  assert.equal((await patch({ slotStepMin: 7 })).status, 400);
  assert.equal((await patch({ bookingHorizonDays: 0 })).status, 400);
  assert.equal((await patch({ bookingLeadMin: -5 })).status, 400);
  await new Promise((res) => setTimeout(res, 300));
  off();
  assert.ok(events.some((e) => e.type === 'availability.changed'), 'müşteri ekranına duyuruldu');
  await patch({ bookingLeadMin: 30, bookingHorizonDays: 30, slotStepMin: 15 });
});

test('Bildirim kanalı: önce WhatsApp, sıradaki mesajlar da yeni kanalla; platformda bağlı olmayan kanal belirtilir', async () => {
  const customer = await forShop(app, A.id).run((tx) => tx.customer.create({ data: { shopId: A.id, name: 'Murat Er', phone: '+905550000888' } }));
  const start = new Date(localToUtc(addDays(today, 3), 600, TZ));
  const appt = await forShop(app, A.id).run((tx) =>
    tx.appointment.create({ data: { shopId: A.id, staffId: A.staff, serviceId: A.service, customerId: customer.id, startsAt: start, endsAt: new Date(+start + 30 * 60_000), serviceName: 'Fön', durationMin: 30, priceMinor: 30_000 } }),
  );
  await system.notificationJob.create({ data: { shopId: A.id, appointmentId: appt.id, customerId: customer.id, kind: 'REMINDER_24H', channel: 'SMS', runAt: new Date(+start - 864e5), dedupeKey: `${appt.id}:REMINDER_24H:SMS` } });

  const r = await patch({ notifyChannels: ['WHATSAPP', 'SMS'] });
  assert.deepEqual(r.body.shop.notifyChannels, ['WHATSAPP', 'SMS']);
  assert.equal((await system.notificationJob.findFirstOrThrow({ where: { appointmentId: appt.id } })).channel, 'WHATSAPP');
  assert.equal(typeof r.body.channels.WHATSAPP.available, 'boolean');
  assert.equal(r.body.channels.SMS.available, true);
  assert.equal((await patch({ notifyChannels: [] })).status, 400);
  assert.equal((await patch({ notifyChannels: ['SMS', 'SMS'] })).status, 400);
  assert.equal((await patch({ notifyChannels: ['WEB_PUSH'] })).status, 400, 'web bildirimi henüz yok');
  await patch({ notifyChannels: ['SMS'] });
});

test('Müşteri adresi: uygunluk, değiştirme, eski adres yönlendirir, QR kısa kodu değişmez, eski adrese dönülebilir', async () => {
  const check = async (slug: string) => (await req('GET', `/panel/settings/slug-check?slug=${encodeURIComponent(slug)}`, { token: owner })).body;
  assert.equal((await check('panel')).ok, false);
  assert.equal((await check('Ab')).ok, false);
  assert.equal((await check(A.slug)).current, true);
  const taken = await check(B.slug);
  assert.equal(taken.ok, false);
  assert.equal(taken.suggestion, `${B.slug}-2`);
  const fresh = `salon-selin-${run}`;
  assert.deepEqual(await check(fresh), { slug: fresh, ok: true, ownAlias: false });
  assert.equal((await req('GET', `/panel/settings/slug-check?slug=x-${run}`, { token: worker })).status, 403);

  const old = A.slug;
  const r = await req('PUT', '/panel/settings/slug', { token: owner, body: { slug: fresh.toUpperCase() } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.shop.slug, fresh);
  assert.deepEqual(r.body.aliases, [old]);
  const redirect = await req('GET', `/public/shops/${old}`);
  assert.equal(redirect.status, 301, 'eski adres yeni adrese yönlendirir');
  assert.equal(redirect.headers.location, `/public/shops/${fresh}`);
  assert.equal((await req('GET', `/public/q/${A.shortCode}`)).body.slug, fresh, 'QR kısa kodu yeni adrese gider');

  // B, A'nın eski adresini alamaz; A kendi eski adresine dönebilir
  const ownerB = await login(B.ownerEmail, 'sahip12345');
  assert.equal((await req('PUT', '/panel/settings/slug', { token: ownerB, body: { slug: old } })).body.error, 'SLUG_TAKEN');
  assert.equal((await req('GET', `/panel/settings/slug-check?slug=${old}`, { token: ownerB })).body.ok, false);
  assert.equal((await check(old)).ownAlias, true);
  const back = await req('PUT', '/panel/settings/slug', { token: owner, body: { slug: old } });
  assert.equal(back.body.shop.slug, old);
  assert.deepEqual(back.body.aliases, [fresh], 'ara adres de yönlendirmeye düştü');
  assert.equal((await req('GET', `/public/shops/${fresh}`)).status, 301);
  assert.equal((await req('PUT', '/panel/settings/slug', { token: owner, body: { slug: B.slug } })).body.error, 'SLUG_TAKEN');
  assert.equal((await req('PUT', '/panel/settings/slug', { token: owner, body: { slug: 'admin' } })).body.error, 'INVALID_SLUG');

  const actions = (await system.auditLog.findMany({ where: { shopId: A.id }, select: { action: true } })).map((a) => a.action);
  assert.ok(actions.includes('shop.settings') && actions.includes('shop.slug'));
});
