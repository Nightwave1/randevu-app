// Müşterinin kanal seçimi: kod ve mesajlar WhatsApp'tan ya da SMS'ten. Gerçek PostgreSQL üzerinde; SMS ve WhatsApp
// sahte göndericilerle yakalanır.
// Çalıştırma: npm run test:whatsapp (APP_DATABASE_URL ve SYSTEM_DATABASE_URL test veritabanını göstermeli)
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '../generated/prisma/client';
import { pgAdapter } from '../src/pg';
import { buildApp } from '../src/api/app';
import { Tokens, hashPassword } from '../src/api/auth';
import type { SmsSender } from '../src/api/otp';
import { cancelAppointments } from '../src/calendar.service';
import { channelFor } from '../src/channels';
import type { WhatsAppCodeSender } from '../src/notify/providers';
import { SendError } from '../src/notify/providers';
import { updateSettings } from '../src/settings.service';
import { smsUsedForShop } from '../src/sms-quota';
import { forShop } from '../src/tenant';

const appUrl = process.env.APP_DATABASE_URL;
const systemUrl = process.env.SYSTEM_DATABASE_URL;
if (!appUrl || !systemUrl) throw new Error('APP_DATABASE_URL ve SYSTEM_DATABASE_URL tanımlanmalı');

const app = new PrismaClient({ adapter: pgAdapter(appUrl) });
const system = new PrismaClient({ adapter: pgAdapter(systemUrl) });
const tokens = new Tokens('test-anahtari-en-az-otuz-iki-karakter-uzunlugunda');

// Sahte göndericiler: giden kodlar yakalanır. waFails: WhatsApp'a gönderilemesin (numarada WhatsApp yok)
const smsOut: { to: string; code: string }[] = [];
const waOut: { to: string; code: string }[] = [];
let waFails = false;
const sms: SmsSender = {
  async send(to, text) {
    smsOut.push({ to, code: /(\d{6})/.exec(text)![1] });
  },
};
const whatsapp: WhatsAppCodeSender = {
  name: 'sahte',
  async sendCode(to, code) {
    if (waFails) throw new SendError('WA_131026', 'Message undeliverable', true);
    waOut.push({ to, code });
    return { providerRef: `wamid.${waOut.length}` };
  },
};

let api: Awaited<ReturnType<typeof buildApp>>;
let apiNoWa: Awaited<ReturnType<typeof buildApp>>;
const run = Date.now().toString(36);
const MIN = 60_000;
let phoneSeq = 0;
const newPhone = () => `0555${(Number.parseInt(run.slice(-4), 36) % 1000).toString().padStart(3, '0')}${String(++phoneSeq).padStart(4, '0')}`;
const e164 = (p: string) => `+90${p.slice(1)}`;

async function req(a: typeof api, method: 'GET' | 'POST', url: string, opts: { body?: unknown; token?: string } = {}) {
  const r = await a.inject({ method, url, payload: opts.body as object | undefined, headers: opts.token ? { authorization: `Bearer ${opts.token}` } : {} });
  return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
}

async function newShop(tag: string, channels: ('SMS' | 'WHATSAPP')[]) {
  const shop = await system.shop.create({
    data: {
      slug: `wa-${tag}-${run}`,
      shortCode: `W${tag}${run}`.toUpperCase().slice(0, 20),
      name: `Salon ${tag.toUpperCase()}`,
      notifyChannels: channels,
      subscription: { create: { status: 'TRIAL', trialEndsAt: new Date(Date.now() + 14 * 864e5) } },
    },
  });
  const ids = await forShop(app, shop.id).run(async (tx) => {
    const o = await tx.user.create({ data: { shopId: shop.id, email: `sahip-wa-${tag}-${run}@ornek.test`, passwordHash: await hashPassword('sahip12345'), name: 'Selin', role: 'OWNER' } });
    const staff = await tx.staff.create({ data: { shopId: shop.id, name: 'Selin', userId: o.id } });
    const service = await tx.service.create({ data: { shopId: shop.id, name: 'Saç kesimi', durationMin: 30, priceMinor: 40_000 } });
    for (let wd = 1; wd <= 7; wd++) {
      await tx.workingDay.create({ data: { shopId: shop.id, weekday: wd, isOpen: true, intervals: { create: [{ startMin: 0, endMin: 1440 }] } } });
    }
    return { owner: o.id, staff: staff.id, service: service.id };
  });
  return { id: shop.id, slug: shop.slug, db: forShop(app, shop.id), ...ids };
}
type Shop = Awaited<ReturnType<typeof newShop>>;

/** Telefonu doğrula: kodu istenen kanaldan iste, gelen kodu gir. */
async function verify(s: Shop, phone: string, channel?: 'SMS' | 'WHATSAPP') {
  const sent = await req(api, 'POST', `/public/shops/${s.slug}/otp`, { body: { phone, channel } });
  assert.equal(sent.status, 202);
  const box = sent.body.channel === 'WHATSAPP' ? waOut : smsOut;
  const code = box.filter((m) => m.to === e164(phone)).at(-1)!.code;
  const v = await req(api, 'POST', `/public/shops/${s.slug}/otp/verify`, { body: { phone, code, name: 'Ayşe Kaya' } });
  assert.equal(v.status, 200, JSON.stringify(v.body));
  return { sent: sent.body, token: v.body.token as string, customer: v.body.customer as { id: string; notifyChannel: string } };
}

let slot = 0;
// Yarından sonraki gün, İstanbul saatiyle 09:00'dan başlayarak (gece yarısını geçmesin)
const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' }).format(new Date(Date.now() + 2 * 864e5));
/** Her randevu ayrı saate (45 dakika arayla): 24 saat ve 1 saat önceki hatırlatmalar kuyruğa girer. */
async function book(s: Shop, token: string, notifyChannel?: 'SMS' | 'WHATSAPP') {
  const start = new Date(+new Date(`${day}T09:00:00+03:00`) + slot++ * 45 * MIN);
  const r = await req(api, 'POST', `/public/shops/${s.slug}/appointments`, { token, body: { serviceId: s.service, staffId: s.staff, startsAt: start.toISOString(), notifyChannel } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body as { id: string; manageToken: string; notifyChannel: string };
}

const channels = async (appointmentId: string) =>
  (await system.notificationJob.findMany({ where: { appointmentId, status: 'PENDING' }, orderBy: { kind: 'asc' }, select: { kind: true, channel: true } })).map(
    (j) => `${j.kind}:${j.channel}`,
  );

let WA: Shop; // "WhatsApp ve SMS: müşteri seçer"
let SMS: Shop; // "Yalnızca SMS"

before(async () => {
  // Bu testler müşteri oturumunu doğrulama koduyla açar: kod açık (Süper Admin → Sistem)
  await system.platformSetting.upsert({ where: { id: 1 }, update: { phoneVerification: true }, create: { id: 1, phoneVerification: true } });
  api = await buildApp({ app, system, tokens, sms, whatsapp });
  apiNoWa = await buildApp({ app, system, tokens, sms }); // platformda WhatsApp bağlı değil
  WA = await newShop('a', ['WHATSAPP', 'SMS']);
  SMS = await newShop('b', ['SMS']);
});

after(async () => {
  await api.close();
  await apiNoWa.close();
  await Promise.all([app.$disconnect(), system.$disconnect()]);
});

test('kanal kuralı: dükkân yalnızca SMS ise herkese SMS; WhatsApp açıksa müşterinin seçimi, seçmediyse dükkânın ilk tercihi', () => {
  assert.equal(channelFor(['SMS'], 'WHATSAPP'), 'SMS');
  assert.equal(channelFor(['WHATSAPP', 'SMS'], 'SMS'), 'SMS');
  assert.equal(channelFor(['WHATSAPP', 'SMS'], 'WHATSAPP'), 'WHATSAPP');
  assert.equal(channelFor(['WHATSAPP', 'SMS'], null), 'WHATSAPP');
  assert.equal(channelFor(['SMS', 'WHATSAPP'], null), 'SMS');
});

test('seçenek yalnızca dükkân WhatsApp\'ı açtıysa ve platformda WhatsApp bağlıysa görünür', async () => {
  assert.equal((await req(api, 'GET', `/public/shops/${WA.slug}`)).body.whatsapp, true);
  assert.equal((await req(api, 'GET', `/public/shops/${SMS.slug}`)).body.whatsapp, false);
  assert.equal((await req(apiNoWa, 'GET', `/public/shops/${WA.slug}`)).body.whatsapp, false);
});

test('WhatsApp seçen: kod WhatsApp\'tan gelir, SMS hakkına sayılmaz; doğrulayınca mesajları da WhatsApp\'tan', async () => {
  const phone = newPhone();
  const usedBefore = await smsUsedForShop(system, WA.id, new Date());
  const smsBefore = smsOut.length;
  const v = await verify(WA, phone, 'WHATSAPP');
  assert.deepEqual({ channel: v.sent.channel, fallback: v.sent.fallback }, { channel: 'WHATSAPP', fallback: false });
  assert.equal(smsOut.length, smsBefore, 'SMS gitmedi');
  const otp = await system.otpCode.findFirstOrThrow({ where: { phone: e164(phone) }, orderBy: { createdAt: 'desc' } });
  assert.equal(otp.channel, 'WHATSAPP');
  assert.ok(otp.consumedAt);
  assert.equal(await smsUsedForShop(system, WA.id, new Date()), usedBefore, 'WhatsApp kodu SMS hakkından düşmez');
  assert.equal(v.customer.notifyChannel, 'WHATSAPP');
  assert.equal((await system.customer.findUniqueOrThrow({ where: { id: v.customer.id } })).notifyChannel, 'WHATSAPP');

  // Randevu: onay ve hatırlatmalar WhatsApp'tan
  const b = await book(WA, v.token, 'WHATSAPP');
  assert.equal(b.notifyChannel, 'WHATSAPP');
  assert.deepEqual(await channels(b.id), ['CONFIRMATION:WHATSAPP', 'REMINDER_24H:WHATSAPP', 'REMINDER_1H:WHATSAPP']);
});

test('WhatsApp\'a gidemeyen kod aynı istekte SMS\'le gider (hakka sayılır); müşterinin mesajları SMS\'ten', async () => {
  const phone = newPhone();
  const usedBefore = await smsUsedForShop(system, WA.id, new Date());
  waFails = true;
  try {
    const v = await verify(WA, phone, 'WHATSAPP');
    assert.deepEqual({ channel: v.sent.channel, fallback: v.sent.fallback }, { channel: 'SMS', fallback: true });
    assert.equal((await system.otpCode.findFirstOrThrow({ where: { phone: e164(phone) } })).channel, 'SMS');
    assert.equal(await smsUsedForShop(system, WA.id, new Date()), usedBefore + 1, 'SMS ile giden kod hakka sayılır');
    assert.equal(v.customer.notifyChannel, 'SMS');
    const b = await book(WA, v.token);
    assert.deepEqual(await channels(b.id), ['CONFIRMATION:SMS', 'REMINDER_24H:SMS', 'REMINDER_1H:SMS']);
  } finally {
    waFails = false;
  }
});

test('"Kod gelmedi, SMS ile gönder": iki kod da geçerli; geç gelen WhatsApp kodu girilirse kanal WhatsApp olur', async () => {
  const phone = newPhone();
  assert.equal((await req(api, 'POST', `/public/shops/${WA.slug}/otp`, { body: { phone, channel: 'WHATSAPP' } })).body.channel, 'WHATSAPP');
  assert.equal((await req(api, 'POST', `/public/shops/${WA.slug}/otp`, { body: { phone, channel: 'SMS' } })).body.channel, 'SMS');
  const waCode = waOut.filter((m) => m.to === e164(phone)).at(-1)!.code;
  const smsCode = smsOut.filter((m) => m.to === e164(phone)).at(-1)!.code;
  // Yanlış kod: iki kodun da deneme hakkı azalır
  const wrong = String((Number(waCode) + 1) % 1e6).padStart(6, '0');
  if (wrong !== smsCode) {
    assert.equal((await req(api, 'POST', `/public/shops/${WA.slug}/otp/verify`, { body: { phone, code: wrong, name: 'Ali Veli' } })).status, 400);
    const rows = await system.otpCode.findMany({ where: { phone: e164(phone) } });
    assert.deepEqual(rows.map((r) => r.attempts), [1, 1]);
  }
  const v = await req(api, 'POST', `/public/shops/${WA.slug}/otp/verify`, { body: { phone, code: waCode, name: 'Ali Veli' } });
  assert.equal(v.status, 200);
  assert.equal(v.body.customer.notifyChannel, 'WHATSAPP');
  // Doğrulanınca bekleyen öteki kod da kullanılmış sayılır (SMS kodu artık işe yaramaz)
  assert.equal((await req(api, 'POST', `/public/shops/${WA.slug}/otp/verify`, { body: { phone, code: smsCode } })).status, 400);
  // Kod sınırı iki kanal için ortak: 10 dakikada 3 kod
  assert.equal((await req(api, 'POST', `/public/shops/${WA.slug}/otp`, { body: { phone, channel: 'WHATSAPP' } })).status, 202);
  assert.equal((await req(api, 'POST', `/public/shops/${WA.slug}/otp`, { body: { phone, channel: 'SMS' } })).status, 429);
});

test('yalnızca SMS dükkânı: WhatsApp istense de kod SMS\'le gider, müşterinin seçimi kaydedilmez', async () => {
  const phone = newPhone();
  const v = await verify(SMS, phone, 'WHATSAPP');
  assert.deepEqual({ channel: v.sent.channel, fallback: v.sent.fallback }, { channel: 'SMS', fallback: false });
  assert.equal(v.customer.notifyChannel, 'SMS');
  assert.equal((await system.customer.findUniqueOrThrow({ where: { id: v.customer.id } })).notifyChannel, null);
  const b = await book(SMS, v.token, 'WHATSAPP');
  assert.equal(b.notifyChannel, 'SMS');
  assert.deepEqual(await channels(b.id), ['CONFIRMATION:SMS', 'REMINDER_24H:SMS', 'REMINDER_1H:SMS']);
  assert.equal((await system.customer.findUniqueOrThrow({ where: { id: v.customer.id } })).notifyChannel, null);
  // Randevu sayfasında seçenek yok, değiştirme isteği reddedilir
  const m = await req(api, 'GET', `/public/appointments/${b.manageToken}`);
  assert.deepEqual(m.body.messages, { channel: 'SMS', whatsapp: false });
  assert.equal((await req(api, 'POST', `/public/appointments/${b.manageToken}/channel`, { body: { channel: 'WHATSAPP' } })).body.error, 'WHATSAPP_OFF');
});

test('onayda ya da randevu sayfasında kanal değişince müşterinin bekleyen bütün mesajları yeni kanala geçer', async () => {
  const v = await verify(WA, newPhone(), 'WHATSAPP');
  const first = await book(WA, v.token, 'WHATSAPP');
  // İkinci randevuda "SMS'e geç": ilk randevunun hatırlatmaları da SMS'e geçer
  const second = await book(WA, v.token, 'SMS');
  assert.equal(second.notifyChannel, 'SMS');
  assert.deepEqual(await channels(second.id), ['CONFIRMATION:SMS', 'REMINDER_24H:SMS', 'REMINDER_1H:SMS']);
  assert.deepEqual(
    (await channels(first.id)).filter((c) => !c.startsWith('CONFIRMATION')),
    ['REMINDER_24H:SMS', 'REMINDER_1H:SMS'],
  );
  // Randevu sayfası: WhatsApp'a geri dön
  const m = await req(api, 'GET', `/public/appointments/${first.manageToken}`);
  assert.deepEqual(m.body.messages, { channel: 'SMS', whatsapp: true });
  const r = await req(api, 'POST', `/public/appointments/${first.manageToken}/channel`, { body: { channel: 'WHATSAPP' } });
  assert.deepEqual(r.body, { channel: 'WHATSAPP' });
  assert.deepEqual((await channels(second.id)).filter((c) => !c.startsWith('CONFIRMATION')), ['REMINDER_24H:WHATSAPP', 'REMINDER_1H:WHATSAPP']);
  assert.equal((await req(api, 'GET', `/public/appointments/${second.manageToken}`)).body.messages.channel, 'WHATSAPP');
  assert.equal((await req(api, 'POST', `/public/appointments/${first.manageToken}/channel`, { body: { channel: 'FAKS' } })).status, 400);
  // Gönderilmiş mesaja dokunulmaz
  await system.notificationJob.updateMany({ where: { appointmentId: first.id, kind: 'CONFIRMATION' }, data: { status: 'SENT', channel: 'WHATSAPP' } });
  await req(api, 'POST', `/public/appointments/${first.manageToken}/channel`, { body: { channel: 'SMS' } });
  const conf = await system.notificationJob.findFirstOrThrow({ where: { appointmentId: first.id, kind: 'CONFIRMATION' } });
  assert.deepEqual({ status: conf.status, channel: conf.channel }, { status: 'SENT', channel: 'WHATSAPP' });
});

test('dükkân ayarı değişince: WhatsApp kapanırsa herkese SMS; açılınca herkes kendi seçtiği kanala döner', async () => {
  const shop = await newShop('c', ['WHATSAPP', 'SMS']);
  const wa = await verify(shop, newPhone(), 'WHATSAPP');
  const smsUser = await verify(shop, newPhone(), 'SMS');
  assert.equal(smsUser.customer.notifyChannel, 'SMS');
  const a1 = await book(shop, wa.token);
  const a2 = await book(shop, smsUser.token);
  // Panelden eklenmiş, hiç seçim yapmamış müşteri: dükkânın ilk tercihi
  const walkIn = await shop.db.run((tx) => tx.customer.create({ data: { shopId: shop.id, name: 'Kapıdan', phone: e164(newPhone()) } }));
  const a3 = await shop.db.run(async (tx) => {
    const start = new Date(Date.now() + 3 * 864e5);
    const ap = await tx.appointment.create({
      data: { shopId: shop.id, staffId: shop.staff, serviceId: shop.service, customerId: walkIn.id, startsAt: start, endsAt: new Date(+start + 30 * MIN), serviceName: 'Saç kesimi', durationMin: 30, priceMinor: 40_000 },
    });
    await tx.notificationJob.create({ data: { shopId: shop.id, appointmentId: ap.id, customerId: walkIn.id, kind: 'REMINDER_24H', channel: 'WHATSAPP', runAt: new Date(+start - 864e5), dedupeKey: `${ap.id}:REMINDER_24H:WHATSAPP` } });
    return ap;
  });
  assert.deepEqual(await channels(a1.id), ['CONFIRMATION:WHATSAPP', 'REMINDER_24H:WHATSAPP', 'REMINDER_1H:WHATSAPP']);
  assert.deepEqual(await channels(a2.id), ['CONFIRMATION:SMS', 'REMINDER_24H:SMS', 'REMINDER_1H:SMS']);

  await updateSettings(shop.db, { notifyChannels: ['SMS'] }, shop.owner);
  for (const id of [a1.id, a2.id, a3.id]) assert.ok((await channels(id)).every((c) => c.endsWith(':SMS')), 'WhatsApp kapandı: hepsi SMS');
  assert.equal((await req(api, 'GET', `/public/shops/${shop.slug}`)).body.whatsapp, false);

  await updateSettings(shop.db, { notifyChannels: ['WHATSAPP', 'SMS'] }, shop.owner);
  assert.ok((await channels(a1.id)).every((c) => c.endsWith(':WHATSAPP')), 'WhatsApp seçen: WhatsApp');
  assert.ok((await channels(a2.id)).every((c) => c.endsWith(':SMS')), 'SMS seçen: SMS');
  assert.deepEqual(await channels(a3.id), ['REMINDER_24H:WHATSAPP'], 'seçim yapmamış: dükkânın ilk tercihi');

  // Dükkân iptal ederse "iptal edildi" mesajı da müşterinin kanalından
  await shop.db.run((tx) =>
    cancelAppointments(tx, ['WHATSAPP', 'SMS'], [
      { id: a1.id, shopId: shop.id, customerId: wa.customer.id },
      { id: a2.id, shopId: shop.id, customerId: smsUser.customer.id },
    ]),
  );
  const canceled = await system.notificationJob.findMany({ where: { appointmentId: { in: [a1.id, a2.id] }, kind: 'CANCELED_BY_SHOP' }, select: { appointmentId: true, channel: true } });
  assert.equal(canceled.find((j) => j.appointmentId === a1.id)?.channel, 'WHATSAPP');
  assert.equal(canceled.find((j) => j.appointmentId === a2.id)?.channel, 'SMS');

  // Ayarlar ekranındaki sayaç: kaç müşteri neyi seçti
  const { getSettings } = await import('../src/settings.service');
  const st = await getSettings(shop.db, { now: new Date(), publicUrl: null, env: { WHATSAPP_PROVIDER: 'console' } });
  assert.deepEqual(st.choices, { whatsapp: 1, sms: 1 });
});
