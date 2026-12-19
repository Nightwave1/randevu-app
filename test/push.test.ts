// Bildirim (Web Push): abonelik, kuyruk ve gönderim. Gerçek PostgreSQL ve sahte bir push sunucusu üzerinde;
// gelen mesaj abonenin anahtarıyla çözülür (RFC 8291) ve VAPID imzası doğrulanır (RFC 8292).
// Çalıştırma: npm run test:push (APP_DATABASE_URL ve SYSTEM_DATABASE_URL test veritabanını göstermeli)
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from 'node:crypto';
import type { ECDH } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PrismaClient } from '../generated/prisma/client';
import { pgAdapter } from '../src/pg';
import { buildApp } from '../src/api/app';
import { Tokens, hashPassword } from '../src/api/auth';
import type { SmsSender } from '../src/api/otp';
import { bookAppointment, cancelAppointments } from '../src/calendar.service';
import type { Outgoing, Provider } from '../src/notify/providers';
import { WebPushSender, generateVapidKeys } from '../src/notify/push';
import { shortToken } from '../src/notify/shortlink';
import { smsParts } from '../src/notify/templates';
import { NotificationWorker } from '../src/notify/worker';
import { MAX_DEVICES } from '../src/push.service';
import { smsUsedForShop } from '../src/sms-quota';
import { SendError } from '../src/notify/providers';
import { forShop } from '../src/tenant';

const appUrl = process.env.APP_DATABASE_URL;
const systemUrl = process.env.SYSTEM_DATABASE_URL;
if (!appUrl || !systemUrl) throw new Error('APP_DATABASE_URL ve SYSTEM_DATABASE_URL tanımlanmalı');

const app = new PrismaClient({ adapter: pgAdapter(appUrl) });
const system = new PrismaClient({ adapter: pgAdapter(systemUrl) });
const tokens = new Tokens('test-anahtari-en-az-otuz-iki-karakter-uzunlugunda');
const sms: SmsSender = { async send() {} };
const vapid = generateVapidKeys();
const SUBJECT = 'mailto:destek@ornek.test';
let api: Awaited<ReturnType<typeof buildApp>>;
let apiOff: Awaited<ReturnType<typeof buildApp>>;

const run = Date.now().toString(36);
const MIN = 60_000;

// ───────────── sahte push sunucusu: yol neyse o yanıtı verir (/ok, /gone, /fail, /vapid) ─────────────
type Hit = { path: string; headers: Record<string, string | string[] | undefined>; body: Buffer };
const hits: Hit[] = [];
const pushServer = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    hits.push({ path: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks) });
    const kind = (req.url ?? '').split('/')[1];
    res.statusCode = kind === 'ok' ? 201 : kind === 'gone' ? 410 : kind === 'fail' ? 503 : kind === 'vapid' ? 403 : 404;
    res.end();
  });
});
let origin = '';

/** Tarayıcının yerine: P-256 anahtar çifti ve 16 baytlık auth. */
function device(path: string) {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return {
    ecdh,
    auth,
    sub: { endpoint: `${origin}/${path}`, keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } },
  };
}

/** RFC 8291 (aes128gcm) çözümü: yalnızca abonenin özel anahtarıyla açılır. */
function decrypt(body: Buffer, ua: ECDH, auth: Buffer): string {
  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const ct = body.subarray(21 + idlen);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', ua.computeSecret(asPublic), auth, keyInfo, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const pt = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  let i = pt.length - 1;
  while (pt[i] === 0) i--;
  assert.equal(pt[i], 2, 'son kayıt ayracı');
  return pt.subarray(0, i).toString('utf8');
}

/** VAPID: "vapid t=<JWT>, k=<açık anahtar>"; imza ES256, aud = push sunucusunun kökü. */
function checkVapid(h: Hit) {
  const m = /^vapid t=([^,]+), k=(.+)$/.exec(String(h.headers.authorization));
  assert.ok(m, 'VAPID başlığı');
  const [t, k] = [m[1], m[2]];
  assert.equal(k, vapid.publicKey, 'sunucunun açık anahtarı');
  const [head, payload, sig] = t.split('.');
  const pub = Buffer.from(k, 'base64url');
  const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') }, format: 'jwk' });
  assert.ok(verify('sha256', Buffer.from(`${head}.${payload}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')), 'imza doğru');
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
  assert.equal(claims.aud, origin);
  assert.equal(claims.sub, SUBJECT);
  assert.ok(claims.exp * 1000 > Date.now() && claims.exp * 1000 <= Date.now() + 24 * 3600_000, 'en çok 24 saat geçerli');
}

async function req(a: typeof api, method: 'GET' | 'POST' | 'PATCH', url: string, opts: { body?: unknown; token?: string } = {}) {
  const r = await a.inject({ method, url, payload: opts.body as object | undefined, headers: { ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}), 'user-agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36' } });
  return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
}

async function newShop(tag: string) {
  const shop = await system.shop.create({
    data: { slug: `push-${tag}-${run}`, shortCode: `P${tag}${run}`.toUpperCase().slice(0, 20), name: `Salon ${tag.toUpperCase()}`, subscription: { create: { status: 'TRIAL', trialEndsAt: new Date(Date.now() + 14 * 864e5) } } },
  });
  const ids = await forShop(app, shop.id).run(async (tx) => {
    const o = await tx.user.create({ data: { shopId: shop.id, email: `sahip-push-${tag}-${run}@ornek.test`, passwordHash: await hashPassword('sahip12345'), name: 'Selin', role: 'OWNER' } });
    const staff = await tx.staff.create({ data: { shopId: shop.id, name: 'Selin', userId: o.id } });
    const service = await tx.service.create({ data: { shopId: shop.id, name: 'Saç kesimi', durationMin: 30, priceMinor: 40_000 } });
    for (let wd = 1; wd <= 7; wd++) {
      await tx.workingDay.create({ data: { shopId: shop.id, weekday: wd, isOpen: true, intervals: { create: [{ startMin: 0, endMin: 1440 }] } } });
    }
    const customer = await tx.customer.create({ data: { shopId: shop.id, name: 'Ayşe Kaya', phone: `+90555${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}` } });
    return { staff: staff.id, service: service.id, customer: customer.id, ownerEmail: o.email };
  });
  return { id: shop.id, slug: shop.slug, name: shop.name, db: forShop(app, shop.id), ...ids };
}

/** Şu andan en az `afterMin` dakika sonraki ilk boş saate randevu (dükkân 24 saat açık, 15 dakikalık ızgara). */
async function book(s: Awaited<ReturnType<typeof newShop>>, afterMin: number, customerId = s.customer) {
  const start = new Date(Math.ceil((Date.now() + afterMin * MIN) / (15 * MIN)) * 15 * MIN);
  return bookAppointment(s.db, { serviceId: s.service, staffId: s.staff, customerId, startsAt: start });
}

const jobs = (appointmentId: string) =>
  system.notificationJob.findMany({ where: { appointmentId }, orderBy: [{ kind: 'asc' }, { channel: 'asc' }] /* enum sırası: onay, 24 saat, 1 saat, iptal; SMS, WhatsApp, bildirim */, select: { kind: true, channel: true, status: true, runAt: true, lastError: true, providerRef: true } });

let A: Awaited<ReturnType<typeof newShop>>;
let B: Awaited<ReturnType<typeof newShop>>;

before(async () => {
  // Bu testler müşteri oturumunu doğrulama koduyla açar: kod açık (Süper Admin → Sistem)
  await system.platformSetting.upsert({ where: { id: 1 }, update: { phoneVerification: true }, create: { id: 1, phoneVerification: true } });
  await new Promise<void>((r) => pushServer.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${(pushServer.address() as AddressInfo).port}`;
  const push = { publicKey: vapid.publicKey, extraHosts: [origin.replace('http://', '')] };
  api = await buildApp({ app, system, tokens, sms, push });
  apiOff = await buildApp({ app, system, tokens, sms });
  [A, B] = await Promise.all([newShop('a'), newShop('b')]);
});

after(async () => {
  await Promise.all([api.close(), apiOff.close()]);
  await new Promise((r) => pushServer.close(r));
  await Promise.all([app.$disconnect(), system.$disconnect()]);
});

test('Abonelik: yalnızca bilinen push sunucuları ve geçerli anahtarlar; bekleyen hatırlatmaların bildirim kopyası açılır', async () => {
  // Anahtar yoksa özellik kapalı: müşteri sayfası düğmeyi göstermez
  assert.equal((await req(apiOff, 'GET', '/public/push/key')).body.publicKey, null);
  assert.equal((await req(apiOff, 'GET', `/public/shops/${A.slug}`)).body.pushKey, null);
  assert.equal((await req(api, 'GET', `/public/shops/${A.slug}`)).body.pushKey, vapid.publicKey);

  const appt = await book(A, 3 * 24 * 60); // 3 gün sonra: 24 saat ve 1 saat önce hatırlatma
  const t = appt.manageToken;
  assert.equal((await req(api, 'GET', `/public/appointments/${t}`)).body.pushKey, vapid.publicKey);
  assert.deepEqual((await jobs(appt.id)).map((j) => `${j.kind}:${j.channel}`), ['CONFIRMATION:SMS', 'REMINDER_24H:SMS', 'REMINDER_1H:SMS'], 'abone değilken yalnızca SMS');

  const phone = device(`ok/a-${run}`);
  assert.equal((await req(apiOff, 'POST', `/public/appointments/${t}/push`, { body: phone.sub })).body.error, 'PUSH_DISABLED');
  const bad = async (sub: unknown) => (await req(api, 'POST', `/public/appointments/${t}/push`, { body: sub })).body.error;
  assert.equal(await bad({ ...phone.sub, endpoint: 'https://ic-sunucu.example.com/push/1' }), 'PUSH_HOST_NOT_ALLOWED', 'iç ağa istek attırılamaz');
  assert.equal(await bad({ ...phone.sub, endpoint: 'http://fcm.googleapis.com/fcm/send/x' }), 'PUSH_HOST_NOT_ALLOWED', 'https şart');
  assert.equal(await bad({ ...phone.sub, endpoint: 'https://fcm.googleapis.com.example.com/x' }), 'PUSH_HOST_NOT_ALLOWED', 'benzer ad kandırmaz');
  assert.equal(await bad({ ...phone.sub, keys: { ...phone.sub.keys, p256dh: 'AAAA' } }), 'INVALID_SUBSCRIPTION');
  assert.equal(await bad({ ...phone.sub, keys: { ...phone.sub.keys, auth: randomBytes(8).toString('base64url') } }), 'INVALID_SUBSCRIPTION');
  assert.equal((await req(api, 'POST', '/public/appointments/olmayan-belirtec/push', { body: phone.sub })).status, 404);
  // Google'ın gerçek adresi kabul edilir (gönderim yapılmaz, yalnızca kayıt)
  const fcm = device('x');
  assert.equal((await req(api, 'POST', `/public/appointments/${t}/push`, { body: { ...fcm.sub, endpoint: `https://fcm.googleapis.com/fcm/send/${run}` } })).status, 201);

  assert.equal((await req(api, 'GET', `/public/appointments/${t}/push?endpoint=${encodeURIComponent(phone.sub.endpoint)}`)).body.enabled, false);
  const r = await req(api, 'POST', `/public/appointments/${t}/push`, { body: phone.sub });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(r.body, { enabled: true, reminders: 2 });
  assert.equal((await req(api, 'GET', `/public/appointments/${t}/push?endpoint=${encodeURIComponent(phone.sub.endpoint)}`)).body.enabled, true);
  const after1 = await jobs(appt.id);
  assert.deepEqual(after1.map((j) => `${j.kind}:${j.channel}:${j.status}`), [
    'CONFIRMATION:SMS:PENDING', 'REMINDER_24H:SMS:PENDING', 'REMINDER_24H:WEB_PUSH:PENDING', 'REMINDER_1H:SMS:PENDING', 'REMINDER_1H:WEB_PUSH:PENDING',
  ], 'onay bildirimle gitmez; hatırlatmalar SMS ile aynı anda');
  assert.equal(+after1[1].runAt, +after1[2].runAt);
  const row = await system.pushSubscription.findFirstOrThrow({ where: { endpoint: phone.sub.endpoint } });
  assert.equal(row.userAgent, 'Android · Chrome', 'tarayıcı imzasının tamamı saklanmaz');
  assert.equal((await req(api, 'POST', `/public/appointments/${t}/push`, { body: phone.sub })).status, 201, 'tekrar açmak zararsız');
  assert.equal(await system.pushSubscription.count({ where: { endpoint: phone.sub.endpoint } }), 1);

  // Abone müşterinin yeni randevusunda hatırlatmaların bildirim kopyası hemen açılır
  const next = await book(A, 5 * 24 * 60);
  assert.deepEqual((await jobs(next.id)).map((j) => `${j.kind}:${j.channel}`), ['CONFIRMATION:SMS', 'REMINDER_24H:SMS', 'REMINDER_24H:WEB_PUSH', 'REMINDER_1H:SMS', 'REMINDER_1H:WEB_PUSH']);

  // Dükkân kanalı WhatsApp'a alınca SMS işleri geçer, bildirim işleri olduğu gibi kalır
  const owner = (await req(api, 'POST', '/auth/login', { body: { email: A.ownerEmail, password: 'sahip12345' } })).body.token;
  const s = await req(api, 'PATCH', '/panel/settings', { token: owner, body: { notifyChannels: ['WHATSAPP', 'SMS'] } });
  assert.equal(s.status, 200);
  assert.equal(s.body.push.customers, 1, 'panelde bildirimi açık müşteri sayısı');
  assert.match(s.body.push.preview.body, /^Randevun bugün 14:30\. Saç kesimi \(Selin\)\. Gelemeyeceksen dokun, iptal et\.$/);
  assert.deepEqual((await jobs(next.id)).map((j) => `${j.kind}:${j.channel}`), ['CONFIRMATION:WHATSAPP', 'REMINDER_24H:WHATSAPP', 'REMINDER_24H:WEB_PUSH', 'REMINDER_1H:WHATSAPP', 'REMINDER_1H:WEB_PUSH']);
  await req(api, 'PATCH', '/panel/settings', { token: owner, body: { notifyChannels: ['SMS'] } });

  // Kapatınca (başka cihaz yoksa) bekleyen bildirimler atlanır; yeniden açınca geri gelir
  await req(api, 'POST', `/public/appointments/${t}/push/off`, { body: { endpoint: `https://fcm.googleapis.com/fcm/send/${run}` } });
  assert.equal((await jobs(next.id)).filter((j) => j.channel === 'WEB_PUSH' && j.status === 'PENDING').length, 2, 'bir cihaz daha açık');
  assert.deepEqual((await req(api, 'POST', `/public/appointments/${t}/push/off`, { body: { endpoint: phone.sub.endpoint } })).body, { enabled: false });
  assert.deepEqual((await jobs(next.id)).filter((j) => j.channel === 'WEB_PUSH').map((j) => `${j.status}:${j.lastError}`), ['SKIPPED:UNSUBSCRIBED', 'SKIPPED:UNSUBSCRIBED']);
  await req(api, 'POST', `/public/appointments/${t}/push`, { body: phone.sub });
  assert.deepEqual((await jobs(next.id)).filter((j) => j.channel === 'WEB_PUSH').map((j) => j.status), ['PENDING', 'PENDING']);

  // Bir müşteri için en çok 10 cihaz: fazlası en eskiden silinir
  for (let i = 0; i < MAX_DEVICES + 2; i++) await req(api, 'POST', `/public/appointments/${t}/push`, { body: device(`ok/cok-${i}-${run}`).sub });
  assert.equal(await system.pushSubscription.count({ where: { customerId: A.customer } }), MAX_DEVICES);
  await system.pushSubscription.deleteMany({ where: { customerId: A.customer, endpoint: { contains: '/cok-' } } });
});

test('Aynı telefon iki dükkâna abone olur; dükkânlar birbirinin abonesini göremez; tarayıcı yenileyince adres güncellenir', async () => {
  const phone = device(`ok/ortak-${run}`);
  const a = await book(A, 4 * 24 * 60);
  const b = await book(B, 4 * 24 * 60);
  assert.equal((await req(api, 'POST', `/public/appointments/${a.manageToken}/push`, { body: phone.sub })).status, 201);
  assert.equal((await req(api, 'POST', `/public/appointments/${b.manageToken}/push`, { body: phone.sub })).status, 201);
  assert.equal(await system.pushSubscription.count({ where: { endpoint: phone.sub.endpoint } }), 2);
  const seenByA = await A.db.run((tx) => tx.pushSubscription.findMany({ where: { endpoint: phone.sub.endpoint } }));
  assert.deepEqual(seenByA.map((x) => x.shopId), [A.id], 'RLS: A yalnızca kendi kaydını görür');
  assert.equal((await req(api, 'GET', `/public/appointments/${b.manageToken}/push?endpoint=${encodeURIComponent(phone.sub.endpoint)}`)).body.enabled, true);

  const renewed = device(`ok/yeni-${run}`);
  assert.equal((await req(api, 'POST', '/public/push/renew', { body: { oldEndpoint: phone.sub.endpoint, subscription: { ...renewed.sub, endpoint: 'https://kotu.example.com/x' } } })).body.error, 'PUSH_HOST_NOT_ALLOWED');
  assert.deepEqual((await req(api, 'POST', '/public/push/renew', { body: { oldEndpoint: phone.sub.endpoint, subscription: renewed.sub } })).body, { renewed: 2 });
  assert.equal(await system.pushSubscription.count({ where: { endpoint: phone.sub.endpoint } }), 0);
  const moved = await system.pushSubscription.findMany({ where: { endpoint: renewed.sub.endpoint } });
  assert.equal(moved.length, 2);
  assert.ok(moved.every((m) => m.p256dh === renewed.sub.keys.p256dh));
  await system.pushSubscription.deleteMany({ where: { endpoint: renewed.sub.endpoint } });
  await A.db.run((tx) => tx.notificationJob.updateMany({ where: { appointmentId: a.id }, data: { status: 'SKIPPED' } }));
  await B.db.run((tx) => tx.notificationJob.updateMany({ where: { appointmentId: b.id }, data: { status: 'SKIPPED' } }));
});

class FakeSms implements Provider {
  readonly channel = 'SMS' as const;
  readonly name = 'sahte';
  sent: Outgoing[] = [];
  async send(m: Outgoing) {
    this.sent.push(m);
    return { providerRef: null };
  }
}

test('İşçi: hatırlatma SMS ile birlikte bildirim olarak da gider; şifreli ve imzalı; bitmiş cihaz silinir, geçici hata yeniden denenir', async () => {
  const smsOut = new FakeSms();
  const logs: string[] = [];
  const worker = new NotificationWorker({
    db: system,
    providers: { SMS: smsOut },
    push: new WebPushSender({ publicKey: vapid.publicKey, privateKey: vapid.privateKey, subject: SUBJECT, extraHosts: [origin.replace('http://', '')] }),
    publicUrl: 'https://oleumsrandevu.app/',
    log: (s) => logs.push(s),
  });
  const s = await newShop('w');
  const appt = await book(s, 3 * 60); // 3 saat sonra: 1 saatlik hatırlatma
  const phone = device(`ok/tel-${run}`);
  const tablet = device(`gone/tablet-${run}`);
  for (const d of [phone, tablet]) assert.equal((await req(api, 'POST', `/public/appointments/${appt.manageToken}/push`, { body: d.sub })).status, 201);
  // Hatırlatmanın zamanı geldi
  await system.notificationJob.updateMany({ where: { appointmentId: appt.id }, data: { runAt: new Date() } });
  hits.length = 0;
  await worker.tick();

  const j = await jobs(appt.id);
  assert.deepEqual(j.map((x) => `${x.kind}:${x.channel}:${x.status}`), ['CONFIRMATION:SMS:SENT', 'REMINDER_1H:SMS:SENT', 'REMINDER_1H:WEB_PUSH:SENT']);
  assert.equal(j[2].providerRef, '1/2 cihaz');
  assert.equal(smsOut.sent.filter((m) => m.to.startsWith('+90555')).length >= 2, true, 'SMS de gitti');
  // Kota ve fatura için her SMS'in kaç parça tuttuğu saklanır; bildirimde boş
  const parts = await system.notificationJob.findMany({ where: { appointmentId: appt.id }, select: { channel: true, smsParts: true, kind: true } });
  const sentText = smsOut.sent.find((m) => m.text.includes('Hatırlatma') && m.text.includes(shortToken(appt.manageToken)))!.text;
  assert.equal(parts.find((x) => x.kind === 'REMINDER_1H' && x.channel === 'SMS')!.smsParts, smsParts(sentText));
  assert.equal(parts.find((x) => x.channel === 'WEB_PUSH')!.smsParts, null);

  const hit = hits.find((h) => h.path === `/ok/tel-${run}`)!;
  assert.ok(hit, 'telefona gönderildi');
  assert.equal(hit.headers['content-encoding'], 'aes128gcm');
  assert.equal(hit.headers.urgency, 'high');
  const ttl = Number(hit.headers.ttl);
  assert.ok(ttl > 2.5 * 3600 && ttl <= 3.25 * 3600, `TTL randevu saatine kadar (${ttl} sn)`);
  assert.match(String(hit.headers.topic), /^[A-Za-z0-9_-]{22}$/);
  checkVapid(hit);
  const msg = JSON.parse(decrypt(hit.body, phone.ecdh, phone.auth));
  assert.equal(msg.title, 'Salon W');
  assert.match(msg.body, /^Randevun (bugün|yarın) \d\d:\d\d\. Saç kesimi \(Selin\)\. Gelemeyeceksen dokun, iptal et\.$/);
  assert.equal(msg.url, `https://oleumsrandevu.app/r/${shortToken(appt.manageToken)}`);
  assert.equal(msg.tag, `randevu-${appt.id}`);
  assert.throws(() => decrypt(hit.body, device('x').ecdh, phone.auth), 'başkasının anahtarıyla açılmaz');

  assert.ok(hits.some((h) => h.path === `/gone/tablet-${run}`));
  assert.deepEqual((await system.pushSubscription.findMany({ where: { customerId: s.customer } })).map((x) => x.endpoint), [phone.sub.endpoint], '410 veren cihaz silindi');
  assert.ok((await system.pushSubscription.findFirstOrThrow({ where: { endpoint: phone.sub.endpoint, customerId: s.customer } })).lastSentAt);
  assert.ok(logs.some((l) => /REMINDER_1H → \+90555\*+\d\d bildirim olarak gönderildi \(1\/2 cihaz, 1 eski cihaz silindi\)/.test(l)), logs.join('\n'));

  // Dükkân iptal ederse: SMS'in yanında bildirim; dokununca dükkânın sayfası açılır
  hits.length = 0;
  await s.db.run((tx) => cancelAppointments(tx, ['SMS'], [{ id: appt.id, shopId: s.id, customerId: s.customer }], 'SHOP_MANUAL'));
  await worker.tick();
  const c = (await jobs(appt.id)).filter((x) => x.kind === 'CANCELED_BY_SHOP');
  assert.deepEqual(c.map((x) => `${x.channel}:${x.status}`), ['SMS:SENT', 'WEB_PUSH:SENT']);
  const cancelMsg = JSON.parse(decrypt(hits.find((h) => h.path === `/ok/tel-${run}`)!.body, phone.ecdh, phone.auth));
  assert.match(cancelMsg.body, /^(Bugün|Yarın) \d\d:\d\d randevun dükkân tarafından iptal edildi\. Yeni randevu için dokun\.$/);
  assert.equal(cancelMsg.url, `https://oleumsrandevu.app/${s.slug}`);

  // Push sunucusu geçici hata verirse (503) artan aralıkla yeniden denenir
  const second = await book(s, 3 * 60 + 30);
  await system.pushSubscription.updateMany({ where: { customerId: s.customer }, data: { endpoint: `${origin}/fail/tel-${run}` } });
  await system.notificationJob.updateMany({ where: { appointmentId: second.id, kind: 'REMINDER_1H' }, data: { runAt: new Date() } });
  const before = Date.now();
  await worker.tick();
  const retry = (await jobs(second.id)).find((x) => x.kind === 'REMINDER_1H' && x.channel === 'WEB_PUSH')!;
  assert.equal(retry.status, 'PENDING');
  assert.match(retry.lastError!, /^WEB_PUSH: Push sunucusu 503/);
  assert.ok(+retry.runAt >= before + 50_000 && +retry.runAt <= Date.now() + 61_000, '1 dakika sonra');

  // Son cihaz da "bitti" derse: iş atlanır, müşterinin bekleyen diğer bildirimleri de
  const third = await book(s, 32 * 60); // 24 saatlik hatırlatması da var
  await system.pushSubscription.updateMany({ where: { customerId: s.customer }, data: { endpoint: `${origin}/gone/tel-${run}` } });
  await system.notificationJob.updateMany({ where: { appointmentId: second.id, kind: 'REMINDER_1H', channel: 'WEB_PUSH' }, data: { runAt: new Date() } });
  await worker.tick();
  assert.deepEqual(
    (await jobs(second.id)).filter((x) => x.channel === 'WEB_PUSH').map((x) => `${x.status}:${x.lastError}`),
    ['SKIPPED:SUBSCRIPTION_GONE'],
  );
  assert.deepEqual((await jobs(third.id)).filter((x) => x.channel === 'WEB_PUSH').map((x) => `${x.status}:${x.lastError}`), ['SKIPPED:UNSUBSCRIBED', 'SKIPPED:UNSUBSCRIBED']);
  assert.equal(await system.pushSubscription.count({ where: { customerId: s.customer } }), 0);

  // Cihaz yoksa ya da sunucuda anahtar yoksa iş sessizce atlanır (SMS gider)
  const fourth = await book(s, 5 * 60);
  await system.notificationJob.create({ data: { shopId: s.id, appointmentId: fourth.id, customerId: s.customer, kind: 'REMINDER_1H', channel: 'WEB_PUSH', runAt: new Date(), dedupeKey: `${fourth.id}:REMINDER_1H:WEB_PUSH` } });
  await system.notificationJob.updateMany({ where: { appointmentId: fourth.id, kind: 'REMINDER_1H' }, data: { runAt: new Date() } });
  await worker.tick();
  assert.deepEqual((await jobs(fourth.id)).filter((x) => x.kind === 'REMINDER_1H').map((x) => `${x.channel}:${x.status}:${x.lastError}`), ['SMS:SENT:null', 'WEB_PUSH:SKIPPED:NO_SUBSCRIPTION']);
  const noKeys = new NotificationWorker({ db: system, providers: { SMS: smsOut }, publicUrl: 'https://oleumsrandevu.app', log: () => {} });
  await system.notificationJob.updateMany({ where: { appointmentId: fourth.id, channel: 'WEB_PUSH' }, data: { status: 'PENDING', runAt: new Date() } });
  await noKeys.tick();
  assert.equal((await jobs(fourth.id)).find((x) => x.channel === 'WEB_PUSH')!.lastError, 'PUSH_NOT_CONFIGURED');
});

test('Push sunucusu VAPID imzasını reddederse iş başarısız sayılır ve günlüğe neden yazılır', async () => {
  const logs: string[] = [];
  const worker = new NotificationWorker({
    db: system,
    providers: { SMS: new FakeSms() },
    push: new WebPushSender({ publicKey: vapid.publicKey, privateKey: vapid.privateKey, subject: SUBJECT, extraHosts: [origin.replace('http://', '')] }),
    publicUrl: 'https://oleumsrandevu.app',
    log: (s) => logs.push(s),
  });
  const s = await newShop('v');
  const appt = await book(s, 3 * 60);
  await req(api, 'POST', `/public/appointments/${appt.manageToken}/push`, { body: device(`vapid/tel-${run}`).sub });
  await system.notificationJob.updateMany({ where: { appointmentId: appt.id }, data: { runAt: new Date() } });
  await worker.tick();
  const p = (await jobs(appt.id)).find((x) => x.channel === 'WEB_PUSH')!;
  assert.equal(p.status, 'FAILED');
  assert.match(p.lastError!, /^WEB_PUSH: Push sunucusu 403/);
  assert.ok(logs.some((l) => l.includes('VAPID imzasını kabul etmedi')));
  assert.equal(await system.pushSubscription.count({ where: { customerId: s.customer } }), 1, 'cihaz silinmez (sorun sunucuda)');
});

test('Dükkân ayarı "1 saat önceki hatırlatma yalnızca bildirimle": bildirim gittiyse SMS gitmez; gidemezse ya da gecikirse SMS yine gider', async () => {
  const s = await newShop('t');
  const owner = (await req(api, 'POST', '/auth/login', { body: { email: s.ownerEmail, password: 'sahip12345' } })).body.token;
  assert.equal((await req(api, 'GET', `/public/shops/${s.slug}`)).body.pushOnly1h, false);
  assert.equal((await req(api, 'PATCH', '/panel/settings', { token: owner, body: { pushOnlyReminder1h: 'evet' } })).status, 400);
  const on = await req(api, 'PATCH', '/panel/settings', { token: owner, body: { pushOnlyReminder1h: true } });
  assert.equal(on.status, 200);
  assert.equal(on.body.shop.pushOnlyReminder1h, true);
  const audit = await system.auditLog.findFirstOrThrow({ where: { shopId: s.id, action: 'shop.settings' }, orderBy: { createdAt: 'desc' } });
  assert.deepEqual(audit.data, { pushOnlyReminder1h: { from: false, to: true } });
  assert.equal((await req(api, 'GET', `/public/shops/${s.slug}`)).body.pushOnly1h, true, 'müşteri sayfası doğru bilgi verir');

  const customer = (name: string) => s.db.run((tx) => tx.customer.create({ data: { shopId: s.id, name, phone: `+90544${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}` } }));
  const [ok, gone, slow, none] = [{ id: s.customer, phone: '' }, await customer('Gone'), await customer('Yavaş'), await customer('Abone değil')];
  ok.phone = (await system.customer.findUniqueOrThrow({ where: { id: s.customer } })).phone!;
  const appts = {
    ok: await book(s, 3 * 60, ok.id),
    gone: await book(s, 4 * 60, gone.id),
    slow: await book(s, 5 * 60, slow.id),
    none: await book(s, 6 * 60, none.id),
  };
  assert.equal((await req(api, 'GET', `/public/appointments/${appts.ok.manageToken}`)).body.pushOnly1h, true);
  for (const [k, path] of [['ok', 'ok'], ['gone', 'gone'], ['slow', 'fail']] as const) {
    assert.equal((await req(api, 'POST', `/public/appointments/${appts[k].manageToken}/push`, { body: device(`${path}/ayar-${k}-${run}`).sub })).status, 201);
  }

  let clock = new Date();
  const smsOut = new FakeSms();
  const logs: string[] = [];
  const worker = new NotificationWorker({
    db: system,
    providers: { SMS: smsOut },
    push: new WebPushSender({ publicKey: vapid.publicKey, privateKey: vapid.privateKey, subject: SUBJECT, extraHosts: [origin.replace('http://', '')] }),
    publicUrl: 'https://oleumsrandevu.app',
    now: () => clock,
    log: (l) => logs.push(l),
  });
  const ids = Object.values(appts).map((a) => a.id);
  await system.notificationJob.updateMany({ where: { appointmentId: { in: ids }, kind: 'REMINDER_1H' }, data: { runAt: clock } });
  await worker.tick(); // aynı turda önce bildirimler işlenir: SMS beklemeden karar verir

  const r1h = async (a: { id: string }) => Object.fromEntries((await jobs(a.id)).filter((j) => j.kind === 'REMINDER_1H').map((j) => [j.channel, `${j.status}:${j.lastError}`]));
  assert.deepEqual(await r1h(appts.ok), { SMS: 'SKIPPED:PUSH_SENT', WEB_PUSH: 'SENT:null' }, 'bildirim gitti, SMS gitmedi');
  assert.deepEqual(await r1h(appts.gone), { SMS: 'SENT:null', WEB_PUSH: 'SKIPPED:SUBSCRIPTION_GONE' }, 'bildirim gidemedi, SMS gitti');
  assert.deepEqual(await r1h(appts.none), { SMS: 'SENT:null' }, 'abone olmayan müşteriye SMS');
  const slow1 = await r1h(appts.slow);
  assert.equal(slow1.SMS, 'PENDING:WAITING_PUSH', 'push sunucusu geçici hata verirken SMS bekler');
  assert.match(slow1.WEB_PUSH, /^PENDING:WEB_PUSH: Push sunucusu 503/);
  const reminderSms = (phone: string) => smsOut.sent.filter((m) => m.to === phone && m.text.includes('Hatırlatma'));
  assert.equal(reminderSms(ok.phone).length, 0, 'bildirimi giden müşteriye hatırlatma SMS\'i çıkmadı (onay SMS\'i gider)');
  assert.equal(reminderSms(gone.phone!).length, 1);
  assert.ok(logs.some((l) => /REMINDER_1H → \+90555\*+\d\d: bildirim gitti, SMS gönderilmedi \(dükkân ayarı\)/.test(l)), logs.join('\n'));

  // Hatırlatma saatinden 10 dakika geçti ve bildirim hâlâ gidemedi: SMS yine gider
  clock = new Date(+appts.slow.startsAt - 49 * 60_000);
  await worker.tick();
  assert.equal((await r1h(appts.slow)).SMS, 'SENT:null');
  assert.equal(reminderSms(slow.phone!).length, 1);

  // Panelde tasarruf: son 30 günde bildirim gittiği için gönderilmeyen SMS
  const st = await req(api, 'GET', '/panel/settings', { token: owner });
  assert.equal(st.body.push.smsSavedLast30, 1);
  assert.equal(st.body.shop.pushOnlyReminder1h, true);
});

/** Yavaş SMS sağlayıcısı: aynı anda birkaç gönderim olsun (hak kilidi denenir); istenirse geçici hata verir. */
class SlowSms implements Provider {
  readonly channel = 'SMS' as const;
  readonly name = 'yavaş';
  sent: Outgoing[] = [];
  fail = false;
  async send(m: Outgoing) {
    await new Promise((r) => setTimeout(r, 40));
    if (this.fail) throw new SendError('TEMP', 'operatör geçici hata', false);
    this.sent.push(m);
    return { providerRef: null };
  }
}

test('Aylık SMS hakkı: bitince SMS gitmez (bildirim gider); aynı anda giden SMS\'ler hakkı aşamaz; başarısız gönderim hakkı geri bırakır; panel uyarısı', async () => {
  const s = await newShop('h');
  const owner = (await req(api, 'POST', '/auth/login', { body: { email: s.ownerEmail, password: 'sahip12345' } })).body.token;
  const meSms = async () => (await req(api, 'GET', '/panel/me', { token: owner })).body.sms;
  assert.deepEqual(await meSms(), { quota: null, used: 0, remaining: null, level: null }, 'planı da özel hakkı da yok: sınırsız');

  const sms = new SlowSms();
  const logs: string[] = [];
  const worker = new NotificationWorker({
    db: system,
    providers: { SMS: sms },
    push: new WebPushSender({ publicKey: vapid.publicKey, privateKey: vapid.privateKey, subject: SUBJECT, extraHosts: [origin.replace('http://', '')] }),
    publicUrl: 'https://oleumsrandevu.app',
    concurrency: 6,
    log: (l) => logs.push(l),
  });

  // Sınırsızken onay SMS'i gider
  const first = await book(s, 3 * 60);
  await req(api, 'POST', `/public/appointments/${first.manageToken}/push`, { body: device(`ok/hak-${run}`).sub });
  await worker.tick();
  assert.equal((await jobs(first.id)).find((j) => j.kind === 'CONFIRMATION')!.status, 'SENT');
  const used0 = await smsUsedForShop(system, s.id, new Date());
  assert.ok(used0 >= 1);

  // Süper Admin hakkı kullanılan kadar verdi: hak bitti → 1 saat önceki SMS gitmez, bildirimi gider
  await system.shop.update({ where: { id: s.id }, data: { smsQuotaOverride: used0 } });
  assert.deepEqual(await meSms(), { quota: used0, used: used0, remaining: 0, level: 'over' }, 'panel: hak bitti');
  await system.notificationJob.updateMany({ where: { appointmentId: first.id, kind: 'REMINDER_1H' }, data: { runAt: new Date() } });
  await worker.tick();
  const r1h = Object.fromEntries((await jobs(first.id)).filter((j) => j.kind === 'REMINDER_1H').map((j) => [j.channel, `${j.status}:${j.lastError}`]));
  assert.deepEqual(r1h, { SMS: 'SKIPPED:SMS_QUOTA', WEB_PUSH: 'SENT:null' });
  assert.ok(logs.some((l) => new RegExp(`REMINDER_1H → \\+90555\\*+\\d\\d: dükkânın bu ayki SMS hakkı bitti \\(${used0} / ${used0}\\), SMS gönderilmedi`).test(l)), logs.join('\n'));
  assert.equal(await smsUsedForShop(system, s.id, new Date()), used0, 'atlanan SMS hakka sayılmaz');

  // 6 onay SMS'i aynı anda; hakta yalnızca 2 SMS'lik yer var → hak aşılmaz
  const many = [];
  // Üç gün sonra 09:00'dan başlayarak (gece yarısını geçmesin; testin saatine bağlı kalmasın)
  const day3 = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' }).format(new Date(Date.now() + 3 * 864e5));
  for (let i = 0; i < 6; i++) {
    const startsAt = new Date(+new Date(`${day3}T09:00:00+03:00`) + i * 45 * MIN);
    many.push(await bookAppointment(s.db, { serviceId: s.service, staffId: s.staff, customerId: s.customer, startsAt }));
  }
  await system.notificationJob.updateMany({ where: { appointmentId: { in: many.map((a) => a.id) }, kind: { not: 'CONFIRMATION' } }, data: { status: 'SKIPPED' } });
  await system.shop.update({ where: { id: s.id }, data: { smsQuotaOverride: used0 + 2 } });
  const before = sms.sent.length;
  await worker.tick();
  const conf = (await system.notificationJob.findMany({ where: { appointmentId: { in: many.map((a) => a.id) }, kind: 'CONFIRMATION' } })).map((j) => j.status);
  const sent = conf.filter((x) => x === 'SENT').length;
  assert.equal(conf.filter((x) => x === 'SKIPPED').length + sent, 6);
  assert.ok(sent >= 1 && sent <= 2, `hakka sığan kadar gitti (${sent})`);
  assert.equal(sms.sent.length - before, sent);
  assert.ok((await smsUsedForShop(system, s.id, new Date())) <= used0 + 2, 'aynı anda gönderimde hak aşılmadı');

  // Hak varken operatör geçici hata verirse ayrılan hak geri bırakılır
  await system.shop.update({ where: { id: s.id }, data: { smsQuotaOverride: used0 + 100 } });
  const retry = await book(s, 12 * 60);
  sms.fail = true;
  await worker.tick();
  const rj = await system.notificationJob.findFirstOrThrow({ where: { appointmentId: retry.id, kind: 'CONFIRMATION' } });
  assert.equal(rj.status, 'PENDING');
  assert.equal(rj.smsParts, null, 'hak geri bırakıldı');
  assert.equal(await smsUsedForShop(system, s.id, new Date(), true), await smsUsedForShop(system, s.id, new Date()));
  sms.fail = false;
  const me = await meSms();
  assert.equal(me.quota, used0 + 100);
  assert.equal(me.level, 'ok');
  // Doğrulama kodu hakka sayılır ama hak bitse de gider (API her zaman gönderir)
  await system.otpCode.create({ data: { shopId: s.id, phone: '+905550000000', codeHash: 'x', expiresAt: new Date(Date.now() + 300_000) } });
  assert.equal((await meSms()).used, me.used + 1);
});
