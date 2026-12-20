// Berber panelindeki takvim ekranı: okuma, yerel saatle kapatma, çakışma penceresi, "Geri aç",
// haftalık gün ve müşteri sayfasının anlık akışı. Gerçek PostgreSQL üzerinde.
// Çalıştırma: npm run test:calendar (APP_DATABASE_URL ve SYSTEM_DATABASE_URL test veritabanını göstermeli)
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '../generated/prisma/client';
import { pgAdapter } from '../src/pg'; // .env okumaz: testler yalnızca verilen test veritabanına bağlanır
import { addDays, isoWeekday, localDateOf, localToUtc } from '../src/availability';
import { buildApp } from '../src/api/app';
import { Tokens, hashPassword } from '../src/api/auth';
import type { SmsSender } from '../src/api/otp';
import { RealtimeHub } from '../src/realtime';
import { forShop } from '../src/tenant';
import { bookAppointment } from '../src/calendar.service';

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
const today = localDateOf(Date.now(), TZ);
const monday = addDays(today, 8 - isoWeekday(today)); // gelecek haftanın pazartesisi
const iso = (date: string, hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(localToUtc(date, h * 60 + m, TZ)).toISOString();
};

let S = { id: '', slug: '', mehmet: '', emre: '', service: '', customer: '' };
let owner = '';
let worker = '';
let otherOwner = '';
let otherBlock = '';

async function req(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, opts: { body?: unknown; token?: string } = {}) {
  const r = await api.inject({ method, url, payload: opts.body as object | undefined, headers: opts.token ? { authorization: `Bearer ${opts.token}` } : {} });
  return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
}

async function makeShop(name: string) {
  const shop = await system.shop.create({
    data: { slug: `${name}-${run}`, shortCode: `${name}-${run}`, name, subscription: { create: { status: 'TRIAL', trialEndsAt: new Date(Date.now() + 30 * 864e5) } } },
  });
  const [oh, sh] = await Promise.all([hashPassword('sahip12345'), hashPassword('calisan12345')]);
  return forShop(app, shop.id).run(async (tx) => {
    const o = await tx.user.create({ data: { shopId: shop.id, email: `sahip-${name}-${run}@ornek.test`, passwordHash: oh, name: 'Mehmet', role: 'OWNER' } });
    const w = await tx.user.create({ data: { shopId: shop.id, email: `calisan-${name}-${run}@ornek.test`, passwordHash: sh, name: 'Emre', role: 'STAFF' } });
    const mehmet = await tx.staff.create({ data: { shopId: shop.id, name: 'Mehmet', userId: o.id, sortOrder: 1 } });
    const emre = await tx.staff.create({ data: { shopId: shop.id, name: 'Emre', userId: w.id, sortOrder: 2 } });
    const service = await tx.service.create({ data: { shopId: shop.id, name: 'Saç kesimi', durationMin: 30, priceMinor: 40000 } });
    const customer = await tx.customer.create({ data: { shopId: shop.id, name: 'Selim Arslan', phone: '+905550000201' } });
    // Pazartesi–Cumartesi 09:00–12:30 ve 13:30–19:00, Pazar kapalı; Emre her Pazartesi izinli
    for (let wd = 1; wd <= 7; wd++) {
      await tx.workingDay.create({
        data: { shopId: shop.id, weekday: wd, isOpen: wd !== 7, intervals: { create: [{ startMin: 540, endMin: 750 }, { startMin: 810, endMin: 1140 }] } },
      });
    }
    await tx.workingDay.create({ data: { shopId: shop.id, staffId: emre.id, weekday: 1, isOpen: false } });
    return { id: shop.id, slug: shop.slug, mehmet: mehmet.id, emre: emre.id, service: service.id, customer: customer.id, ownerEmail: o.email, staffEmail: w.email };
  });
}

before(async () => {
  // Bu testler müşteri oturumunu doğrulama koduyla açar: kod açık (Süper Admin → Sistem)
  await system.platformSetting.upsert({ where: { id: 1 }, update: { phoneVerification: true }, create: { id: 1, phoneVerification: true } });
  await realtime.start();
  api = await buildApp({ app, system, tokens, sms, realtime });
  base = await api.listen({ port: 0, host: '127.0.0.1' });
  const [a, b] = await Promise.all([makeShop('takvim-a'), makeShop('takvim-b')]);
  S = a;
  const login = async (email: string, password: string) => (await req('POST', '/auth/login', { body: { email, password } })).body.token as string;
  owner = await login(a.ownerEmail, 'sahip12345');
  worker = await login(a.staffEmail, 'calisan12345');
  otherOwner = await login(b.ownerEmail, 'sahip12345');
  // Gelecek pazartesi 14:30 Mehmet'te randevu
  await forShop(app, a.id).run((tx) =>
    tx.appointment.create({
      data: {
        shopId: a.id, staffId: a.mehmet, serviceId: a.service, customerId: a.customer, startsAt: iso(monday, '14:30'), endsAt: iso(monday, '15:00'),
        serviceName: 'Saç kesimi', durationMin: 30, priceMinor: 40000,
      },
    }),
  );
  otherBlock = (await req('POST', '/panel/time-blocks', { token: otherOwner, body: { date: monday, startMin: 600, endMin: 660 } })).body.id;
});

after(async () => {
  await api.close();
  await realtime.stop();
  await Promise.all([app.$disconnect(), system.$disconnect()]);
});

test('takvim: haftalık mesai, çalışanın izinli günü, günler ve randevular', async () => {
  const r = await req('GET', `/panel/calendar?from=${monday}&days=7`, { token: worker }); // çalışan da okuyabilir
  assert.equal(r.status, 200);
  assert.equal(r.body.shop.timezone, TZ);
  assert.equal(r.body.days.length, 7);
  assert.equal(r.body.days[0].date, monday);
  assert.equal(r.body.days[0].weekday, 1);
  assert.deepEqual(r.body.week.shop[0], { weekday: 1, state: 'OPEN', intervals: [{ startMin: 540, endMin: 750 }, { startMin: 810, endMin: 1140 }] });
  assert.equal(r.body.week.shop[6].state, 'CLOSED');
  assert.equal(r.body.week.staff[S.emre][0].state, 'CLOSED', 'Emre pazartesi izinli');
  assert.equal(r.body.week.staff[S.emre][1].state, 'INHERIT');
  assert.equal(r.body.week.staff[S.mehmet][0].state, 'INHERIT');
  assert.deepEqual(r.body.appointments.map((a: { customerName: string }) => a.customerName), ['Selim Arslan']);
  assert.deepEqual(r.body.blocks, [], 'başka dükkânın kapatması görünmez');

  const def = await req('GET', '/panel/calendar', { token: owner });
  assert.equal(def.body.days[0].weekday, 1, 'varsayılan: bu haftanın pazartesisi');
  assert.equal(def.body.days[0].date, addDays(today, 1 - isoWeekday(today)));
});

test('yerel saatle kapatma: çakışan randevu sorulur; "kalsın" ile kapanır, müşteri o saati görmez', async () => {
  const body = { date: monday, startMin: 14 * 60, endMin: 16 * 60, kind: 'EMERGENCY' };
  assert.equal((await req('POST', '/panel/time-blocks', { token: worker, body })).status, 403, 'çalışan kapatamaz');

  const ask = await req('POST', '/panel/time-blocks', { token: owner, body });
  assert.equal(ask.status, 409);
  assert.equal(ask.body.error, 'HAS_APPOINTMENTS');
  assert.deepEqual(
    ask.body.conflicts.map((c: { customerName: string; staffName: string; serviceName: string }) => [c.customerName, c.staffName, c.serviceName]),
    [['Selim Arslan', 'Mehmet', 'Saç kesimi']],
  );

  const ok = await req('POST', '/panel/time-blocks', { token: owner, body: { ...body, policy: 'KEEP' } });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.kept, 1);
  const cal = await req('GET', `/panel/calendar?from=${monday}&days=1`, { token: owner });
  const block = cal.body.blocks[0];
  assert.equal(block.startsAt, iso(monday, '14:00'), 'İstanbul 14:00 doğru ana çevrildi');
  assert.equal(block.endsAt, iso(monday, '16:00'));
  assert.equal(block.kind, 'EMERGENCY');
  assert.ok(cal.body.upcoming.some((b: { id: string }) => b.id === ok.body.id));

  const slots = await req('GET', `/public/shops/${S.slug}/slots?date=${monday}&serviceId=${S.service}&staffId=${S.mehmet}`);
  assert.ok(!slots.body.slots.some((x: string) => x >= iso(monday, '13:31') && x < iso(monday, '16:00')), '14:00–16:00 müşteriye kapalı');
  assert.ok(slots.body.slots.includes(iso(monday, '16:00')));
});

test('çok günlük izin: saat verilmezse tam gün, bitiş günü dahil', async () => {
  const start = addDays(monday, 2);
  const end = addDays(monday, 3);
  const r = await req('POST', '/panel/time-blocks', { token: owner, body: { date: start, endDate: end, staffId: S.emre, kind: 'HOLIDAY', reason: 'Yıllık izin' } });
  assert.equal(r.status, 201);
  const cal = await req('GET', `/panel/calendar?from=${monday}&days=7`, { token: owner });
  const b = cal.body.blocks.find((x: { id: string }) => x.id === r.body.id);
  assert.equal(b.allDay, true);
  assert.equal(b.startsAt, iso(start, '00:00'));
  assert.equal(b.endsAt, iso(addDays(end, 1), '00:00'));
  assert.equal(b.staffId, S.emre);
  assert.equal(b.reason, 'Yıllık izin');

  const bad = await req('POST', '/panel/time-blocks', { token: owner, body: { date: end, endDate: start } });
  assert.equal(bad.status, 400);
  const half = await req('POST', '/panel/time-blocks', { token: owner, body: { date: start, startMin: 600 } });
  assert.equal(half.status, 400, 'yalnızca başlangıç saati verilemez');
});

test('"Geri aç": kapatma kalkar, saat yeniden açılır; başka dükkânınki ve çalışan kaldıramaz', async () => {
  const cal = await req('GET', `/panel/calendar?from=${monday}&days=1`, { token: owner });
  const id = cal.body.blocks[0].id;
  assert.equal((await req('DELETE', `/panel/time-blocks/${id}`, { token: worker })).status, 403);
  assert.equal((await req('DELETE', `/panel/time-blocks/${otherBlock}`, { token: owner })).status, 404);
  assert.equal((await req('DELETE', `/panel/time-blocks/${id}`, { token: owner })).status, 204);
  assert.equal((await req('DELETE', `/panel/time-blocks/${id}`, { token: owner })).status, 404);
  const slots = await req('GET', `/public/shops/${S.slug}/slots?date=${monday}&serviceId=${S.service}&staffId=${S.mehmet}`);
  assert.ok(slots.body.slots.includes(iso(monday, '15:00')), 'kapatma kalkınca 15:00 yeniden boş');
  const log = await system.auditLog.findFirst({ where: { shopId: S.id, action: 'timeblock.delete', entityId: id } });
  assert.ok(log, 'kim geri açtı kaydı var');
});

test('haftalık gün: çakışmada randevu bilgisi isimlerle gelir; kapatılınca takvimde görünür', async () => {
  const ask = await req('PUT', '/panel/weekdays/1', { token: owner, body: { isOpen: false, staffId: S.mehmet } });
  assert.equal(ask.status, 409);
  assert.equal(ask.body.conflicts[0].customerName, 'Selim Arslan');
  const ok = await req('PUT', '/panel/weekdays/1', { token: owner, body: { isOpen: false, staffId: S.mehmet, policy: 'KEEP' } });
  assert.equal(ok.status, 200);
  const cal = await req('GET', `/panel/calendar?from=${monday}&days=1`, { token: owner });
  assert.equal(cal.body.week.staff[S.mehmet][0].state, 'CLOSED');
  await req('PUT', '/panel/weekdays/1', { token: owner, body: { isOpen: true, staffId: S.mehmet } });
  const back = await req('GET', `/panel/calendar?from=${monday}&days=1`, { token: owner });
  assert.equal(back.body.week.staff[S.mehmet][0].state, 'INHERIT', 'açınca yeniden dükkânı devralır');
});

/** SSE akışından ilk olayları okur. */
async function events(url: string, trigger: () => Promise<unknown>, waitMs = 3000) {
  const ctrl = new AbortController();
  const res = await fetch(`${base}${url}`, { signal: ctrl.signal });
  assert.equal(res.status, 200);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const got: string[] = [];
  let buf = '';
  let fired = false;
  const deadline = Date.now() + waitMs;
  try {
    while (Date.now() < deadline && !got.includes('change')) {
      const chunk = await Promise.race([reader.read(), new Promise<null>((r) => setTimeout(() => r(null), deadline - Date.now()))]);
      if (!chunk || chunk.done) break;
      buf += decoder.decode(chunk.value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const ev = /^event: (.+)$/m.exec(buf.slice(0, i))?.[1];
        buf = buf.slice(i + 2);
        if (ev) got.push(ev);
      }
      if (!fired && got.includes('ready')) {
        fired = true;
        await trigger();
      }
    }
  } finally {
    ctrl.abort();
  }
  return got;
}

test('müşteri sayfasının akışı: berber kapatınca hemen haber gelir; giriş gerekmez, ayrıntı gitmez', async () => {
  const t0 = Date.now();
  const got = await events(`/public/shops/${S.slug}/stream`, () =>
    req('POST', '/panel/time-blocks', { token: owner, body: { date: addDays(monday, 4), startMin: 600, endMin: 660, kind: 'BREAK' } }),
  );
  assert.deepEqual(got, ['ready', 'change']);
  assert.ok(Date.now() - t0 < 2000);
  assert.equal((await fetch(`${base}/public/shops/olmayan-${run}/stream`)).status, 404);
});

test('açılış / kapanış saatleri: haftalık saatler kaydedilir, müşteri yeni saatleri görür, dışında kalan randevu sorulur', async () => {
  const H = await makeShop('takvim-saat');
  const tok = (await req('POST', '/auth/login', { body: { email: H.ownerEmail, password: 'sahip12345' } })).body.token as string;
  const staffTok = (await req('POST', '/auth/login', { body: { email: H.staffEmail, password: 'calisan12345' } })).body.token as string;
  const tuesday = addDays(monday, 1);
  // Gelecek salı 18:30 randevu (eski saatlerin içinde: 13:30–19:00)
  const appt = await forShop(app, H.id).run((tx) =>
    tx.appointment.create({
      data: {
        shopId: H.id, staffId: H.mehmet, serviceId: H.service, customerId: H.customer, startsAt: iso(tuesday, '18:30'), endsAt: iso(tuesday, '19:00'),
        serviceName: 'Saç kesimi', durationMin: 30, priceMinor: 40000,
      },
    }),
  );
  const week = (open: (wd: number) => boolean, intervals: { startMin: number; endMin: number }[]) =>
    Array.from({ length: 7 }, (_, i) => ({ weekday: i + 1, isOpen: open(i + 1), intervals }));

  // Yalnızca dükkân sahibi; hatalı saatler reddedilir
  const tenToSix = week((wd) => wd !== 7, [{ startMin: 600, endMin: 1080 }]);
  assert.equal((await req('PUT', '/panel/hours', { token: staffTok, body: { days: tenToSix } })).status, 403);
  for (const bad of [
    [{ weekday: 1, isOpen: true, intervals: [{ startMin: 1080, endMin: 600 }] }],
    [{ weekday: 1, isOpen: true, intervals: [] }],
    [{ weekday: 1, isOpen: true, intervals: [{ startMin: 540, endMin: 780 }, { startMin: 720, endMin: 1140 }] }],
    [{ weekday: 1, isOpen: true, intervals: [{ startMin: 540, endMin: 600 }] }, { weekday: 1, isOpen: false, intervals: [] }],
    [{ weekday: 8, isOpen: true, intervals: [{ startMin: 540, endMin: 600 }] }],
  ]) {
    assert.equal((await req('PUT', '/panel/hours', { token: tok, body: { days: bad } })).status, 400, JSON.stringify(bad));
  }

  // 10:00–18:00: salı 18:30 randevusu dışarıda kalır → sorulur
  const ask = await req('PUT', '/panel/hours', { token: tok, body: { days: tenToSix } });
  assert.equal(ask.status, 409);
  assert.deepEqual(ask.body.conflicts.map((c: { id: string; customerName: string }) => [c.id, c.customerName]), [[appt.id, 'Selim Arslan']]);
  const cal0 = await req('GET', `/panel/calendar?from=${monday}&days=1`, { token: tok });
  assert.deepEqual(cal0.body.week.shop[0].intervals, [{ startMin: 540, endMin: 750 }, { startMin: 810, endMin: 1140 }], 'sorulunca hiçbir şey değişmedi');

  // "Kalsın": saatler değişir, randevu yerinde
  const kept = await req('PUT', '/panel/hours', { token: tok, body: { days: tenToSix, policy: 'KEEP' } });
  assert.deepEqual(kept.body, { changed: 7, canceled: 0, kept: 1 }, 'kapalı Pazar\'ın saklanan saati de güncellendi');
  const cal = await req('GET', `/panel/calendar?from=${monday}&days=1`, { token: tok });
  assert.deepEqual(cal.body.week.shop[0], { weekday: 1, state: 'OPEN', intervals: [{ startMin: 600, endMin: 1080 }] });
  assert.equal(cal.body.week.staff[H.emre][0].state, 'CLOSED', 'çalışanın kendi izni bozulmadı');
  const slots = await req('GET', `/public/shops/${H.slug}/slots?date=${monday}&serviceId=${H.service}&staffId=${H.mehmet}`);
  assert.equal(slots.body.slots[0], iso(monday, '10:00'), 'müşteri ilk saati 10:00 görür');
  assert.ok(slots.body.slots.every((x: string) => x < iso(monday, '17:31')), 'son randevu 17:30');
  assert.equal((await system.appointment.findUniqueOrThrow({ where: { id: appt.id } })).status, 'BOOKED');

  // Aynısını yeniden kaydetmek bir şey değiştirmez
  assert.deepEqual((await req('PUT', '/panel/hours', { token: tok, body: { days: tenToSix } })).body, { changed: 0, canceled: 0, kept: 0 });

  // Pazar aç (öğle arasıyla), salıyı kapat ve dışarıda kalan randevuyu iptal et: müşteriye haber gider
  const days = [
    { weekday: 2, isOpen: false, intervals: [{ startMin: 600, endMin: 1080 }] },
    { weekday: 7, isOpen: true, intervals: [{ startMin: 660, endMin: 780 }, { startMin: 840, endMin: 1020 }] },
  ];
  const cancel = await req('PUT', '/panel/hours', { token: tok, body: { days, policy: 'CANCEL_AND_NOTIFY' } });
  assert.deepEqual(cancel.body, { changed: 2, canceled: 1, kept: 0 });
  assert.equal((await system.appointment.findUniqueOrThrow({ where: { id: appt.id } })).status, 'CANCELED');
  assert.ok(await system.notificationJob.findFirst({ where: { appointmentId: appt.id, kind: 'CANCELED_BY_SHOP' } }), 'müşteriye iptal mesajı kuyrukta');
  const after = await req('GET', `/panel/calendar?from=${monday}&days=1`, { token: tok });
  assert.deepEqual(after.body.week.shop[1], { weekday: 2, state: 'CLOSED', intervals: [{ startMin: 600, endMin: 1080 }] }, 'kapalı günün saati saklanır');
  assert.deepEqual(after.body.week.shop[6].intervals, [{ startMin: 660, endMin: 780 }, { startMin: 840, endMin: 1020 }]);
  const log = await system.auditLog.findFirstOrThrow({ where: { shopId: H.id, action: 'hours.update' }, orderBy: { createdAt: 'desc' } });
  assert.deepEqual((log.data as { canceled: number }).canceled, 1);
});

test('gece yarısından sonra kapanış: Cumartesi 09:00–00:30, gece saatleri Cumartesiye sayılır', async () => {
  const H = await makeShop('takvim-gece');
  const tok = (await req('POST', '/auth/login', { body: { email: H.ownerEmail, password: 'sahip12345' } })).body.token as string;
  const sat = addDays(monday, 5);
  const sun = addDays(monday, 6);
  const put = (days: object[], policy?: string) => req('PUT', '/panel/hours', { token: tok, body: { days, ...(policy ? { policy } : {}) } });
  const satNight = { weekday: 6, isOpen: true, intervals: [{ startMin: 540, endMin: 1470 }] };

  // Sınırlar: kapanış en geç 06:00 (1800), açılış o günün içinde; gece mesaisi ertesi günün açılışına taşamaz
  assert.equal((await put([{ weekday: 6, isOpen: true, intervals: [{ startMin: 540, endMin: 1801 }] }])).status, 400);
  assert.equal((await put([{ weekday: 6, isOpen: true, intervals: [{ startMin: 1440, endMin: 1500 }] }])).status, 400);
  const clash = await put([satNight, { weekday: 7, isOpen: true, intervals: [{ startMin: 0, endMin: 600 }] }]);
  assert.equal(clash.status, 400);
  assert.match(clash.body.message, /Cumartesi gece mesaisi Pazar açılışıyla çakışıyor/);

  assert.deepEqual((await put([satNight])).body, { changed: 1, canceled: 0, kept: 0 });
  const cal = await req('GET', `/panel/calendar?from=${monday}&days=7`, { token: tok });
  assert.deepEqual(cal.body.week.shop[5].intervals, [{ startMin: 540, endMin: 1470 }]);

  // Müşteri Cumartesi listesinde gece yarısından sonrasını da görür (30 dk hizmet: son saat 00:00)
  const slots = async () => (await req('GET', `/public/shops/${H.slug}/slots?date=${sat}&serviceId=${H.service}&staffId=${H.mehmet}`)).body.slots as string[];
  const s1 = await slots();
  assert.equal(s1[s1.length - 1], iso(sun, '00:00'));
  assert.ok(s1.includes(iso(sat, '23:45')));
  const days = await req('GET', `/public/shops/${H.slug}/days?from=${sat}&count=2&serviceId=${H.service}&staffId=${H.mehmet}`);
  assert.equal(days.body.days[1].status, 'CLOSED', 'Pazar yine kapalı (gece saatleri Cumartesinin)');

  // Pazarın tüm gün kapatılması Cumartesi gecesini kesmez
  const sunBlock = await req('POST', '/panel/time-blocks', { token: tok, body: { date: sun, kind: 'HOLIDAY', policy: 'KEEP' } });
  assert.equal(sunBlock.status, 201, JSON.stringify(sunBlock.body));
  assert.equal((await slots()).at(-1), iso(sun, '00:00'));
  assert.equal((await req('DELETE', `/panel/time-blocks/${sunBlock.body.id}`, { token: tok })).status, 204);

  // Pazar 00:00 randevusu alınabilir (önceki günün mesaisinden)
  const appt = await bookAppointment(forShop(app, H.id), { staffId: H.mehmet, serviceId: H.service, customerId: H.customer, startsAt: new Date(iso(sun, '00:00')) });
  const apptId = appt.id;

  // Panelin gün listesi: Cumartesiye sayılır, Pazara değil
  const listSat = await req('GET', `/panel/appointments?date=${sat}`, { token: tok });
  assert.ok(listSat.body.appointments.some((a: { id: string }) => a.id === apptId));
  const listSun = await req('GET', `/panel/appointments?date=${sun}`, { token: tok });
  assert.ok(!listSun.body.appointments.some((a: { id: string }) => a.id === apptId));
  // Takvim haftanın son gününün gecesini de getirir
  const cal2 = await req('GET', `/panel/calendar?from=${addDays(monday, -1)}&days=7`, { token: tok });
  assert.ok(cal2.body.appointments.some((a: { id: string }) => a.id === apptId), 'Cumartesi son gün olsa da gece randevusu gelir');

  // Cumartesiyi 23:00'te kapatmak, Cumartesi kapatmak ya da Cumartesi tüm gün kapatmak bu randevuyu sorar
  const shorter = await put([{ weekday: 6, isOpen: true, intervals: [{ startMin: 540, endMin: 1380 }] }]);
  assert.equal(shorter.status, 409);
  assert.deepEqual(shorter.body.conflicts.map((c: { id: string }) => c.id), [apptId]);
  const closeSat = await req('PUT', '/panel/weekdays/6', { token: tok, body: { isOpen: false, policy: 'REJECT' } });
  assert.equal(closeSat.status, 409);
  assert.deepEqual(closeSat.body.conflicts.map((c: { id: string }) => c.id), [apptId]);
  const satBlock = await req('POST', '/panel/time-blocks', { token: tok, body: { date: sat, kind: 'HOLIDAY' } });
  assert.equal(satBlock.status, 409);
  assert.ok(satBlock.body.conflicts.some((c: { id: string }) => c.id === apptId), 'tüm gün kapatma gecesini de kapsar');
  // "Kalsın" ile kapatınca Cumartesinin gece saatleri de kapanır
  assert.equal((await req('POST', '/panel/time-blocks', { token: tok, body: { date: sat, kind: 'HOLIDAY', policy: 'KEEP' } })).status, 201);
  assert.deepEqual(await slots(), []);
  // Pazarın kendi saatleri değişince (Cumartesi gecesine dokunmadan) bu randevu sorulmaz
  assert.equal((await put([{ weekday: 7, isOpen: true, intervals: [{ startMin: 600, endMin: 1080 }] }])).status, 200);
});
