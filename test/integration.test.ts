// Uçtan uca: gerçek PostgreSQL + Prisma 7 istemcisi + servisler + RLS.
//
// Veritabanı önce migration'larla (001 ve 002 dahil) kurulmuş, prisma/raw/roles.sql çalıştırılmış olmalı.
// Çalıştırma (PowerShell):
//   $env:APP_DATABASE_URL="postgresql://berber_app:...@localhost:5432/berber_test"
//   $env:SYSTEM_DATABASE_URL="postgresql://berber_system:...@localhost:5432/berber_test"
//   npm run test:e2e
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { PrismaClient } from '../generated/prisma/client';
import { pgAdapter } from '../src/pg'; // .env okumaz: testler yalnızca verilen test veritabanına bağlanır
import { addDays, isoWeekday, localDateOf, localToUtc } from '../src/availability';
import { SlotUnavailableError, bookAppointment, closeRange, getSlots, publish, reopenRangeTx, setWeekdayOpen } from '../src/calendar.service';
import { AnotherInProgressError, StaleRevisionError, changeStatus, undoStatus } from '../src/queue.service';
import { TenantError, forShop, resolveShopBySlug } from '../src/tenant';
import type { TenantDb } from '../src/tenant';

const appUrl = process.env.APP_DATABASE_URL;
const systemUrl = process.env.SYSTEM_DATABASE_URL;
if (!appUrl || !systemUrl) throw new Error('APP_DATABASE_URL ve SYSTEM_DATABASE_URL tanımlanmalı');

const app = new PrismaClient({ adapter: pgAdapter(appUrl) }); // berber_app: RLS'e tabi
const system = new PrismaClient({ adapter: pgAdapter(systemUrl) }); // berber_system: BYPASSRLS

const TZ = 'Europe/Istanbul';
const today = localDateOf(Date.now(), TZ);
const D = addDays(today, 7); // bir hafta sonrası: "şimdi + 30 dk" kuralına takılmaz
const D2 = addDays(today, 8);
const at = (date: string, hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(localToUtc(date, h * 60 + m, TZ));
};
const hhmm = (iso: string) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
const run = Date.now();
// RLS ihlali: PostgreSQL hata kodu 42501. Mesaj sunucunun diline göre değişir (Türkçe kurulumda Türkçe gelir), kod değişmez.
const RLS_IHLALI = /42501/;

let db: TenantDb; // A dükkânı
let dbB: TenantDb; // B dükkânı
let staffId = '';
let serviceId = '';
let customerId = '';
let ownerId = '';
let shopBSlug = '';
const events: { shopId: string; type: string }[] = [];
let listener: pg.Client;

const slots = async (date = D) => (await getSlots(db, { staffId, serviceId, date })).map(hhmm);
const book = (date: string, time: string) => bookAppointment(db, { staffId, serviceId, customerId, startsAt: at(date, time) });

/** Süper Admin dükkân açar (berber_system); dükkânın içeriğini dükkân sahibi kendi bağlamında doldurur (berber_app). */
async function openShop(name: string) {
  const shop = await system.shop.create({ data: { slug: `${name}-${run}`, shortCode: `${name}-${run}`, name, bookingLeadMin: 30 } });
  const tenant = forShop(app, shop.id);
  const ids = await tenant.run(async (tx) => {
    const owner = await tx.user.create({ data: { shopId: shop.id, email: `${name}-${run}@ornek.test`, passwordHash: 'x', name, role: 'OWNER' } });
    const staff = await tx.staff.create({ data: { shopId: shop.id, name: 'Mehmet' } });
    const service = await tx.service.create({ data: { shopId: shop.id, name: 'Saç kesimi', durationMin: 30, priceMinor: 30000 } });
    const customer = await tx.customer.create({ data: { shopId: shop.id, name: 'Ahmet Yılmaz', phone: '+905550000001' } });
    for (let weekday = 1; weekday <= 7; weekday++) {
      await tx.workingDay.create({ data: { shopId: shop.id, weekday, intervals: { create: [{ startMin: 540, endMin: 1140 }] } } });
    }
    return { ownerId: owner.id, staffId: staff.id, serviceId: service.id, customerId: customer.id };
  });
  return { shop, tenant, ...ids };
}

before(async () => {
  listener = new pg.Client({ connectionString: appUrl });
  await listener.connect();
  listener.on('notification', (n) => events.push(JSON.parse(n.payload!)));
  await listener.query('LISTEN realtime');

  const a = await openShop('berber-a');
  db = a.tenant;
  ({ ownerId, staffId, serviceId, customerId } = a);
  const b = await openShop('berber-b');
  dbB = b.tenant;
  shopBSlug = b.shop.slug;
});

after(async () => {
  await listener.end();
  await app.$disconnect();
  await system.$disconnect();
});

// ───────────────────────── takvim ve randevu (kiracı bağlamında) ─────────────────────────

test('boş gün: 09:00–18:30 arası 15 dakikada bir, 39 saat', async () => {
  const s = await slots();
  assert.equal(s.length, 39);
  assert.equal(s[0], '09:00');
  assert.equal(s.at(-1), '18:30');
});

test('randevu: saat listeden düşer, 3 bildirim kuyruğa girer, olay yayınlanır', async () => {
  const before = events.length;
  const a = await book(D, '10:00');
  const s = await slots();
  assert.equal(s.length, 36);
  for (const t of ['09:45', '10:00', '10:15']) assert.ok(!s.includes(t), t);
  const jobs = await db.run((tx) => tx.notificationJob.findMany({ where: { appointmentId: a.id }, orderBy: { runAt: 'asc' } }));
  assert.deepEqual(jobs.map((j) => j.kind), ['CONFIRMATION', 'REMINDER_24H', 'REMINDER_1H']);
  assert.equal(+jobs[2].runAt, +at(D, '09:00'));
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(events.slice(before).some((e) => e.type === 'availability.changed' && e.shopId === db.shopId));
});

test('aynı saate aynı anda iki istek: biri kazanır, diğeri SLOT_UNAVAILABLE', async () => {
  const results = await Promise.allSettled([book(D, '11:00'), book(D, '11:00')]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
  assert.ok(rejected.reason instanceof SlotUnavailableError);
});

test('geri alınan transaction olay yayınlamaz', async () => {
  const before = events.length;
  await assert.rejects(
    db.run(async (tx) => {
      await publish(tx, db.shopId, { type: 'should.not.arrive' });
      throw new Error('rollback');
    }),
  );
  await new Promise((r) => setTimeout(r, 150));
  assert.ok(!events.slice(before).some((e) => e.type === 'should.not.arrive'));
});

test('saat aralığı kapatma: 14:00–16:00 müşteriden anında gizlenir', async () => {
  const res = await closeRange(db, { staffId: null, start: at(D, '14:00'), end: at(D, '16:00'), kind: 'EMERGENCY', policy: 'REJECT', actorId: ownerId });
  assert.equal(res.ok, true);
  const s = await slots();
  assert.ok(s.includes('13:30') && !s.includes('13:45') && !s.includes('15:45') && s.includes('16:00'));
});

test('randevulu aralığı kapatma: önce liste, sonra "kalsın" ya da "iptal et ve haber ver"', async () => {
  const range = { staffId: null, start: at(D, '09:30'), end: at(D, '10:30'), actorId: ownerId };
  const first = await closeRange(db, { ...range, policy: 'REJECT' });
  assert.equal(first.ok, false);
  assert.equal(!first.ok && first.conflicts.length, 1);

  const kept = await closeRange(db, { ...range, policy: 'KEEP' });
  assert.equal(kept.ok && kept.kept, 1);

  await reopenRangeTx(db, range);
  const canceled = await closeRange(db, { ...range, policy: 'CANCEL_AND_NOTIFY' });
  assert.equal(canceled.ok && canceled.canceled, 1);
  const appt = await db.run((tx) => tx.appointment.findFirstOrThrow({ where: { startsAt: at(D, '10:00') } }));
  assert.equal(appt.status, 'CANCELED');
  const jobs = await db.run((tx) => tx.notificationJob.findMany({ where: { appointmentId: appt.id } }));
  assert.ok(jobs.some((j) => j.kind === 'CANCELED_BY_SHOP' && j.status === 'PENDING'));
  assert.ok(jobs.filter((j) => j.kind !== 'CANCELED_BY_SHOP').every((j) => j.status === 'SKIPPED'));
});

test('haftalık gün kapatma: önce sorar; kapatınca gün boşalır, açınca saatler geri gelir', async () => {
  const weekday = isoWeekday(D);
  const ask = await setWeekdayOpen(db, { staffId: null, weekday, isOpen: false, policy: 'REJECT', actorId: ownerId });
  assert.equal(ask.ok, false);
  await setWeekdayOpen(db, { staffId: null, weekday, isOpen: false, policy: 'KEEP', actorId: ownerId });
  assert.deepEqual(await slots(), []);
  await setWeekdayOpen(db, { staffId: null, weekday, isOpen: true, policy: 'REJECT', actorId: ownerId });
  assert.ok((await slots()).includes('09:00'));
});

test('tam gün kapalıyken 12:00–14:00 yeniden açılır', async () => {
  await closeRange(db, { staffId: null, start: at(D2, '00:00'), end: at(addDays(D2, 1), '00:00'), allDay: true, kind: 'HOLIDAY', policy: 'REJECT', actorId: ownerId });
  assert.deepEqual(await slots(D2), []);
  const r = await reopenRangeTx(db, { staffId: null, start: at(D2, '12:00'), end: at(D2, '14:00'), actorId: ownerId });
  assert.deepEqual(r, { removed: 1, created: 2 });
  assert.deepEqual(await slots(D2), ['12:00', '12:15', '12:30', '12:45', '13:00', '13:15', '13:30']);
});

test('canlı ekran: geldi → işleme al → çakışan dokunuş → sıradakini başlat → geri al', async () => {
  const a = await db.run((tx) => tx.appointment.findFirstOrThrow({ where: { startsAt: at(D, '11:00') } }));
  const b = await book(D, '12:00');
  const r1 = await changeStatus(db, { appointmentId: a.id, action: 'CHECK_IN', revision: a.revision, actorId: ownerId });
  await assert.rejects(changeStatus(db, { appointmentId: a.id, action: 'START', revision: a.revision, actorId: ownerId }), StaleRevisionError);
  await changeStatus(db, { appointmentId: a.id, action: 'START', revision: r1.revision, actorId: ownerId });
  await assert.rejects(changeStatus(db, { appointmentId: b.id, action: 'START', revision: b.revision, actorId: ownerId }), AnotherInProgressError);
  const r3 = await changeStatus(db, { appointmentId: b.id, action: 'START', revision: b.revision, actorId: ownerId, completeCurrent: true });
  assert.equal((await db.run((tx) => tx.appointment.findUniqueOrThrow({ where: { id: a.id } }))).status, 'COMPLETED');
  const back = await undoStatus(db, { appointmentId: b.id, revision: r3.revision, actorId: ownerId });
  assert.equal(back.status, 'BOOKED');
});

// ───────────────────────── RLS: kiracı yalıtımı ─────────────────────────

test('RLS: kiracı bağlamı olmadan uygulama hiçbir kiracı satırı görmez', async () => {
  const total = await system.appointment.count({ where: { shopId: db.shopId } });
  assert.ok(total > 0);
  assert.equal(await app.appointment.count(), 0);
  assert.deepEqual(await app.customer.findMany(), []);
  assert.equal(await app.user.count(), 0);
});

test('RLS: kiracı bağlamı olmadan yazılamaz', async () => {
  await assert.rejects(app.customer.create({ data: { shopId: db.shopId, name: 'Sızma', phone: '+905550000099' } }), RLS_IHLALI);
});

test('RLS: A dükkânı B dükkânının satırlarını göremez ve değiştiremez', async () => {
  const aCount = await system.customer.count({ where: { shopId: db.shopId } });
  await db.run(async (tx) => {
    assert.deepEqual(await tx.customer.findMany({ where: { shopId: dbB.shopId } }), []);
    assert.equal(await tx.customer.count(), aCount);
    const upd = await tx.customer.updateMany({ where: { shopId: dbB.shopId }, data: { name: 'Değişti' } });
    assert.equal(upd.count, 0);
    const del = await tx.workingDay.deleteMany({ where: { shopId: dbB.shopId } });
    assert.equal(del.count, 0);
  });
  assert.equal(await system.customer.count({ where: { shopId: dbB.shopId, name: 'Değişti' } }), 0);
  assert.equal(await system.workingDay.count({ where: { shopId: dbB.shopId } }), 7);
});

test('RLS: A bağlamında B adına kayıt yazılamaz', async () => {
  await assert.rejects(
    db.run((tx) => tx.customer.create({ data: { shopId: dbB.shopId, name: 'Sahte', phone: '+905550000098' } })),
    RLS_IHLALI,
  );
});

test('RLS: dükkân kaydı herkese okunur, yalnızca kendi dükkânı güncellenir', async () => {
  await db.run(async (tx) => {
    assert.equal((await tx.shop.findMany({ where: { id: { in: [db.shopId, dbB.shopId] } } })).length, 2);
    assert.equal((await tx.shop.updateMany({ where: { id: dbB.shopId }, data: { name: 'Ele geçirildi' } })).count, 0);
    assert.equal((await tx.shop.updateMany({ where: { id: db.shopId }, data: { phone: '+902120000000' } })).count, 1);
  });
  await assert.rejects(app.shop.create({ data: { slug: `izinsiz-${run}`, shortCode: `X${run}`, name: 'İzinsiz' } }), RLS_IHLALI);
});

test('RLS: bağlam transaction bitince silinir; paralel işlemler birbirine karışmaz', async () => {
  const [aSeen, bSeen] = await Promise.all([
    db.run(async (tx) => { await new Promise((r) => setTimeout(r, 50)); return tx.appointment.count(); }),
    dbB.run(async (tx) => tx.appointment.count()),
  ]);
  assert.equal(aSeen, await system.appointment.count({ where: { shopId: db.shopId } }));
  assert.equal(bSeen, 0);
  assert.equal(await app.appointment.count(), 0);
});

test('RLS: B dükkânının servisleri A dükkânının randevusuna dokunamaz', async () => {
  const a = await db.run((tx) => tx.appointment.findFirstOrThrow({ where: { status: 'BOOKED' } }));
  await assert.rejects(changeStatus(dbB, { appointmentId: a.id, action: 'CHECK_IN', revision: a.revision, actorId: null }));
  assert.equal((await system.appointment.findUniqueOrThrow({ where: { id: a.id } })).status, 'BOOKED');
});

test('kiracı yardımcıları: geçersiz kimlik reddedilir, slug bağlamsız çözülür', async () => {
  assert.throws(() => forShop(app, "x' OR 1=1 --"), TenantError);
  const found = await resolveShopBySlug(app, shopBSlug.toUpperCase());
  assert.deepEqual(found, { shopId: dbB.shopId, slug: shopBSlug, redirect: false });
  assert.equal(await resolveShopBySlug(app, 'olmayan-dukkan'), null);
});
