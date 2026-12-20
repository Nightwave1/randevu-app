// Canlı sıra ekranı: cihaz kurulumu, TV eşleştirme, maskeleme, butonlar ve anlık güncellemeler.
// Gerçek PostgreSQL üzerinde. Çalıştırma: npm run test:board (APP_DATABASE_URL ve SYSTEM_DATABASE_URL test veritabanını göstermeli)
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '../generated/prisma/client';
import { pgAdapter } from '../src/pg'; // .env okumaz: testler yalnızca verilen test veritabanına bağlanır
import { dayBounds, localDateOf } from '../src/availability';
import { buildApp } from '../src/api/app';
import { Tokens, hashPassword } from '../src/api/auth';
import type { SmsSender } from '../src/api/otp';
import { RealtimeHub } from '../src/realtime';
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
let base = '';

const TZ = 'Europe/Istanbul';
const run = Date.now();
const MIN = 60_000;

interface ShopFixture {
  id: string;
  ownerEmail: string;
  staffEmail: string;
  mehmet: string;
  emre: string;
  appts: Record<'done' | 'chair' | 'arrived' | 'waiting' | 'later', string>;
}
let A: ShopFixture;
let B: ShopFixture;

async function req(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, opts: { body?: unknown; token?: string } = {}) {
  const r = await api.inject({ method, url, payload: opts.body as object | undefined, headers: opts.token ? { authorization: `Bearer ${opts.token}` } : {} });
  return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
}

/** Bugünün (dükkân saatiyle) içinde, birbirine çakışmayan beş randevu: bitmiş, koltukta, gelmiş, bekleniyor, sonra. */
async function openShop(name: string): Promise<ShopFixture> {
  const shop = await system.shop.create({
    data: { slug: `${name}-${run}`, shortCode: `${name}-${run}`, name, subscription: { create: { status: 'TRIAL', trialEndsAt: new Date(Date.now() + 864e5) } } },
  });
  const [ownerHash, staffHash] = await Promise.all([hashPassword('sahip12345'), hashPassword('calisan12345')]);
  const ownerEmail = `sahip-${name}-${run}@ornek.test`;
  const staffEmail = `calisan-${name}-${run}@ornek.test`;
  const { start } = dayBounds(localDateOf(Date.now(), TZ), TZ);
  const at = (min: number) => new Date(start + min * MIN);
  return forShop(app, shop.id).run(async (tx) => {
    const owner = await tx.user.create({ data: { shopId: shop.id, email: ownerEmail, passwordHash: ownerHash, name: 'Mehmet', role: 'OWNER' } });
    const worker = await tx.user.create({ data: { shopId: shop.id, email: staffEmail, passwordHash: staffHash, name: 'Emre', role: 'STAFF' } });
    const mehmet = await tx.staff.create({ data: { shopId: shop.id, name: 'Mehmet', userId: owner.id, sortOrder: 1 } });
    const emre = await tx.staff.create({ data: { shopId: shop.id, name: 'Emre', userId: worker.id, sortOrder: 2 } });
    const service = await tx.service.create({ data: { shopId: shop.id, name: 'Saç kesimi', durationMin: 30, priceMinor: 40000 } });
    const customer = (n: string, p: string) => tx.customer.create({ data: { shopId: shop.id, name: n, phone: p } });
    const c = await Promise.all([
      customer('Kerem Aslan', '+905550000101'),
      customer('Ahmet Yılmaz', '+905550000102'),
      customer('Burak Demir', '+905550000103'),
      customer('Onur Kaya', '+905550000104'),
      customer('Serkan Öztürk', '+905550000105'),
    ]);
    const mk = (staffId: string, ci: number, min: number, status: 'BOOKED' | 'CHECKED_IN' | 'IN_PROGRESS' | 'COMPLETED') =>
      tx.appointment.create({
        data: {
          shopId: shop.id, staffId, serviceId: service.id, customerId: c[ci].id, startsAt: at(min), endsAt: at(min + 30), status,
          serviceName: 'Saç kesimi', durationMin: 30, priceMinor: 40000, startedAt: status === 'IN_PROGRESS' || status === 'COMPLETED' ? at(min) : null,
        },
      });
    const done = await mk(mehmet.id, 0, 60, 'COMPLETED');
    const chair = await mk(mehmet.id, 1, 120, 'IN_PROGRESS');
    const arrived = await mk(mehmet.id, 2, 180, 'CHECKED_IN');
    const waiting = await mk(emre.id, 3, 200, 'BOOKED');
    const later = await mk(mehmet.id, 4, 300, 'BOOKED');
    return {
      id: shop.id, ownerEmail, staffEmail, mehmet: mehmet.id, emre: emre.id,
      appts: { done: done.id, chair: chair.id, arrived: arrived.id, waiting: waiting.id, later: later.id },
    };
  });
}

before(async () => {
  // Bu testler müşteri oturumunu doğrulama koduyla açar: kod açık (Süper Admin → Sistem)
  await system.platformSetting.upsert({ where: { id: 1 }, update: { phoneVerification: true }, create: { id: 1, phoneVerification: true } });
  await realtime.start();
  api = await buildApp({ app, system, tokens, sms, realtime });
  base = await api.listen({ port: 0, host: '127.0.0.1' });
  [A, B] = await Promise.all([openShop('ekran-a'), openShop('ekran-b')]);
});

after(async () => {
  await api.close();
  await realtime.stop();
  await Promise.all([app.$disconnect(), system.$disconnect()]);
});

let counter = '';
let tv = '';
let counterB = '';

// ───────────────────────── kurulum ─────────────────────────

test('kurulum: yanlış şifre 401, çalışan 403, dükkân sahibi cihaz belirteci alır', async () => {
  const bad = await req('POST', '/board/setup', { body: { email: A.ownerEmail, password: 'yanlis', scope: 'BOARD_COUNTER', name: 'Tezgâh' } });
  assert.equal(bad.status, 401);
  const worker = await req('POST', '/board/setup', { body: { email: A.staffEmail, password: 'calisan12345', scope: 'BOARD_COUNTER', name: 'Tezgâh' } });
  assert.equal(worker.status, 403);
  assert.equal(worker.body.error, 'OWNER_REQUIRED');

  const ok = await req('POST', '/board/setup', { body: { email: A.ownerEmail.toUpperCase(), password: 'sahip12345', scope: 'BOARD_COUNTER', name: 'Tezgâh tableti' } });
  assert.equal(ok.status, 201);
  assert.match(ok.body.token, /^dev_[\w-]{40,}$/);
  counter = ok.body.token;
  const stored = await system.device.findUniqueOrThrow({ where: { id: ok.body.device.id } });
  assert.notEqual(stored.tokenHash, counter, 'belirtecin kendisi değil, özeti saklanır');

  const me = await req('GET', '/board/me', { token: counter });
  assert.equal(me.body.scope, 'BOARD_COUNTER');
  assert.equal(me.body.device.name, 'Tezgâh tableti');
  assert.equal(me.body.shop.shortCode, `ekran-a-${run}`);

  counterB = (await req('POST', '/board/setup', { body: { email: B.ownerEmail, password: 'sahip12345', scope: 'BOARD_COUNTER', name: 'B tezgâh' } })).body.token;
  assert.equal((await req('GET', '/board', { token: 'dev_uydurma' })).status, 401);
});

// ───────────────────────── tezgâh ekranı ─────────────────────────

test('tezgâh: koltuktaki, sıra ve bitenler; tam isim, telefon ve butonlar', async () => {
  const r = await req('GET', '/board', { token: counter });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.staff.map((s: { name: string }) => s.name), ['Mehmet', 'Emre']);
  assert.equal(r.body.inChair.length, 1);
  assert.equal(r.body.inChair[0].customerName, 'Ahmet Yılmaz');
  assert.ok(r.body.inChair[0].estimatedEnd);
  assert.deepEqual(r.body.queue.map((q: { id: string }) => q.id), [A.appts.arrived, A.appts.waiting, A.appts.later]);
  const arrived = r.body.queue[0];
  assert.equal(arrived.phone, '+905550000103');
  assert.deepEqual(arrived.actions, { primary: 'START', secondary: ['NO_SHOW'] });
  assert.equal(typeof arrived.revision, 'number');
  assert.deepEqual(r.body.done.map((x: { id: string }) => x.id), [A.appts.done]);
});

// ───────────────────────── TV eşleştirme ─────────────────────────

test('TV: kod alır, tezgâhta kod girilince bağlanır; kod bir kez kullanılır', async () => {
  const start = await req('POST', '/board/pairing');
  assert.equal(start.status, 201);
  assert.match(start.body.code, /^\d{6}$/);
  tv = start.body.token;

  assert.equal((await req('GET', '/board/pairing', { token: tv })).body.status, 'PENDING');
  assert.equal((await req('GET', '/board', { token: tv })).status, 401, 'eşleşmeden önce ekran verisi yok');

  const wrongCode = start.body.code === '000000' ? '111111' : '000000';
  assert.equal((await req('POST', '/board/pairing/claim', { token: counter, body: { code: wrongCode } })).status, 404);
  const ok = await req('POST', '/board/pairing/claim', { token: counter, body: { code: `${start.body.code.slice(0, 3)} ${start.body.code.slice(3)}`, name: 'Salon TV' } });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.device.scope, 'BOARD_TV');

  assert.equal((await req('GET', '/board/pairing', { token: tv })).body.status, 'PAIRED');
  assert.equal((await req('POST', '/board/pairing/claim', { token: counterB, body: { code: start.body.code } })).status, 404, 'kod ikinci kez kullanılamaz');
  const me = await req('GET', '/board/me', { token: tv });
  assert.equal(me.body.device.name, 'Salon TV');
  assert.equal(me.body.scope, 'BOARD_TV');

  // TV, başka bir TV'yi eşleştiremez
  const other = await req('POST', '/board/pairing');
  assert.equal((await req('POST', '/board/pairing/claim', { token: tv, body: { code: other.body.code } })).status, 403);
});

test('TV: isimler maskeli, telefon, not ve revizyon gelmez; butonlar çalışmaz', async () => {
  const r = await req('GET', '/board', { token: tv });
  assert.equal(r.status, 200);
  assert.equal(r.body.inChair[0].customerName, 'Ahmet Y.');
  for (const row of [...r.body.inChair, ...r.body.queue]) {
    assert.equal(row.phone, undefined);
    assert.equal(row.note, undefined);
    assert.equal(row.revision, undefined);
    assert.equal(row.actions, undefined);
    assert.doesNotMatch(JSON.stringify(row), /Yılmaz|Demir|Kaya|Öztürk|\+90/);
  }
  assert.deepEqual(r.body.done, []);
  const patch = await req('PATCH', `/board/appointments/${A.appts.arrived}/status`, { token: tv, body: { action: 'START', revision: 0 } });
  assert.equal(patch.status, 403);
});

// ───────────────────────── butonlar ─────────────────────────

test('tezgâh: "İşleme Al" koltuk doluyken sorar; "tamamla ve başlat" ile ilerler; geri alınır', async () => {
  const board = (await req('GET', '/board', { token: counter })).body;
  const arrived = board.queue.find((q: { id: string }) => q.id === A.appts.arrived);

  const busy = await req('PATCH', `/board/appointments/${arrived.id}/status`, { token: counter, body: { action: 'START', revision: arrived.revision } });
  assert.equal(busy.status, 409);
  assert.equal(busy.body.error, 'ANOTHER_IN_PROGRESS');
  assert.equal(busy.body.current.customerName, 'Ahmet Yılmaz');

  const go = await req('PATCH', `/board/appointments/${arrived.id}/status`, { token: counter, body: { action: 'START', revision: arrived.revision, completeCurrent: true } });
  assert.equal(go.status, 200);
  assert.equal(go.body.status, 'IN_PROGRESS');
  const after1 = (await req('GET', '/board', { token: counter })).body;
  assert.equal(after1.inChair[0].customerName, 'Burak Demir');
  assert.ok(after1.done.some((x: { id: string }) => x.id === A.appts.chair));

  const log = await system.auditLog.findFirstOrThrow({ where: { entityId: arrived.id, action: 'appointment.status' }, orderBy: { createdAt: 'desc' } });
  assert.ok((log.data as { deviceId?: string }).deviceId, 'denetim kaydında hangi tabletten basıldığı var');

  const stale = await req('PATCH', `/board/appointments/${arrived.id}/status`, { token: counter, body: { action: 'COMPLETE', revision: arrived.revision } });
  assert.equal(stale.body.error, 'STALE_REVISION');
  const undo = await req('POST', `/board/appointments/${arrived.id}/undo`, { token: counter, body: { revision: go.body.revision } });
  assert.equal(undo.status, 200);
  assert.equal(undo.body.status, 'CHECKED_IN');
});

test('panel girişi yapan çalışan da tezgâh ekranını kullanabilir', async () => {
  const login = await req('POST', '/auth/login', { body: { email: A.staffEmail, password: 'calisan12345' } });
  const r = await req('GET', '/board', { token: login.body.token });
  assert.equal(r.status, 200);
  assert.equal(r.body.scope, 'BOARD_COUNTER');
});

test('başka dükkânın tableti bu dükkânın randevusuna dokunamaz', async () => {
  const r = await req('PATCH', `/board/appointments/${A.appts.waiting}/status`, { token: counterB, body: { action: 'CHECK_IN', revision: 0 } });
  assert.equal(r.status, 404);
  const still = await system.appointment.findUniqueOrThrow({ where: { id: A.appts.waiting } });
  assert.equal(still.status, 'BOOKED');
  const bBoard = (await req('GET', '/board', { token: counterB })).body;
  assert.ok(![...bBoard.queue, ...bBoard.inChair].some((x: { id: string }) => Object.values(A.appts).includes(x.id)));
});

// ───────────────────────── anlık güncelleme ─────────────────────────

/** SSE akışını okur; beklenen olay gelince ya da süre dolunca döner. */
async function nextEvents(token: string, trigger: () => Promise<unknown>, waitMs = 3000): Promise<string[]> {
  const ctrl = new AbortController();
  const res = await fetch(`${base}/board/stream`, { headers: { authorization: `Bearer ${token}` }, signal: ctrl.signal });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const events: string[] = [];
  let buf = '';
  let triggered = false;
  const deadline = Date.now() + waitMs;
  try {
    while (Date.now() < deadline) {
      const chunk = await Promise.race([reader.read(), new Promise<null>((r) => setTimeout(() => r(null), deadline - Date.now()))]);
      if (!chunk || chunk.done) break;
      buf += decoder.decode(chunk.value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const ev = /^event: (.+)$/m.exec(block)?.[1];
        if (ev) events.push(ev);
      }
      if (!triggered && events.includes('ready')) {
        triggered = true;
        await trigger();
      }
      if (events.includes('change')) break;
    }
  } finally {
    ctrl.abort();
  }
  return events;
}

test('anlık: tablette basılınca TV\'nin akışına hemen "change" gelir; başka dükkâna gelmez', async () => {
  const t0 = Date.now();
  const tvEvents = await nextEvents(tv, async () => {
    const row = (await req('GET', '/board', { token: counter })).body.queue.find((q: { id: string }) => q.id === A.appts.waiting);
    await req('PATCH', `/board/appointments/${row.id}/status`, { token: counter, body: { action: 'CHECK_IN', revision: row.revision } });
  });
  assert.deepEqual(tvEvents.slice(0, 2), ['ready', 'change']);
  assert.ok(Date.now() - t0 < 2000, `olay ${Date.now() - t0} ms içinde geldi`);

  const otherShop = await nextEvents(counterB, async () => {
    const row = (await req('GET', '/board', { token: counter })).body.queue.find((q: { id: string }) => q.id === A.appts.later);
    await req('PATCH', `/board/appointments/${row.id}/status`, { token: counter, body: { action: 'CHECK_IN', revision: row.revision } });
  }, 1200);
  assert.deepEqual(otherShop, ['ready'], 'B dükkânının ekranına A dükkânının olayı gitmez');
});

// ───────────────────────── cihaz yönetimi ─────────────────────────

test('bağlı ekranlar listelenir; kaldırılan TV ve bağlantısını kaldıran tablet artık giremez', async () => {
  const list = await req('GET', '/board/devices', { token: counter });
  assert.deepEqual(list.body.devices.map((x: { name: string; current: boolean }) => [x.name, x.current]), [['Tezgâh tableti', true], ['Salon TV', false]]);
  assert.equal((await req('GET', '/board/devices', { token: tv })).status, 403);

  const tvId = list.body.devices[1].id;
  assert.equal((await req('POST', `/board/devices/${tvId}/revoke`, { token: counterB })).status, 404, 'başka dükkânın ekranı kaldırılamaz');
  assert.equal((await req('POST', `/board/devices/${tvId}/revoke`, { token: counter })).status, 204);
  const gone = await req('GET', '/board', { token: tv });
  assert.equal(gone.status, 401);
  assert.equal(gone.body.error, 'DEVICE_NOT_PAIRED');

  assert.equal((await req('DELETE', '/board/me', { token: counter })).status, 204);
  assert.equal((await req('GET', '/board', { token: counter })).status, 401);
});

// ───────────────────────── kapıdan gelen, boş koltuğa al, koltuk ekle ─────────────────────────

test('tezgâh: kapıdan gelen müşteri boş koltuğa hemen alınır ya da sıraya eklenir; gelmiş müşteri boş koltuğa geçer; koltuk eklenir', async () => {
  const shop = await system.shop.create({
    data: { slug: `kapi-${run}`, shortCode: `kapi-${run}`, name: 'Kapı', subscription: { create: { status: 'TRIAL', trialEndsAt: new Date(Date.now() + 864e5) } } },
  });
  const ownerEmail = `sahip-kapi-${run}@ornek.test`;
  const now = Date.now();
  const f = await forShop(app, shop.id).run(async (tx) => {
    const owner = await tx.user.create({ data: { shopId: shop.id, email: ownerEmail, passwordHash: await hashPassword('sahip12345'), name: 'Mehmet', role: 'OWNER' } });
    const mehmet = await tx.staff.create({ data: { shopId: shop.id, name: 'Mehmet', userId: owner.id, sortOrder: 1 } });
    const emre = await tx.staff.create({ data: { shopId: shop.id, name: 'Emre', sortOrder: 2 } });
    const cut = await tx.service.create({ data: { shopId: shop.id, name: 'Saç kesimi', durationMin: 30, priceMinor: 40000 } });
    const dye = await tx.service.create({ data: { shopId: shop.id, name: 'Saç boyama', durationMin: 60, priceMinor: 90000 } });
    await tx.staffService.create({ data: { shopId: shop.id, staffId: mehmet.id, serviceId: dye.id } }); // boyamayı yalnızca Mehmet yapar
    const c = await tx.customer.create({ data: { shopId: shop.id, name: 'Muhammed Nergiz', phone: '+905363998189' } });
    const ali = await tx.customer.create({ data: { shopId: shop.id, name: 'Ali Kurt', phone: '+905363998190' } });
    const at = (min: number) => new Date(Math.floor(now / MIN) * MIN + min * MIN);
    // Mehmet'in koltuğu dolu; Muhammed Mehmet'i bekliyor (gelmiş); Emre'nin 45 dk sonra randevusu var
    await tx.appointment.create({ data: { shopId: shop.id, staffId: mehmet.id, serviceId: cut.id, customerId: ali.id, startsAt: at(-10), endsAt: at(20), status: 'IN_PROGRESS', startedAt: at(-10), serviceName: 'Saç kesimi', durationMin: 30, priceMinor: 40000 } });
    const waiting = await tx.appointment.create({ data: { shopId: shop.id, staffId: mehmet.id, serviceId: cut.id, customerId: c.id, startsAt: at(20), endsAt: at(50), status: 'CHECKED_IN', checkedInAt: at(-2), serviceName: 'Saç kesimi', durationMin: 30, priceMinor: 40000 } });
    await tx.notificationJob.create({ data: { shopId: shop.id, appointmentId: waiting.id, customerId: c.id, kind: 'REMINDER_1H', channel: 'SMS', runAt: at(5), dedupeKey: `${waiting.id}:REMINDER_1H:SMS` } });
    const later = await tx.appointment.create({ data: { shopId: shop.id, staffId: emre.id, serviceId: cut.id, customerId: ali.id, startsAt: at(45), endsAt: at(75), serviceName: 'Saç kesimi', durationMin: 30, priceMinor: 40000 } });
    return { mehmet: mehmet.id, emre: emre.id, cut: cut.id, dye: dye.id, waiting: waiting.id, later: later.id };
  });
  const tok = (await req('POST', '/board/setup', { body: { email: ownerEmail, password: 'sahip12345', scope: 'BOARD_COUNTER', name: 'Tezgâh' } })).body.token as string;
  const tvTok = (await req('POST', '/board/setup', { body: { email: ownerEmail, password: 'sahip12345', scope: 'BOARD_TV', name: 'TV' } })).body.token as string;

  // Tezgâh hizmetleri ve kimin verdiğini alır; TV almaz
  const board = await req('GET', '/board', { token: tok });
  const svc = (name: string) => board.body.services.find((s: { name: string }) => s.name === name);
  assert.equal(svc('Saç kesimi').staffIds, null, 'herkes');
  assert.deepEqual(svc('Saç boyama').staffIds, [f.mehmet]);
  assert.equal((await req('GET', '/board', { token: tvTok })).body.services, undefined);

  const walk = (body: Record<string, unknown>, token = tok) => req('POST', '/board/walk-ins', { token, body });
  // TV ekleyemez; Emre boyama yapmaz; Mehmet'in koltuğu dolu; hatalı telefon
  assert.equal((await walk({ name: 'Can', serviceId: f.cut, staffId: f.emre, start: 'now' }, tvTok)).status, 403);
  assert.equal((await walk({ name: 'Can Öz', serviceId: f.dye, staffId: f.emre, start: 'now' })).body.error, 'SERVICE_NOT_OFFERED');
  assert.equal((await walk({ name: 'Can Öz', serviceId: f.cut, staffId: f.mehmet, start: 'now' })).body.error, 'CHAIR_BUSY');
  assert.equal((await walk({ name: 'Can Öz', phone: '0212 111 22 33', serviceId: f.cut, staffId: f.emre, start: 'now' })).body.error, 'INVALID_PHONE');

  // Emre'nin koltuğu boş: telefonsuz kapıdan gelen hemen koltuğa (45 dk sonraki randevusuna yetişir)
  const now1 = await walk({ name: 'Can Öz', serviceId: f.cut, staffId: f.emre, start: 'now' });
  assert.equal(now1.status, 201, JSON.stringify(now1.body));
  assert.equal(now1.body.status, 'IN_PROGRESS');
  const a1 = await system.appointment.findUniqueOrThrow({ where: { id: now1.body.id }, include: { customer: true } });
  assert.deepEqual([a1.source, a1.customer.phone, a1.customer.name], ['WALK_IN', null, 'Can Öz']);
  assert.equal(await system.notificationJob.count({ where: { appointmentId: a1.id } }), 0, 'karşıdaki müşteriye mesaj gitmez');

  // Mehmet'in sırasına telefonlu kapıdan gelen: Muhammed'den sonraki ilk boşluğa, "geldi"
  const q = await walk({ name: 'Deniz Ak', phone: '0536 111 22 33', serviceId: f.cut, staffId: f.mehmet, start: 'queue' });
  assert.equal(q.status, 201);
  assert.equal(q.body.status, 'CHECKED_IN');
  const wait = await system.appointment.findUniqueOrThrow({ where: { id: f.waiting } });
  assert.ok(+new Date(q.body.startsAt) >= +wait.endsAt, 'Muhammed\'den sonra');
  // Aynı telefonla yeniden: aynı müşteri kaydı
  await walk({ name: 'Deniz Ak', phone: '+905361112233', serviceId: f.cut, staffId: f.mehmet, start: 'queue' });
  assert.equal(await system.customer.count({ where: { shopId: shop.id, phone: '+905361112233' } }), 1);

  // Emre'nin işi bitti; Muhammed (Mehmet'i bekliyor) Emre'nin boş koltuğuna geçer ve başlar
  // (gerçekte iş dakikalar sürer: başlangıcı geriye alınır)
  await system.appointment.update({ where: { id: now1.body.id }, data: { status: 'COMPLETED', completedAt: new Date(), startsAt: new Date(Date.now() - 20 * MIN), startedAt: new Date(Date.now() - 20 * MIN) } });
  const m = await system.appointment.findUniqueOrThrow({ where: { id: f.waiting } });
  assert.equal((await req('POST', `/board/appointments/${f.waiting}/move`, { token: tok, body: { staffId: f.emre, revision: m.revision + 5 } })).body.error, 'STALE_REVISION');
  const mv = await req('POST', `/board/appointments/${f.waiting}/move`, { token: tok, body: { staffId: f.emre, revision: m.revision } });
  assert.equal(mv.status, 200, JSON.stringify(mv.body));
  const moved = await system.appointment.findUniqueOrThrow({ where: { id: f.waiting } });
  assert.deepEqual([moved.staffId, moved.status], [f.emre, 'IN_PROGRESS']);
  assert.ok(Math.abs(+moved.startsAt - Date.now()) < 2 * MIN, 'şimdi başladı');
  assert.equal((await system.notificationJob.findFirstOrThrow({ where: { appointmentId: f.waiting } })).status, 'SKIPPED', 'hatırlatma durdu');
  // Emre artık dolu; bekleyen (gelmemiş) müşteri ya da kendi koltuğu geçirilemez
  const later = await system.appointment.findUniqueOrThrow({ where: { id: f.later } });
  assert.equal((await req('POST', `/board/appointments/${f.later}/move`, { token: tok, body: { staffId: f.mehmet, revision: later.revision } })).body.error, 'NOT_ARRIVED');

  // Koltuk ekle: plan sınırına kadar; yeni koltuk bütün hizmetleri verir ve tahtada görünür
  const chair = await req('POST', '/board/chairs', { token: tok, body: { name: 'Ali' } });
  assert.equal(chair.status, 201, JSON.stringify(chair.body));
  const after = await req('GET', '/board', { token: tok });
  assert.ok(after.body.staff.some((s: { id: string; name: string }) => s.id === chair.body.id && s.name === 'Ali'));
  const dyeNow = after.body.services.find((s: { name: string }) => s.name === 'Saç boyama');
  assert.deepEqual([...dyeNow.staffIds].sort(), [f.mehmet, chair.body.id].sort(), 'yeni koltuk boyamayı da yapar');
  assert.equal((await req('POST', '/board/chairs', { token: tvTok, body: { name: 'Veli' } })).status, 403);
  assert.equal((await req('POST', '/board/chairs', { token: tok, body: { name: 'A' } })).status, 400);
  // Ali'nin koltuğu boş: kapıdan gelen hemen alınır
  assert.equal((await walk({ name: 'Efe Sarı', serviceId: f.dye, staffId: chair.body.id, start: 'now' })).body.status, 'IN_PROGRESS');
});

test('tezgâh: hemen başlat bir sonraki randevuya taşıyorsa söylenir', async () => {
  const shop = await system.shop.create({
    data: { slug: `kapi2-${run}`, shortCode: `kapi2-${run}`, name: 'Kapı 2', subscription: { create: { status: 'TRIAL', trialEndsAt: new Date(Date.now() + 864e5) } } },
  });
  const ownerEmail = `sahip-kapi2-${run}@ornek.test`;
  const now = Math.floor(Date.now() / MIN) * MIN;
  const f = await forShop(app, shop.id).run(async (tx) => {
    const owner = await tx.user.create({ data: { shopId: shop.id, email: ownerEmail, passwordHash: await hashPassword('sahip12345'), name: 'Mehmet', role: 'OWNER' } });
    const mehmet = await tx.staff.create({ data: { shopId: shop.id, name: 'Mehmet', userId: owner.id } });
    const svc = await tx.service.create({ data: { shopId: shop.id, name: 'Saç kesimi', durationMin: 30, priceMinor: 40000 } });
    const c = await tx.customer.create({ data: { shopId: shop.id, name: 'Ayşe Kaya', phone: '+905363998191' } });
    await tx.appointment.create({ data: { shopId: shop.id, staffId: mehmet.id, serviceId: svc.id, customerId: c.id, startsAt: new Date(now + 15 * MIN), endsAt: new Date(now + 45 * MIN), serviceName: 'Saç kesimi', durationMin: 30, priceMinor: 40000 } });
    return { mehmet: mehmet.id, svc: svc.id };
  });
  const tok = (await req('POST', '/board/setup', { body: { email: ownerEmail, password: 'sahip12345', scope: 'BOARD_COUNTER', name: 'Tezgâh' } })).body.token as string;
  const r = await req('POST', '/board/walk-ins', { token: tok, body: { name: 'Can Öz', serviceId: f.svc, staffId: f.mehmet, start: 'now' } });
  assert.equal(r.status, 409);
  assert.deepEqual([r.body.error, r.body.customerName], ['OVERLAPS_BOOKING', 'Ayşe Kaya']);
  assert.ok(r.body.freeMin === 14 || r.body.freeMin === 15, 'Ayşe\'ye kalan dakika');
  // Sıraya eklenince Ayşe'den sonraya
  const q = await req('POST', '/board/walk-ins', { token: tok, body: { name: 'Can Öz', serviceId: f.svc, staffId: f.mehmet, start: 'queue' } });
  assert.equal(new Date(q.body.startsAt).toISOString(), new Date(now + 45 * MIN).toISOString(), JSON.stringify(q.body));
});

test('salon ekranı: Süper Admin\'in görünüm profilleri TV\'ye gelir (tezgâha gelmez); ekran boyutu kaydedilir ve listede görünür', async () => {
  const layout = [{ id: 'tek', name: 'Tek', maxWidth: null, chairs: 'grid2', scale: 110, queueWidth: 38, queueRows: 7, showQr: false }];
  // Önceki testte ekranların bağlantısı kaldırıldı: yeni tablet ve TV
  const setup = async (scope: string, name: string) => (await req('POST', '/board/setup', { body: { email: A.ownerEmail, password: 'sahip12345', scope, name } })).body.token as string;
  const counter = await setup('BOARD_COUNTER', 'Tezgâh 2');
  const tv = await setup('BOARD_TV', 'Salon TV 2');
  await system.platformSetting.upsert({ where: { id: 1 }, update: { boardLayout: layout }, create: { id: 1, phoneVerification: true, boardLayout: layout } });
  const r = await api.inject({ method: 'GET', url: '/board', headers: { authorization: `Bearer ${tv}`, 'x-screen': '1366x768' } });
  assert.deepEqual(JSON.parse(r.body).layout, layout);
  assert.equal((await req('GET', '/board', { token: counter })).body.layout, undefined, 'tezgâh tabletine görünüm gelmez');
  const devices = (await req('GET', '/board/devices', { token: counter })).body.devices as { scope: string; screen: string | null }[];
  assert.ok(devices.some((x) => x.scope === 'BOARD_TV' && x.screen === '1366x768'), 'TV boyutu listede');
  // Hatalı başlık yok sayılır
  await api.inject({ method: 'GET', url: '/board', headers: { authorization: `Bearer ${tv}`, 'x-screen': '<script>' } });
  const again = (await req('GET', '/board/devices', { token: counter })).body.devices as { scope: string; screen: string | null }[];
  assert.ok(again.some((x) => x.scope === 'BOARD_TV' && x.screen === '1366x768'));
  // Bozuk kayıt olursa varsayılan (alt alta) gelir
  await system.platformSetting.update({ where: { id: 1 }, data: { boardLayout: { bozuk: true } } });
  assert.ok((JSON.parse((await api.inject({ method: 'GET', url: '/board', headers: { authorization: `Bearer ${tv}` } })).body).layout as { chairs: string }[]).every((p) => p.chairs === 'list'));
  await system.platformSetting.update({ where: { id: 1 }, data: { boardLayout: null as never } });
});
