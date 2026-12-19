// Bildirimler: kısa bağlantı, metinler, gönderim kararı ve sağlayıcıların istek / yanıt biçimi (veritabanı gerekmez).
import test from 'node:test';
import assert from 'node:assert/strict';
import { localToUtc } from '../src/availability';
import { decide } from '../src/notify/decide';
import { NetgsmSms, SendError, WhatsAppCloud, providersFromEnv, smsSenderFromEnv, whatsappCodeSenderFromEnv } from '../src/notify/providers';
import { expandToken, shortToken } from '../src/notify/shortlink';
import { render, renderPush, smsParts, whenText } from '../src/notify/templates';

const TZ = 'Europe/Istanbul';
const at = (date: string, hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(localToUtc(date, h * 60 + m, TZ));
};

test('kısa bağlantı: UUID ↔ 22 karakter, gidiş dönüş aynı', () => {
  const id = '3f2b8c1e-9a4d-4b7e-8c21-5d6e7f809a1b';
  const s = shortToken(id);
  assert.equal(s.length, 22);
  assert.match(s, /^[A-Za-z0-9_-]+$/);
  assert.equal(expandToken(s), id);
  assert.equal(expandToken(id.toUpperCase()), id);
  assert.equal(expandToken('kisa'), null);
  assert.equal(expandToken('../../etc/passwd'), null);
});

test('zaman metni: bugün, yarın ya da tarih (dükkânın saatiyle)', () => {
  const now = at('2026-12-17', '10:00');
  assert.equal(whenText(at('2026-12-17', '14:30'), now, TZ), 'bugün 14:30');
  assert.equal(whenText(at('2026-12-18', '09:00'), now, TZ), 'yarın 09:00');
  assert.match(whenText(at('2026-12-23', '10:15'), now, TZ), /^23 Ara Çarşamba 10:15$/);
  // Gece yarısına yakın: İstanbul'da 17'si 23:30 iken UTC'de hâlâ 17'si 20:30
  assert.equal(whenText(at('2026-12-18', '00:15'), at('2026-12-17', '23:30'), TZ), 'yarın 00:15');
});

test('metinler: dükkân, zaman, hizmet, berber ve bağlantı; tek SMS parçasına sığar', () => {
  const base = {
    shopName: 'Berber Mehmet',
    timezone: TZ,
    startsAt: at('2026-12-18', '09:30'),
    serviceName: 'Saç kesimi',
    staffName: 'Mehmet',
    manageUrl: 'https://oleumsrandevu.app/r/Py-MHppNS36MIV1uf4CaGw',
    bookUrl: 'https://oleumsrandevu.app/berber-mehmet',
    now: at('2026-12-17', '09:30'),
  };
  const c = render({ ...base, kind: 'CONFIRMATION' });
  assert.equal(c.text, 'Berber Mehmet: Randevun alındı, yarın 09:30. Saç kesimi (Mehmet). Görmek ya da iptal etmek için: https://oleumsrandevu.app/r/Py-MHppNS36MIV1uf4CaGw');
  assert.equal(smsParts(c.text), 1);
  assert.deepEqual(c.whatsapp, {
    template: 'randevu_onay',
    params: { dukkan: 'Berber Mehmet', zaman: 'yarın 09:30', hizmet: 'Saç kesimi', berber: 'Mehmet', baglanti: base.manageUrl },
  });
  const r = render({ ...base, kind: 'REMINDER_1H', now: at('2026-12-18', '08:30') });
  assert.match(r.text, /^Berber Mehmet: Hatırlatma, randevun bugün 09:30\. .*iptal et: https/);
  assert.equal(r.whatsapp.template, 'randevu_hatirlatma');
  const x = render({ ...base, kind: 'CANCELED_BY_SHOP' });
  assert.match(x.text, /yarın 09:30 randevun dükkân tarafından iptal edildi.*berber-mehmet$/);
  assert.deepEqual(x.whatsapp, { template: 'randevu_iptal', params: { dukkan: 'Berber Mehmet', zaman: 'yarın 09:30', baglanti: base.bookUrl } });
  for (const m of [c, r, x]) assert.ok(smsParts(m.text) <= 2, m.text);
});

test('karar: iptal edilmiş, gelmiş ya da geç kalmış randevuya mesaj gitmez', () => {
  const startsAt = at('2026-12-18', '14:00');
  const booked = { status: 'BOOKED' as const, startsAt, cancelReason: null };
  assert.deepEqual(decide('CONFIRMATION', booked, TZ, at('2026-12-17', '10:00')), { action: 'SEND' });
  assert.deepEqual(decide('CONFIRMATION', { ...booked, status: 'CANCELED', cancelReason: 'CUSTOMER' }, TZ, at('2026-12-17', '10:00')), { action: 'SKIP', reason: 'APPOINTMENT_CANCELED' });
  assert.deepEqual(decide('REMINDER_24H', booked, TZ, at('2026-12-17', '14:00')), { action: 'SEND' });
  assert.deepEqual(decide('REMINDER_24H', booked, TZ, at('2026-12-18', '12:30')), { action: 'SKIP', reason: 'TOO_LATE' }, '2 saatten az kaldı');
  assert.deepEqual(decide('REMINDER_1H', booked, TZ, at('2026-12-18', '13:00')), { action: 'SEND' });
  assert.deepEqual(decide('REMINDER_1H', { ...booked, status: 'CHECKED_IN' }, TZ, at('2026-12-18', '13:00')), { action: 'SKIP', reason: 'APPOINTMENT_CHECKED_IN' }, 'müşteri geldi');
  assert.deepEqual(decide('REMINDER_1H', booked, TZ, at('2026-12-18', '13:58')), { action: 'SKIP', reason: 'TOO_LATE' });
  const shopCanceled = { status: 'CANCELED' as const, startsAt, cancelReason: 'SHOP_CLOSED' as const };
  assert.deepEqual(decide('CANCELED_BY_SHOP', shopCanceled, TZ, at('2026-12-17', '10:00')), { action: 'SEND' });
  assert.equal(decide('CANCELED_BY_SHOP', booked, TZ, at('2026-12-17', '10:00')).action, 'SKIP');
});

test('karar: 24 saatlik hatırlatma gece 22:00–08:00 arasına düşerse sabah 08:00\'e ertelenir', () => {
  // Randevu 18'i 21:00 → 24 saat öncesi 17'si 21:00 (gönderilir); 18'i 23:00 → 17'si 23:00 sessiz saat
  const late = { status: 'BOOKED' as const, startsAt: at('2026-12-18', '23:00'), cancelReason: null };
  const d = decide('REMINDER_24H', late, TZ, at('2026-12-17', '23:00'));
  assert.equal(d.action, 'DEFER');
  assert.equal(d.action === 'DEFER' && d.runAt.toISOString(), at('2026-12-18', '08:00').toISOString());
  const early = { status: 'BOOKED' as const, startsAt: at('2026-12-18', '10:30'), cancelReason: null };
  const e = decide('REMINDER_24H', early, TZ, at('2026-12-18', '02:00'));
  assert.equal(e.action === 'DEFER' && e.runAt.toISOString(), at('2026-12-18', '08:00').toISOString(), 'gece 02:00 → aynı sabah 08:00');
  const tooClose = { status: 'BOOKED' as const, startsAt: at('2026-12-18', '09:30'), cancelReason: null };
  assert.deepEqual(decide('REMINDER_24H', tooClose, TZ, at('2026-12-18', '01:00')), { action: 'SKIP', reason: 'QUIET_HOURS' }, '08:00 ile randevu arası 2 saatten az');
});

/** Sahte fetch: isteği kaydeder, verilen yanıtı döner. */
function fakeFetch(status: number, body: unknown) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { fn, calls };
}
const msg = { to: '+905321112233', text: 'Berber Mehmet: Randevun alındı', whatsapp: { template: 'randevu_onay', params: { dukkan: 'Berber Mehmet', zaman: 'yarın 09:30' } } };

test('Netgsm: istek biçimi ve sonuç kodları', async () => {
  const ok = fakeFetch(200, { code: '00', jobid: '17377215342605050417149344', description: 'queued' });
  const p = new NetgsmSms({ usercode: '8501234567', password: 'sifre', header: 'BERBERMHMT', fetch: ok.fn });
  assert.deepEqual(await p.send(msg), { providerRef: '17377215342605050417149344' });
  const { url, init } = ok.calls[0];
  assert.equal(url, 'https://api.netgsm.com.tr/sms/rest/v2/send');
  assert.equal((init.headers as Record<string, string>).authorization, `Basic ${Buffer.from('8501234567:sifre').toString('base64')}`);
  assert.deepEqual(JSON.parse(String(init.body)), { msgheader: 'BERBERMHMT', messages: [{ msg: msg.text, no: '5321112233' }], encoding: 'TR', iysfilter: '0' });

  const perm = new NetgsmSms({ usercode: 'u', password: 'p', header: 'H', fetch: fakeFetch(200, { code: '20', description: 'x' }).fn });
  await assert.rejects(perm.send(msg), (e: SendError) => e.permanent && e.code === 'NETGSM_20');
  const busy = new NetgsmSms({ usercode: 'u', password: 'p', header: 'H', fetch: fakeFetch(200, { code: '85' }).fn });
  await assert.rejects(busy.send(msg), (e: SendError) => !e.permanent && e.code === 'NETGSM_85');
  const down = new NetgsmSms({ usercode: 'u', password: 'p', header: 'H', fetch: fakeFetch(503, {}).fn });
  await assert.rejects(down.send(msg), (e: SendError) => !e.permanent && e.code === 'HTTP_503');
  const net = new NetgsmSms({ usercode: 'u', password: 'p', header: 'H', fetch: (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch });
  await assert.rejects(net.send(msg), (e: SendError) => !e.permanent && e.code === 'NETWORK');
});

test('WhatsApp Cloud: şablon mesajı, adlandırılmış değişkenler; numara yoksa kalıcı, hız sınırında geçici', async () => {
  const ok = fakeFetch(200, { messaging_product: 'whatsapp', contacts: [{ input: '905321112233', wa_id: '905321112233' }], messages: [{ id: 'wamid.HBgM' }] });
  const p = new WhatsAppCloud({ token: 'EAAG', phoneNumberId: '106540352242922', version: 'v23.0', fetch: ok.fn });
  assert.deepEqual(await p.send(msg), { providerRef: 'wamid.HBgM' });
  const { url, init } = ok.calls[0];
  assert.equal(url, 'https://graph.facebook.com/v23.0/106540352242922/messages');
  assert.equal((init.headers as Record<string, string>).authorization, 'Bearer EAAG');
  assert.deepEqual(JSON.parse(String(init.body)), {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: '905321112233',
    type: 'template',
    template: {
      name: 'randevu_onay',
      language: { code: 'tr' },
      components: [{ type: 'body', parameters: [{ type: 'text', parameter_name: 'dukkan', text: 'Berber Mehmet' }, { type: 'text', parameter_name: 'zaman', text: 'yarın 09:30' }] }],
    },
  });
  const notOnWa = new WhatsAppCloud({ token: 't', phoneNumberId: '1', fetch: fakeFetch(400, { error: { code: 131026, message: 'Message undeliverable' } }).fn });
  await assert.rejects(notOnWa.send(msg), (e: SendError) => e.permanent && e.code === 'WA_131026');
  const limited = new WhatsAppCloud({ token: 't', phoneNumberId: '1', fetch: fakeFetch(400, { error: { code: 130429, message: 'Rate limit hit' } }).fn });
  await assert.rejects(limited.send(msg), (e: SendError) => !e.permanent);
});

test('WhatsApp Cloud: doğrulama kodu kimlik doğrulama şablonuyla; kod gövdede ve "Kodu kopyala" düğmesinde', async () => {
  const ok = fakeFetch(200, { messages: [{ id: 'wamid.KOD' }] });
  const p = new WhatsAppCloud({ token: 'EAAG', phoneNumberId: '106540352242922', fetch: ok.fn });
  assert.deepEqual(await p.sendCode('+905321112233', '482915'), { providerRef: 'wamid.KOD' });
  assert.equal(ok.calls[0].url, 'https://graph.facebook.com/v23.0/106540352242922/messages');
  assert.deepEqual(JSON.parse(String(ok.calls[0].init.body)), {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: '905321112233',
    type: 'template',
    template: {
      name: 'randevu_kod',
      language: { code: 'tr' },
      components: [
        { type: 'body', parameters: [{ type: 'text', text: '482915' }] },
        { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: '482915' }] },
      ],
    },
  });
  // Şablon adı .env'den değiştirilebilir; numarada WhatsApp yoksa kalıcı hata (API kodu SMS'le gönderir)
  const named = fakeFetch(200, { messages: [{ id: 'x' }] });
  await new WhatsAppCloud({ token: 't', phoneNumberId: '1', codeTemplate: 'giris_kodu', fetch: named.fn }).sendCode('+905321112233', '000001');
  assert.equal(JSON.parse(String(named.calls[0].init.body)).template.name, 'giris_kodu');
  const notOnWa = new WhatsAppCloud({ token: 't', phoneNumberId: '1', fetch: fakeFetch(400, { error: { code: 131026, message: 'Message undeliverable' } }).fn });
  await assert.rejects(notOnWa.sendCode('+905321112233', '123456'), (e: SendError) => e.permanent && e.code === 'WA_131026');

  // .env: WhatsApp yoksa kod göndericisi de yok (müşteriye seçenek gösterilmez); konsolda kod pencereye yazılır
  assert.equal(whatsappCodeSenderFromEnv({}), null);
  assert.equal(whatsappCodeSenderFromEnv({ WHATSAPP_PROVIDER: 'none' }), null);
  const lines: string[] = [];
  await whatsappCodeSenderFromEnv({ WHATSAPP_PROVIDER: 'console' }, (s) => lines.push(s))!.sendCode('+905321112233', '654321');
  assert.deepEqual(lines, ['[WhatsApp → +905321112233] doğrulama kodu: 654321']);
  assert.equal(whatsappCodeSenderFromEnv({ WHATSAPP_PROVIDER: 'cloud', WHATSAPP_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: '1' })?.name, 'whatsapp-cloud');
});

test('ayarlar: eksik bilgi açıkça söylenir; doğrulama kodu da aynı SMS sağlayıcısından', async () => {
  assert.throws(() => providersFromEnv({ SMS_PROVIDER: 'netgsm', NETGSM_USERCODE: 'u' }), /NETGSM_PASSWORD, NETGSM_HEADER/);
  assert.throws(() => providersFromEnv({ WHATSAPP_PROVIDER: 'cloud' }), /WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID/);
  assert.throws(() => providersFromEnv({ SMS_PROVIDER: 'turkcell' }), /tanınmadı/);
  const def = providersFromEnv({}, () => {});
  assert.equal(def.SMS?.name, 'konsol');
  assert.equal(def.WHATSAPP, undefined);
  const lines: string[] = [];
  await smsSenderFromEnv({}, (s) => lines.push(s)).send('+905321112233', 'kodun: 123456');
  assert.deepEqual(lines, ['[SMS → +905321112233] kodun: 123456']);
});

test('bildirim (Web Push) metinleri: kısa, bağlantısız; dokununca randevu ya da dükkân sayfası açılır', () => {
  const base = {
    shopName: 'Berber Mehmet',
    timezone: 'Europe/Istanbul',
    startsAt: new Date(localToUtc('2026-12-18', 14 * 60 + 30, 'Europe/Istanbul')),
    serviceName: 'Saç kesimi',
    staffName: 'Emre',
    manageUrl: 'https://oleumsrandevu.app/r/abc',
    bookUrl: 'https://oleumsrandevu.app/berber-mehmet',
    now: new Date(localToUtc('2026-12-18', 13 * 60 + 30, 'Europe/Istanbul')),
  };
  assert.deepEqual(renderPush({ ...base, kind: 'REMINDER_1H' }), {
    title: 'Berber Mehmet',
    body: 'Randevun bugün 14:30. Saç kesimi (Emre). Gelemeyeceksen dokun, iptal et.',
    url: 'https://oleumsrandevu.app/r/abc',
  });
  const day = renderPush({ ...base, kind: 'REMINDER_24H', now: new Date(localToUtc('2026-12-17', 14 * 60 + 30, 'Europe/Istanbul')) });
  assert.equal(day.body, 'Randevun yarın 14:30. Saç kesimi (Emre). Gelemeyeceksen dokun, iptal et.');
  const c = renderPush({ ...base, kind: 'CANCELED_BY_SHOP' });
  assert.equal(c.body, 'Bugün 14:30 randevun dükkân tarafından iptal edildi. Yeni randevu için dokun.');
  assert.equal(c.url, base.bookUrl);
  for (const k of ['REMINDER_1H', 'REMINDER_24H', 'CANCELED_BY_SHOP'] as const) assert.ok(!renderPush({ ...base, kind: k }).body.includes('http'), 'bağlantı metinde değil');
});
