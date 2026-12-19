// Berber paneli: hizmetler, fiyatlar, çalışanlar, panel girişi ve geçici şifre. Gerçek PostgreSQL üzerinde.
// Çalıştırma: npm run test:catalog (APP_DATABASE_URL ve SYSTEM_DATABASE_URL test veritabanını göstermeli)
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '../generated/prisma/client';
import { pgAdapter } from '../src/pg'; // .env okumaz: testler yalnızca verilen test veritabanına bağlanır
import { addDays, isoWeekday, localDateOf, localToUtc } from '../src/availability';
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
const tuesday = addDays(today, ((9 - isoWeekday(today)) % 7) + 7); // en az bir hafta sonraki salı
const at = (date: string, min: number) => new Date(localToUtc(date, min, TZ));

async function req(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, opts: { body?: unknown; token?: string } = {}) {
  const r = await api.inject({ method, url, payload: opts.body as object | undefined, headers: opts.token ? { authorization: `Bearer ${opts.token}` } : {} });
  return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
}
const login = async (email: string, password: string) => (await req('POST', '/auth/login', { body: { email, password } })).body?.token as string;

/** Süper Admin'in açtığı gibi bir dükkân: sahip geçici şifreyle, sahibi çalışan olarak, hizmet yok. Plan en fazla 2 çalışan. */
async function newShop(tag: string, maxStaff = 2) {
  const plan = await system.plan.create({ data: { code: `k-${tag}-${run}`, name: 'İkili', priceMinor: 50_000, maxStaff } });
  const shop = await system.shop.create({
    data: {
      slug: `katalog-${tag}-${run}`,
      shortCode: `K${tag}${run}`.slice(0, 20),
      name: `Katalog ${tag}`,
      subscription: { create: { status: 'TRIAL', trialEndsAt: new Date(Date.now() + 14 * 864e5), planId: plan.id } },
    },
  });
  const email = `sahip-${tag}-${run}@ornek.test`;
  const ownerStaff = await forShop(app, shop.id).run(async (tx) => {
    const o = await tx.user.create({ data: { shopId: shop.id, email, passwordHash: await hashPassword('gecici-1234'), passwordTemporary: true, name: 'Ayşe Kaya', role: 'OWNER' } });
    for (let wd = 1; wd <= 7; wd++) {
      await tx.workingDay.create({ data: { shopId: shop.id, weekday: wd, isOpen: wd !== 7, intervals: { create: [{ startMin: 540, endMin: 1140 }] } } });
    }
    return tx.staff.create({ data: { shopId: shop.id, name: 'Ayşe', userId: o.id, sortOrder: 1 } });
  });
  return { id: shop.id, slug: shop.slug, email, ownerStaff: ownerStaff.id };
}

let A: Awaited<ReturnType<typeof newShop>>;
let B: Awaited<ReturnType<typeof newShop>>;
let owner = '';
let otherOwner = '';
const svc = { sac: '', sakal: '', fon: '' };
let emre = '';

before(async () => {
  // Bu testler müşteri oturumunu doğrulama koduyla açar: kod açık (Süper Admin → Sistem)
  await system.platformSetting.upsert({ where: { id: 1 }, update: { phoneVerification: true }, create: { id: 1, phoneVerification: true } });
  await realtime.start();
  api = await buildApp({ app, system, tokens, sms, realtime });
  [A, B] = await Promise.all([newShop('a'), newShop('b')]);
});

after(async () => {
  await api.close();
  await realtime.stop();
  await Promise.all([app.$disconnect(), system.$disconnect()]);
});

test('Geçici şifre: ilk girişte yalnızca kendi şifresini belirleyebilir', async () => {
  const t = await login(A.email, 'gecici-1234');
  const me = await req('GET', '/panel/me', { token: t });
  assert.equal(me.body.user.mustChangePassword, true);
  assert.deepEqual(me.body.setup, { services: 0, bookableServices: 0, staff: 1 });
  assert.equal((await req('GET', '/panel/catalog', { token: t })).body.error, 'PASSWORD_CHANGE_REQUIRED');
  assert.equal((await req('GET', '/panel/calendar', { token: t })).body.error, 'PASSWORD_CHANGE_REQUIRED');

  const pw = (body: object) => req('POST', '/panel/me/password', { token: t, body });
  assert.equal((await pw({ currentPassword: 'yanlis', newPassword: 'yeni-sifre-1' })).body.error, 'WRONG_PASSWORD');
  assert.equal((await pw({ currentPassword: 'gecici-1234', newPassword: 'kisa' })).body.error, 'WEAK_PASSWORD');
  assert.equal((await pw({ currentPassword: 'gecici-1234', newPassword: 'gecici-1234' })).body.error, 'SAME_PASSWORD');
  assert.equal((await pw({ currentPassword: 'gecici-1234', newPassword: 'ayse-yeni-sifre' })).status, 204);

  assert.equal((await req('GET', '/panel/catalog', { token: t })).status, 200, 'aynı oturum artık açık');
  assert.equal((await req('GET', '/panel/me', { token: t })).body.user.mustChangePassword, false);
  assert.equal(await login(A.email, 'gecici-1234'), undefined, 'eski şifre geçmez');
  owner = await login(A.email, 'ayse-yeni-sifre');
  assert.ok(owner);

  // B dükkânının sahibi de şifresini değiştirsin (sonraki testler için)
  const tb = await login(B.email, 'gecici-1234');
  await req('POST', '/panel/me/password', { token: tb, body: { currentPassword: 'gecici-1234', newPassword: 'b-sahibi-sifre' } });
  otherOwner = tb;
});

test('Hizmetler: ekle, aynı ad reddedilir, sırala, fiyat değiştir, sil ya da satıştan kaldır', async () => {
  const events: RealtimeEvent[] = [];
  const off = realtime.subscribe(A.id, (e) => events.push(e));
  const add = (body: object) => req('POST', '/panel/services', { token: owner, body });
  const r1 = await add({ name: 'Saç kesimi', durationMin: 30, priceMinor: 40_000 });
  assert.equal(r1.status, 201, JSON.stringify(r1.body));
  svc.sac = r1.body.id;
  svc.sakal = (await add({ name: 'Sakal', durationMin: 20, priceMinor: 25_000 })).body.id;
  svc.fon = (await add({ name: 'Yıkama ve fön', durationMin: 15, priceMinor: 15_000 })).body.id;
  assert.equal((await add({ name: '  SAÇ KESİMİ ', durationMin: 30, priceMinor: 1 })).body.error, 'SERVICE_NAME_TAKEN', 'büyük/küçük harf ve boşluk farkı sayılmaz');
  assert.equal((await add({ name: 'Bıyık', durationMin: 7, priceMinor: 1 })).status, 400, 'süre 5 dakikanın katı');
  assert.equal((await add({ name: 'Bıyık', durationMin: 10, priceMinor: -1 })).status, 400);
  assert.equal((await add({ name: 'Bıyık', durationMin: 10, priceMinor: 100, staffIds: [] })).body.error, 'SERVICE_NEEDS_STAFF');

  // Müşteri sayfası eklenen sırayla gösterir; sırası değişince yeni sırayla
  const names = async () => (await req('GET', `/public/shops/${A.slug}`)).body.services.map((s: { name: string }) => s.name);
  assert.deepEqual(await names(), ['Saç kesimi', 'Sakal', 'Yıkama ve fön']);
  assert.equal((await req('PUT', '/panel/services/order', { token: owner, body: { ids: [svc.sakal, svc.sac] } })).body.error, 'ORDER_MISMATCH', 'eksik liste');
  assert.equal((await req('PUT', '/panel/services/order', { token: owner, body: { ids: [svc.sakal, svc.fon, svc.sac] } })).status, 204);
  assert.deepEqual(await names(), ['Sakal', 'Yıkama ve fön', 'Saç kesimi']);
  assert.equal((await req('GET', '/panel/me', { token: owner })).body.setup.bookableServices, 3);

  // Fiyat değişikliği yeni randevulara; alınmış randevu eski fiyatla kalır
  const customer = await forShop(app, A.id).run((tx) => tx.customer.create({ data: { shopId: A.id, name: 'Kerem Aydın', phone: '+905550000777' } }));
  const appt = await forShop(app, A.id).run((tx) =>
    tx.appointment.create({
      data: { shopId: A.id, staffId: A.ownerStaff, serviceId: svc.sac, customerId: customer.id, startsAt: at(tuesday, 600), endsAt: at(tuesday, 630), serviceName: 'Saç kesimi', durationMin: 30, priceMinor: 40_000 },
    }),
  );
  assert.equal((await req('PATCH', `/panel/services/${svc.sac}`, { token: owner, body: { name: 'Saç kesimi', durationMin: 30, priceMinor: 45_000 } })).status, 200);
  const pub = (await req('GET', `/public/shops/${A.slug}`)).body.services.find((s: { id: string }) => s.id === svc.sac);
  assert.equal(pub.priceMinor, 45_000);
  assert.equal((await system.appointment.findUniqueOrThrow({ where: { id: appt.id } })).priceMinor, 40_000);

  // Randevusu olan hizmet silinmez; satıştan kaldırılınca müşteri sayfasından çıkar
  assert.equal((await req('DELETE', `/panel/services/${svc.sac}`, { token: owner })).body.error, 'SERVICE_IN_USE');
  await req('PATCH', `/panel/services/${svc.fon}`, { token: owner, body: { name: 'Yıkama ve fön', durationMin: 15, priceMinor: 15_000, isActive: false } });
  assert.deepEqual(await names(), ['Sakal', 'Saç kesimi']);
  assert.equal((await req('DELETE', `/panel/services/${svc.fon}`, { token: owner })).status, 204, 'hiç kullanılmamış hizmet silinir');
  svc.fon = '';

  // Her değişiklik müşteri ekranına duyurulur
  await new Promise((r) => setTimeout(r, 300));
  off();
  assert.ok(events.filter((e) => e.type === 'availability.changed').length >= 6, `duyuru sayısı ${events.length}`);
});

test('Çalışanlar: plan sınırı, kimin hangi hizmeti yaptığı, saatlere etkisi', async () => {
  const add = (body: object) => req('POST', '/panel/staff', { token: owner, body });
  const r = await add({ name: 'Emre', color: '#2F5DD3', serviceIds: [svc.sac, svc.sakal] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  emre = r.body.id;
  const limit = await add({ name: 'Can', serviceIds: [] });
  assert.equal(limit.body.error, 'STAFF_LIMIT');
  assert.equal(limit.body.maxStaff, 2);
  assert.equal((await add({ name: 'Can', color: '#123456', serviceIds: [] })).status, 400, 'renk paletten olmalı');
  assert.equal((await add({ name: 'Can', isActive: false, serviceIds: [svc.sac, svc.sakal] })).status, 201, 'pasif çalışan sınıra sayılmaz');

  // Emre sakal yapmıyor: "Herkes" olan Sakal açık listeye döner (yalnızca Ayşe)
  const patchEmre = (body: object) => req('PATCH', `/panel/staff/${emre}`, { token: owner, body: { name: 'Emre', color: '#2F5DD3', ...body } });
  assert.equal((await patchEmre({ serviceIds: [svc.sac] })).status, 200);
  let cat = (await req('GET', '/panel/catalog', { token: owner })).body;
  assert.deepEqual(cat.services.find((s: { id: string }) => s.id === svc.sakal).staffIds, [A.ownerStaff]);
  assert.equal(cat.services.find((s: { id: string }) => s.id === svc.sac).staffIds, null, 'Saç kesimi hâlâ herkes');
  assert.deepEqual(cat.staff.find((m: { id: string }) => m.id === emre).serviceIds, [svc.sac]);
  assert.equal(cat.activeStaff, 2);
  assert.deepEqual(cat.plan, { name: 'İkili', maxStaff: 2 });
  const shopPage = (await req('GET', `/public/shops/${A.slug}`)).body;
  assert.deepEqual(shopPage.staff.find((m: { id: string }) => m.id === emre).serviceIds, [svc.sac]);
  const slots = await req('GET', `/public/shops/${A.slug}/slots?date=${tuesday}&serviceId=${svc.sakal}&staffId=${emre}`);
  assert.deepEqual(slots.body.slots, [], 'Emre için sakal saati yok');
  assert.ok((await req('GET', `/public/shops/${A.slug}/slots?date=${tuesday}&serviceId=${svc.sakal}&staffId=${A.ownerStaff}`)).body.slots.length > 0);

  // Açık listedeki son kişi çıkarılamaz (yoksa hizmet "herkes"e dönerdi)
  const ayse = await req('PATCH', `/panel/staff/${A.ownerStaff}`, { token: owner, body: { name: 'Ayşe', serviceIds: [svc.sac] } });
  assert.equal(ayse.body.error, 'SERVICE_NEEDS_STAFF');
  assert.equal(ayse.body.service, 'Sakal');
  // Hizmet tarafından "Herkes"e çevrilince Emre de yapar
  await req('PATCH', `/panel/services/${svc.sakal}`, { token: owner, body: { name: 'Sakal', durationMin: 20, priceMinor: 25_000, staffIds: null } });
  cat = (await req('GET', '/panel/catalog', { token: owner })).body;
  assert.deepEqual(cat.staff.find((m: { id: string }) => m.id === emre).serviceIds.sort(), [svc.sac, svc.sakal].sort());
  assert.equal((await req('PATCH', `/panel/services/${svc.sakal}`, { token: owner, body: { name: 'Sakal', durationMin: 20, priceMinor: 25_000, staffIds: [B.ownerStaff] } })).body.error, 'UNKNOWN_STAFF', 'başka dükkânın çalışanı');
  assert.deepEqual((await req('GET', '/panel/catalog', { token: owner })).body.staff.map((m: { name: string }) => m.name), ['Ayşe', 'Emre', 'Can']);
});

test('Panel girişi: çalışana hesap açılır, ilk girişte şifresini belirler, kapatılınca oturumu düşer', async () => {
  const set = await req('PUT', `/panel/staff/${emre}/account`, { token: owner, body: { email: `Emre-${run}@Ornek.test` } });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.equal(set.body.email, `emre-${run}@ornek.test`);
  let worker = await login(set.body.email, set.body.password);
  assert.equal((await req('GET', '/panel/me', { token: worker })).body.user.mustChangePassword, true);
  await req('POST', '/panel/me/password', { token: worker, body: { currentPassword: set.body.password, newPassword: 'emre-sifresi-1' } });
  worker = await login(set.body.email, 'emre-sifresi-1');
  const me = (await req('GET', '/panel/me', { token: worker })).body;
  assert.equal(me.user.role, 'STAFF');
  assert.equal(me.user.staffId, emre);
  assert.equal((await req('GET', '/panel/catalog', { token: worker })).status, 200, 'çalışan görüntüleyebilir');
  assert.equal((await req('POST', '/panel/services', { token: worker, body: { name: 'X hizmet', durationMin: 10, priceMinor: 1 } })).status, 403, 'ama değiştiremez');

  assert.equal((await req('PUT', `/panel/staff/${A.ownerStaff}/account`, { token: owner, body: { email: `x-${run}@ornek.test` } })).body.error, 'OWNER_ACCOUNT');
  assert.equal((await req('PUT', `/panel/staff/${emre}/account`, { token: owner, body: { email: B.email } })).body.error, 'EMAIL_TAKEN', 'başka dükkândaki adres de');
  const cat = (await req('GET', '/panel/catalog', { token: owner })).body;
  assert.equal(cat.staff.find((m: { id: string }) => m.id === emre).account.email, `emre-${run}@ornek.test`);
  assert.equal(cat.staff.find((m: { id: string }) => m.id === A.ownerStaff).isOwner, true);

  assert.equal((await req('DELETE', `/panel/staff/${emre}/account`, { token: owner })).status, 204);
  assert.equal((await req('GET', '/panel/me', { token: worker })).status, 401, 'açık oturum hemen düşer');
  assert.equal(await login(`emre-${run}@ornek.test`, 'emre-sifresi-1'), undefined);
  // Yeniden açılırsa yeni geçici şifre
  const again = await req('PUT', `/panel/staff/${emre}/account`, { token: owner, body: { email: `emre-${run}@ornek.test` } });
  assert.ok(await login(again.body.email, again.body.password));
});

test('Çalışanı pasife alma: ileri tarihli randevusu varsa sorulur; iptal edilirse müşteriye haber gider', async () => {
  const customer = await forShop(app, A.id).run((tx) => tx.customer.create({ data: { shopId: A.id, name: 'Deniz Acar', phone: '+905550000778' } }));
  const appt = await forShop(app, A.id).run((tx) =>
    tx.appointment.create({
      data: { shopId: A.id, staffId: emre, serviceId: svc.sakal, customerId: customer.id, startsAt: at(tuesday, 720), endsAt: at(tuesday, 740), serviceName: 'Sakal', durationMin: 20, priceMinor: 25_000 },
    }),
  );
  const off = (policy?: string) => req('PATCH', `/panel/staff/${emre}`, { token: owner, body: { name: 'Emre', color: '#2F5DD3', isActive: false, serviceIds: [svc.sac, svc.sakal], ...(policy ? { policy } : {}) } });
  const ask = await off();
  assert.equal(ask.status, 409);
  assert.equal(ask.body.error, 'HAS_APPOINTMENTS');
  assert.deepEqual(ask.body.conflicts.map((c: { customerName: string }) => c.customerName), ['Deniz Acar']);
  assert.equal((await system.staff.findUniqueOrThrow({ where: { id: emre } })).isActive, true, 'sorulunca değişmez');

  const done = await off('CANCEL_AND_NOTIFY');
  assert.equal(done.body.canceled, 1);
  const a = await system.appointment.findUniqueOrThrow({ where: { id: appt.id } });
  assert.equal(a.status, 'CANCELED');
  assert.equal(a.cancelReason, 'SHOP_MANUAL');
  const jobs = await system.notificationJob.findMany({ where: { appointmentId: appt.id } });
  assert.ok(jobs.some((j) => j.kind === 'CANCELED_BY_SHOP' && j.status === 'PENDING'), 'müşteriye iptal mesajı sırada');
  assert.equal((await system.user.findFirstOrThrow({ where: { email: `emre-${run}@ornek.test` } })).isActive, false, 'girişi de kapandı');
  assert.ok(!(await req('GET', `/public/shops/${A.slug}`)).body.staff.some((m: { id: string }) => m.id === emre));

  // Yer açıldı: yeni çalışan eklenir; Emre'yi geri almak sınıra takılır
  const ali = await req('POST', '/panel/staff', { token: owner, body: { name: 'Ali', serviceIds: [svc.sac] } });
  assert.equal(ali.status, 201);
  assert.equal((await req('PATCH', `/panel/staff/${emre}`, { token: owner, body: { name: 'Emre', isActive: true, serviceIds: [svc.sac] } })).body.error, 'STAFF_LIMIT');
  // Randevusu olan çalışan silinmez; hiç randevusu olmayan silinir; açık listesinin tek kişisi silinmez
  assert.equal((await req('DELETE', `/panel/staff/${emre}`, { token: owner })).body.error, 'STAFF_IN_USE');
  await req('PATCH', `/panel/services/${svc.sakal}`, { token: owner, body: { name: 'Sakal', durationMin: 20, priceMinor: 25_000, staffIds: [ali.body.id] } });
  assert.equal((await req('DELETE', `/panel/staff/${ali.body.id}`, { token: owner })).body.error, 'SERVICE_NEEDS_STAFF');
  await req('PATCH', `/panel/services/${svc.sakal}`, { token: owner, body: { name: 'Sakal', durationMin: 20, priceMinor: 25_000, staffIds: null } });
  assert.equal((await req('DELETE', `/panel/staff/${ali.body.id}`, { token: owner })).status, 204);

  // Yapan aktif kimse kalmayan hizmet müşteri sayfasında görünmez
  await req('PATCH', `/panel/services/${svc.sakal}`, { token: owner, body: { name: 'Sakal', durationMin: 20, priceMinor: 25_000, staffIds: [emre] } });
  const cat = (await req('GET', '/panel/catalog', { token: owner })).body;
  assert.equal(cat.services.find((s: { id: string }) => s.id === svc.sakal).bookable, false);
  assert.ok(!(await req('GET', `/public/shops/${A.slug}`)).body.services.some((s: { id: string }) => s.id === svc.sakal));
  assert.equal((await req('GET', '/panel/me', { token: owner })).body.setup.bookableServices, 1);
});

test('Başka dükkânın hizmetine ve çalışanına dokunulamaz; işlemler geçmişe yazılır', async () => {
  assert.equal((await req('PATCH', `/panel/services/${svc.sac}`, { token: otherOwner, body: { name: 'Ele geçir', durationMin: 30, priceMinor: 1 } })).status, 404);
  assert.equal((await req('DELETE', `/panel/staff/${emre}`, { token: otherOwner })).status, 404);
  assert.equal((await req('PUT', `/panel/staff/${emre}/account`, { token: otherOwner, body: { email: `kotu-${run}@ornek.test` } })).status, 404);
  assert.equal((await req('PUT', '/panel/services/order', { token: otherOwner, body: { ids: [svc.sac, svc.sakal] } })).body.error, 'ORDER_MISMATCH');
  assert.equal((await req('GET', '/panel/catalog', { token: otherOwner })).body.services.length, 0);

  const actions = (await system.auditLog.findMany({ where: { shopId: A.id }, select: { action: true } })).map((a) => a.action);
  for (const a of ['service.create', 'service.update', 'service.delete', 'service.reorder', 'staff.create', 'staff.update', 'staff.delete', 'staff.account.set', 'staff.account.disable', 'user.password_change']) {
    assert.ok(actions.includes(a), a);
  }
});
