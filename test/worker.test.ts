// Bildirim işçisi gerçek PostgreSQL üzerinde: zamanlama, iptal, sessiz saat, yeniden deneme, kanal değiştirme,
// takılı işi kurtarma ve iki işçinin aynı işi almaması. Sağlayıcılar sahte; saat elle ilerletilir.
// Çalıştırma: npm run test:worker (APP_DATABASE_URL ve SYSTEM_DATABASE_URL test veritabanını göstermeli)
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '../generated/prisma/client';
import { pgAdapter } from '../src/pg'; // .env okumaz: testler yalnızca verilen test veritabanına bağlanır
import { addDays, localDateOf, localToUtc } from '../src/availability';
import { buildApp } from '../src/api/app';
import { Tokens } from '../src/api/auth';
import { bookAppointment, closeRange } from '../src/calendar.service';
import type { Outgoing, Provider } from '../src/notify/providers';
import { SendError } from '../src/notify/providers';
import { NotificationWorker } from '../src/notify/worker';
import { forShop } from '../src/tenant';

const appUrl = process.env.APP_DATABASE_URL;
const systemUrl = process.env.SYSTEM_DATABASE_URL;
if (!appUrl || !systemUrl) throw new Error('APP_DATABASE_URL ve SYSTEM_DATABASE_URL tanımlanmalı');
const app = new PrismaClient({ adapter: pgAdapter(appUrl) });
const system = new PrismaClient({ adapter: pgAdapter(systemUrl) });

const TZ = 'Europe/Istanbul';
const run = Date.now();
const MIN = 60_000;
const at = (date: string, hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(localToUtc(date, h * 60 + m, TZ));
};
const day = addDays(localDateOf(Date.now(), TZ), 3); // 3 gün sonra

/** Sahte sağlayıcı: gönderilenleri kaydeder; istenirse hata fırlatır. */
class Fake implements Provider {
  readonly channel: 'SMS' | 'WHATSAPP';
  readonly name = 'sahte';
  sent: Outgoing[] = [];
  failWith: SendError | null = null;
  delayMs = 0;
  constructor(channel: 'SMS' | 'WHATSAPP') {
    this.channel = channel;
  }
  async send(m: Outgoing) {
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    if (this.failWith) throw this.failWith;
    this.sent.push(m);
    return { providerRef: `ref-${this.sent.length}` };
  }
}

let sms: Fake;
let wa: Fake;
let shop = { id: '', slug: '', staff: '', service: '', customer: '', owner: '' };
const worker = (now: Date, providers: Partial<Record<'SMS' | 'WHATSAPP', Provider>> = { SMS: sms }) =>
  new NotificationWorker({ db: system, providers, publicUrl: 'https://oleumsrandevu.app/', now: () => now, log: () => {} });
const jobsOf = (appointmentId: string) => system.notificationJob.findMany({ where: { appointmentId }, orderBy: { runAt: 'asc' } });

async function book(hhmm: string, d = day) {
  const db = forShop(app, shop.id);
  return bookAppointment(db, { staffId: shop.staff, serviceId: shop.service, customerId: shop.customer, startsAt: at(d, hhmm), source: 'ONLINE' });
}

before(async () => {
  const s = await system.shop.create({
    data: { slug: `bildirim-${run}`, shortCode: `bildirim-${run}`, name: 'Berber Mehmet', notifyChannels: ['SMS'], subscription: { create: { status: 'TRIAL', trialEndsAt: new Date(Date.now() + 30 * 864e5) } } },
  });
  shop = await forShop(app, s.id).run(async (tx) => {
    const owner = await tx.user.create({ data: { shopId: s.id, email: `bildirim-${run}@ornek.test`, passwordHash: 'x', name: 'Mehmet', role: 'OWNER' } });
    const staff = await tx.staff.create({ data: { shopId: s.id, name: 'Mehmet', userId: owner.id } });
    const service = await tx.service.create({ data: { shopId: s.id, name: 'Saç kesimi', durationMin: 30, priceMinor: 40000 } });
    const customer = await tx.customer.create({ data: { shopId: s.id, name: 'Selim Arslan', phone: '+905321112233' } });
    for (let wd = 1; wd <= 7; wd++) {
      await tx.workingDay.create({ data: { shopId: s.id, weekday: wd, intervals: { create: [{ startMin: 6 * 60, endMin: 23 * 60 + 30 }] } } });
    }
    return { id: s.id, slug: s.slug, staff: staff.id, service: service.id, customer: customer.id, owner: owner.id };
  });
  // Başka testlerden kalan işler bu testin saatinde işlenmesin
  await system.notificationJob.updateMany({ where: { status: { in: ['PENDING', 'SENDING'] }, shopId: { not: shop.id } }, data: { status: 'SKIPPED', lastError: 'TEST_CLEANUP' } });
});

beforeEach(() => {
  sms = new Fake('SMS');
  wa = new Fake('WHATSAPP');
});

after(async () => {
  await Promise.all([app.$disconnect(), system.$disconnect()]);
});

test('randevu alınınca onay hemen, hatırlatmalar zamanında gider; bağlantı kısa ve çalışır', async () => {
  const a = await book('14:00');
  const jobs = await jobsOf(a.id);
  assert.deepEqual(jobs.map((j) => [j.kind, j.channel]), [['CONFIRMATION', 'SMS'], ['REMINDER_24H', 'SMS'], ['REMINDER_1H', 'SMS']], 'kanal başına değil, tür başına tek iş');

  const now = new Date();
  const r = await worker(now).tick();
  assert.equal(r.sent, 1);
  assert.equal(sms.sent.length, 1);
  const text = sms.sent[0].text;
  assert.equal(sms.sent[0].to, '+905321112233');
  assert.match(text, /^Berber Mehmet: Randevun alındı, .* 14:00\. Saç kesimi \(Mehmet\)\. Görmek ya da iptal etmek için: https:\/\/oleumsrandevu\.app\/r\/[\w-]{22}$/);
  const conf = (await jobsOf(a.id))[0];
  assert.equal(conf.status, 'SENT');
  assert.equal(conf.providerRef, 'ref-1');
  assert.equal(conf.lockedAt, null);

  // SMS'teki kısa bağlantı API'de randevuyu açar
  const api = await buildApp({ app, system, tokens: new Tokens('test-anahtari-en-az-otuz-iki-karakter-uzunlugunda'), sms: { async send() {} } });
  const short = text.split('/r/')[1];
  const view = await api.inject({ method: 'GET', url: `/public/appointments/${short}` });
  assert.equal(view.statusCode, 200);
  assert.equal(JSON.parse(view.body).id, a.id);
  assert.equal((await api.inject({ method: 'GET', url: '/public/appointments/olmayan' })).statusCode, 404);
  await api.close();

  // 24 saat önce: "yarın 14:00"
  sms.sent = [];
  const r24 = await worker(new Date(+at(day, '14:00') - 24 * 60 * MIN + MIN)).tick();
  assert.equal(r24.sent, 1);
  assert.match(sms.sent[0].text, /Hatırlatma, randevun yarın 14:00/);
  // 1 saat önce: "bugün 14:00"
  sms.sent = [];
  await worker(at(day, '13:01')).tick();
  assert.match(sms.sent[0].text, /Hatırlatma, randevun bugün 14:00/);
  assert.deepEqual((await jobsOf(a.id)).map((j) => j.status), ['SENT', 'SENT', 'SENT']);
});

test('iptal edilen ya da müşterisi gelmiş randevuya hatırlatma gitmez', async () => {
  const a = await book('15:00');
  await worker(new Date()).tick(); // onay
  await system.appointment.update({ where: { id: a.id }, data: { status: 'CANCELED', cancelReason: 'CUSTOMER' } }); // işleri atlamadan iptal
  sms.sent = [];
  await worker(new Date(+at(day, '15:00') - 24 * 60 * MIN + MIN)).tick();
  assert.equal(sms.sent.length, 0);
  const j24 = (await jobsOf(a.id)).find((j) => j.kind === 'REMINDER_24H')!;
  assert.equal(j24.status, 'SKIPPED');
  assert.equal(j24.lastError, 'APPOINTMENT_CANCELED');

  const b = await book('16:00');
  await worker(new Date()).tick();
  await system.appointment.update({ where: { id: b.id }, data: { status: 'CHECKED_IN' } });
  sms.sent = [];
  await worker(at(day, '15:01')).tick();
  assert.equal(sms.sent.filter((m) => m.text.includes('16:00')).length, 0);
  assert.equal((await jobsOf(b.id)).find((j) => j.kind === 'REMINDER_1H')!.lastError, 'APPOINTMENT_CHECKED_IN');
});

test('24 saatlik hatırlatma geceye düşerse sabah 08:00\'e ertelenir, deneme sayılmaz', async () => {
  const a = await book('23:00');
  await worker(new Date()).tick();
  const night = new Date(+at(day, '23:00') - 24 * 60 * MIN + MIN); // bir önceki gün 23:01
  const r = await worker(night).tick();
  assert.equal(r.deferred, 1);
  const j = (await jobsOf(a.id)).find((x) => x.kind === 'REMINDER_24H')!;
  assert.equal(j.status, 'PENDING');
  assert.equal(j.runAt.toISOString(), at(day, '08:00').toISOString());
  assert.equal(j.attempts, 0);
  sms.sent = [];
  await worker(at(day, '08:00')).tick();
  assert.match(sms.sent[0].text, /bugün 23:00/);
});

test('geçici hata: 1, 5, 15, 60 dk arayla yeniden dener; 5. denemede vazgeçer', async () => {
  const a = await book('12:00');
  sms.failWith = new SendError('NETGSM_100', 'Netgsm 100: sistem hatası', false);
  let now = new Date();
  const waits: number[] = [];
  for (let i = 0; i < 5; i++) {
    await worker(now).tick();
    const j = (await jobsOf(a.id))[0];
    if (i < 4) {
      assert.equal(j.status, 'PENDING');
      waits.push(Math.round((+j.runAt - +now) / MIN));
      now = j.runAt;
    } else {
      assert.equal(j.status, 'FAILED');
      assert.equal(j.attempts, 5);
      assert.match(j.lastError ?? '', /Netgsm 100/);
    }
  }
  assert.deepEqual(waits, [1, 5, 15, 60]);
});

test('kalıcı hata: WhatsApp\'ta olmayan numaraya mesaj SMS ile gider', async () => {
  await system.shop.update({ where: { id: shop.id }, data: { notifyChannels: ['WHATSAPP', 'SMS'] } });
  const a = await book('11:00');
  assert.equal((await jobsOf(a.id))[0].channel, 'WHATSAPP');
  wa.failWith = new SendError('WA_131026', 'WhatsApp 131026: Message undeliverable', true);
  const now = new Date();
  const w = worker(now, { SMS: sms, WHATSAPP: wa });
  await w.tick();
  await w.tick(); // kanal değiştirildi, hemen yeniden
  const j = (await jobsOf(a.id))[0];
  assert.equal(j.status, 'SENT');
  assert.equal(j.channel, 'SMS');
  assert.equal(j.attempts, 1, 'kanal değişimi deneme sayılmaz');
  assert.equal(sms.sent.length, 1);

  // WhatsApp çalışıyorsa SMS'e hiç düşmez
  const b = await book('11:30');
  wa.failWith = null;
  await worker(new Date(), { SMS: sms, WHATSAPP: wa }).tick(); // onay işi rezervasyon anında zamanı gelmiş olur
  assert.equal(wa.sent.length, 1);
  assert.equal(wa.sent[0].whatsapp.template, 'randevu_onay');
  assert.equal((await jobsOf(b.id))[0].channel, 'WHATSAPP');

  // WhatsApp sağlayıcısı kurulmamışsa doğrudan SMS
  const c = await book('12:30');
  await worker(new Date(), { SMS: sms }).tick();
  assert.equal((await jobsOf(c.id))[0].channel, 'SMS');
  assert.equal((await jobsOf(c.id))[0].status, 'SENT');
  await system.shop.update({ where: { id: shop.id }, data: { notifyChannels: ['SMS'] } });
});

test('dükkân kapatıp randevuyu iptal edince müşteriye haber gider', async () => {
  const a = await book('17:00');
  await worker(new Date()).tick();
  const r = await closeRange(forShop(app, shop.id), { staffId: null, start: at(day, '16:30'), end: at(day, '18:00'), policy: 'CANCEL_AND_NOTIFY', actorId: shop.owner });
  assert.equal(r.ok && r.canceled, 1);
  sms.sent = [];
  await worker(new Date()).tick();
  const msg = sms.sent.find((m) => m.text.includes('dükkân tarafından iptal'));
  assert.ok(msg, 'iptal mesajı gitti');
  assert.match(msg!.text, new RegExp(`17:00 randevun dükkân tarafından iptal edildi.*https://oleumsrandevu\\.app/${shop.slug}$`));
  const jobs = await jobsOf(a.id);
  assert.deepEqual(jobs.filter((j) => j.kind.startsWith('REMINDER')).map((j) => j.status), ['SKIPPED', 'SKIPPED']);
});

test('çöken işçinin aldığı iş 5 dakika sonra yeniden kuyruğa döner', async () => {
  const a = await book('10:00');
  const job = (await jobsOf(a.id))[0];
  const then = new Date();
  await system.notificationJob.update({ where: { id: job.id }, data: { status: 'SENDING', lockedAt: then, attempts: 1 } });
  assert.equal((await worker(new Date(+then + 60_000)).tick()).recovered, 0, '1 dakika sonra hâlâ işçide');
  const r = await worker(new Date(+then + 6 * MIN)).tick();
  assert.equal(r.recovered, 1);
  assert.equal((await jobsOf(a.id))[0].status, 'SENT');
});

test('iki işçi aynı anda çalışsa da her mesaj bir kez gider', async () => {
  const ids = [];
  for (const t of ['06:00', '06:30', '07:00', '07:30', '08:00', '08:30', '09:00', '09:30']) ids.push((await book(t, addDays(day, 1))).id);
  sms.delayMs = 20;
  const now = new Date();
  const [r1, r2] = await Promise.all([worker(now).tick(), worker(now).tick()]);
  assert.equal(r1.sent + r2.sent, 8);
  assert.ok(r1.sent > 0 || r2.sent > 0);
  assert.equal(sms.sent.length, 8);
  assert.equal(new Set(sms.sent.map((m) => m.text)).size, 8, 'aynı mesaj iki kez gitmedi');
  for (const id of ids) assert.equal((await jobsOf(id))[0].status, 'SENT');
});

test('telefonsuz müşteriye (tezgâhtan kapıdan gelen) SMS/WhatsApp gitmez, iş atlanır', async () => {
  const c = await forShop(app, shop.id).run((tx) => tx.customer.create({ data: { shopId: shop.id, name: 'Kapıdan Gelen', phone: null } }));
  const a = await bookAppointment(forShop(app, shop.id), { staffId: shop.staff, serviceId: shop.service, customerId: c.id, startsAt: at(day, '18:00'), source: 'MANUAL' });
  await worker(new Date()).tick();
  assert.equal(sms.sent.length, 0);
  const jobs = await jobsOf(a.id);
  assert.ok(jobs.length > 0);
  const confirm = jobs.find((j) => j.kind === 'CONFIRMATION');
  assert.equal(confirm?.status, 'SKIPPED');
  assert.equal(confirm?.lastError, 'NO_PHONE');
});
