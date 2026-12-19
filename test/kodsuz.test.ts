// Doğrulama kodu kapalıyken (Süper Admin → Sistem): müşteri ad ve telefonla randevu alır, onay ve hatırlatmalar o
// numaraya gider. Gerçek PostgreSQL üzerinde; SMS ve WhatsApp sahte göndericilerle yakalanır.
// Çalıştırma: npm run test:kodsuz (APP_DATABASE_URL ve SYSTEM_DATABASE_URL test veritabanını göstermeli)
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '../generated/prisma/client';
import { pgAdapter } from '../src/pg';
import { buildApp } from '../src/api/app';
import { Tokens, hashPassword } from '../src/api/auth';
import type { SmsSender } from '../src/api/otp';
import type { WhatsAppCodeSender } from '../src/notify/providers';
import { UNVERIFIED_MAX_UPCOMING } from '../src/api/routes/public';
import { forShop } from '../src/tenant';

const appUrl = process.env.APP_DATABASE_URL;
const systemUrl = process.env.SYSTEM_DATABASE_URL;
if (!appUrl || !systemUrl) throw new Error('APP_DATABASE_URL ve SYSTEM_DATABASE_URL tanımlanmalı');

const app = new PrismaClient({ adapter: pgAdapter(appUrl) });
const system = new PrismaClient({ adapter: pgAdapter(systemUrl) });
const tokens = new Tokens('test-anahtari-en-az-otuz-iki-karakter-uzunlugunda');

const smsOut: string[] = [];
const waOut: string[] = [];
const sms: SmsSender = {
  async send(to) {
    smsOut.push(to);
  },
};
const whatsapp: WhatsAppCodeSender = {
  name: 'sahte',
  async sendCode(to) {
    waOut.push(to);
    return { providerRef: null };
  },
};

let api: Awaited<ReturnType<typeof buildApp>>;
const run = Date.now().toString(36);
const MIN = 60_000;
let phoneSeq = 0;
const newPhone = () => `0556${(Number.parseInt(run.slice(-4), 36) % 1000).toString().padStart(3, '0')}${String(++phoneSeq).padStart(4, '0')}`;
const e164 = (p: string) => `+90${p.slice(1)}`;
const setVerification = (on: boolean) => system.platformSetting.upsert({ where: { id: 1 }, update: { phoneVerification: on }, create: { id: 1, phoneVerification: on } });

async function req(a: typeof api, method: 'GET' | 'POST', url: string, opts: { body?: unknown; token?: string; ip?: string } = {}) {
  const r = await a.inject({
    method,
    url,
    payload: opts.body as object | undefined,
    headers: opts.token ? { authorization: `Bearer ${opts.token}` } : {},
    remoteAddress: opts.ip ?? '127.0.0.1',
  });
  return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
}

let shop: { id: string; slug: string; staff: string; service: string };
let ipSeq = 0;
/** Ad ve telefonla oturum (her çağrı ayrı adresten: adres başına sınır ayrı testte) */
const signup = (body: Record<string, unknown>, ip = `10.0.0.${++ipSeq}`) => req(api, 'POST', `/public/shops/${shop.slug}/customer`, { body, ip });

let slot = 0;
const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' }).format(new Date(Date.now() + 2 * 864e5));
const book = (token: string, body: Record<string, unknown> = {}) =>
  req(api, 'POST', `/public/shops/${shop.slug}/appointments`, {
    token,
    body: { serviceId: shop.service, staffId: shop.staff, startsAt: new Date(+new Date(`${day}T09:00:00+03:00`) + slot++ * 45 * MIN).toISOString(), ...body },
  });

before(async () => {
  await setVerification(false);
  api = await buildApp({ app, system, tokens, sms, whatsapp });
  const s = await system.shop.create({
    data: {
      slug: `kodsuz-${run}`,
      shortCode: `K${run}`.toUpperCase().slice(0, 20),
      name: 'Salon Kodsuz',
      notifyChannels: ['WHATSAPP', 'SMS'],
      subscription: { create: { status: 'TRIAL', trialEndsAt: new Date(Date.now() + 14 * 864e5) } },
    },
  });
  const ids = await forShop(app, s.id).run(async (tx) => {
    const o = await tx.user.create({ data: { shopId: s.id, email: `sahip-kodsuz-${run}@ornek.test`, passwordHash: await hashPassword('sahip12345'), name: 'Selin', role: 'OWNER' } });
    const staff = await tx.staff.create({ data: { shopId: s.id, name: 'Selin', userId: o.id } });
    const service = await tx.service.create({ data: { shopId: s.id, name: 'Saç kesimi', durationMin: 30, priceMinor: 40_000 } });
    for (let wd = 1; wd <= 7; wd++) {
      await tx.workingDay.create({ data: { shopId: s.id, weekday: wd, isOpen: true, intervals: { create: [{ startMin: 0, endMin: 1440 }] } } });
    }
    return { staff: staff.id, service: service.id };
  });
  shop = { id: s.id, slug: s.slug, ...ids };
});

after(async () => {
  await setVerification(true); // öteki test dosyaları kodla çalışır
  await api.close();
  await Promise.all([app.$disconnect(), system.$disconnect()]);
});

test('kod kapalı: sayfa kod istemez, kod gönderme yolu kapalı (kimseye SMS göndertilemez)', async () => {
  assert.equal((await req(api, 'GET', `/public/shops/${shop.slug}`)).body.verification, false);
  const phone = newPhone();
  assert.equal((await req(api, 'POST', `/public/shops/${shop.slug}/otp`, { body: { phone } })).body.error, 'VERIFICATION_OFF');
  assert.equal((await req(api, 'POST', `/public/shops/${shop.slug}/otp/verify`, { body: { phone, code: '123456', name: 'Ali' } })).body.error, 'VERIFICATION_OFF');
  assert.equal(smsOut.length + waOut.length, 0);
});

test('ad ve telefonla randevu: kod gitmez; onay ve hatırlatmalar seçtiği kanaldan o numaraya', async () => {
  const phone = newPhone();
  const r = await signup({ name: 'Ayşe Kaya', phone, channel: 'WHATSAPP' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.customer.notifyChannel, 'WHATSAPP');
  assert.equal(smsOut.length + waOut.length, 0, 'doğrulama kodu gönderilmedi');
  const c = await system.customer.findUniqueOrThrow({ where: { shopId_phone: { shopId: shop.id, phone: e164(phone) } } });
  assert.deepEqual([c.name, c.phoneVerifiedAt, c.notifyChannel], ['Ayşe Kaya', null, 'WHATSAPP']);
  assert.deepEqual(await tokens.verify(r.body.token), { typ: 'customer', sub: c.id, shopId: shop.id, nv: true });

  const b = await book(r.body.token);
  assert.equal(b.status, 201, JSON.stringify(b.body));
  assert.equal(b.body.notifyChannel, 'WHATSAPP');
  const jobs = await system.notificationJob.findMany({ where: { appointmentId: b.body.id }, orderBy: { kind: 'asc' }, select: { kind: true, channel: true } });
  assert.deepEqual(jobs.map((j) => `${j.kind}:${j.channel}`), ['CONFIRMATION:WHATSAPP', 'REMINDER_24H:WHATSAPP', 'REMINDER_1H:WHATSAPP']);

  // SMS seçen: mesajlar SMS'ten; isim ve geçersiz numara denetlenir
  const s2 = await signup({ name: 'Mert Can', phone: newPhone(), channel: 'SMS' });
  assert.equal(s2.body.customer.notifyChannel, 'SMS');
  assert.equal((await signup({ name: 'A', phone: newPhone() })).status, 400);
  assert.equal((await signup({ name: 'Ali Veli', phone: '0212 123 45 67' })).status, 400);
});

test('aynı numara yeniden: doğrulanmamış müşterinin adı güncellenir, kodla doğrulanmış müşterinin adı değişmez', async () => {
  const phone = newPhone();
  await signup({ name: 'Eski Ad', phone });
  await signup({ name: 'Yeni Ad', phone });
  assert.equal((await system.customer.findUniqueOrThrow({ where: { shopId_phone: { shopId: shop.id, phone: e164(phone) } } })).name, 'Yeni Ad');
  await system.customer.update({ where: { shopId_phone: { shopId: shop.id, phone: e164(phone) } }, data: { phoneVerifiedAt: new Date() } });
  const r = await signup({ name: 'Başkası', phone });
  assert.equal(r.body.customer.name, 'Yeni Ad');
});

test(`kodsuz numara aynı anda en fazla ${UNVERIFIED_MAX_UPCOMING} bekleyen randevu tutar; iptal edince yer açılır`, async () => {
  const { body } = await signup({ name: 'Deniz Koç', phone: newPhone() });
  const made: { manageToken: string }[] = [];
  for (let i = 0; i < UNVERIFIED_MAX_UPCOMING; i++) {
    const b = await book(body.token);
    assert.equal(b.status, 201, JSON.stringify(b.body));
    made.push(b.body);
  }
  const over = await book(body.token);
  assert.deepEqual([over.status, over.body.error, over.body.max], [409, 'TOO_MANY_BOOKINGS', UNVERIFIED_MAX_UPCOMING]);
  assert.equal((await req(api, 'POST', `/public/appointments/${made[0].manageToken}/cancel`)).status, 200);
  assert.equal((await book(body.token)).status, 201);
});

test('aynı adresten saatte en fazla 10 kayıt', async () => {
  const ip = '10.9.9.9';
  for (let i = 0; i < 10; i++) assert.equal((await signup({ name: 'Toplu Kayıt', phone: newPhone() }, ip)).status, 200);
  const r = await signup({ name: 'Toplu Kayıt', phone: newPhone() }, ip);
  assert.equal(r.status, 429);
  assert.ok(r.body.retryAfterSec > 0);
  assert.equal((await signup({ name: 'Başka Adres', phone: newPhone() })).status, 200, 'başka adres etkilenmez');
});

test('Süper Admin kodu açınca: kodsuz kayıt kapanır, kodsuz açılmış oturum yeniden doğrulama ister', async () => {
  const { body } = await signup({ name: 'Zeynep Ak', phone: newPhone() });
  await setVerification(true);
  try {
    assert.equal((await req(api, 'GET', `/public/shops/${shop.slug}`)).body.verification, true);
    assert.equal((await signup({ name: 'Yeni Kişi', phone: newPhone() })).body.error, 'VERIFICATION_REQUIRED');
    const b = await book(body.token);
    assert.deepEqual([b.status, b.body.error], [401, 'VERIFICATION_REQUIRED']);
    // Kod yolu açık
    assert.equal((await req(api, 'POST', `/public/shops/${shop.slug}/otp`, { body: { phone: newPhone() } })).status, 202);
  } finally {
    await setVerification(false);
  }
  // Kapatılınca aynı oturum yine çalışır
  assert.equal((await book(body.token)).status, 201);
});
