// Dükkân logosu ve Google Haritalar konumu: berber panelinden yükleme / kaydetme, müşteri sayfasında görünme.
// Gerçek PostgreSQL üzerinde. Çalıştırma: npm run test:konum (APP_DATABASE_URL ve SYSTEM_DATABASE_URL test veritabanını göstermeli)
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '../generated/prisma/client';
import { pgAdapter } from '../src/pg'; // .env okumaz: testler yalnızca verilen test veritabanına bağlanır
import { buildApp } from '../src/api/app';
import { Tokens, hashPassword } from '../src/api/auth';
import type { SmsSender } from '../src/api/otp';
import { imageInfo } from '../src/logo';
import { coordsFromUrl, isGoogleMapsUrl, parseCoords, placeName } from '../src/maps';
import type { FetchLike } from '../src/maps';
import { forShop } from '../src/tenant';

const appUrl = process.env.APP_DATABASE_URL;
const systemUrl = process.env.SYSTEM_DATABASE_URL;
if (!appUrl || !systemUrl) throw new Error('APP_DATABASE_URL ve SYSTEM_DATABASE_URL tanımlanmalı');

const app = new PrismaClient({ adapter: pgAdapter(appUrl) });
const system = new PrismaClient({ adapter: pgAdapter(systemUrl) });
const tokens = new Tokens('test-anahtari-en-az-otuz-iki-karakter-uzunlugunda');
const sms: SmsSender = { async send() {} };
const run = Date.now().toString(36);

// 40×24 örnek resimler (Pillow ile üretildi)
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAACgAAAAYCAYAAACIhL/AAAAAWUlEQVR4XmOUqyr4zzCIAdMgdhsYjDqQUjAagpQCFmINeNjaz0isWmKAfHUhUaXHaBRTCkZDkFIwGoKUgtEQpBSMhiClYNCHIONoi5pCMOijeNSBlIJBH4IAv0kIP/nYHH0AAAAASUVORK5CYII=', 'base64');
const WEBP_LOSSY = Buffer.from('UklGRrAAAABXRUJQVlA4WAoAAAAQAAAAJwAAFwAAQUxQSBoAAAABDzD/ERFCUQMCkKN/J828TYGI/k9A10aOxlZQOCBwAAAAEAQAnQEqKAAYAD5pLJJFpCKhmAVUQAaEsQBftcpKYgPROcvY47+pXwAA/u52fAggBT9D/+Ur/ZyS5rAF83+NOimfn8MP/UARmowkSImhCUSDlH1+fiBV4Z3yz3EMo3L+P4A9zPfTMyMTXXJ2wMQAAA==', 'base64');
const WEBP_LOSSLESS = Buffer.from('UklGRi4AAABXRUJQVlA4TCIAAAAvJ8AFEA8weuMxcPMf8FDUgADk6N9JM29TIKL/E9C1kaMx', 'base64');
const JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAUDBAQEAwUEBAQFBQUGBwwIBwcHBw8LCwkMEQ8SEhEPERETFhwXExQaFRERGCEYGh0dHx8fExciJCIeJBweHx7/2wBDAQUFBQcGBw4ICA4eFBEUHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh7/wAARCAAYACgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDh67Hw58MfHHiHRoNY0fRPtNjcbvKl+1Qpu2sVPDOCOVI5FcdX2F+zr/yRvQv+3j/0olrtqzcFdHxGWYSGLquE27Wvp6o+fv8AhS/xL/6Fv/yet/8A45Wf4j+GPjjw9o0+saxon2axt9vmy/aoX27mCjhXJPLAcCvtKvPv2iv+SN67/wBu/wD6URVlGtJtI9bEZLQp0pTTd0m+nb0Pj2iiiuo+YCux8OfE7xx4e0aDR9H1v7NY2+7yovssL7dzFjyyEnlieTRRSaT3Lp1Z03eDafkaH/C6PiX/ANDJ/wCSNv8A/G6z/EfxO8ceIdGn0fWNb+02Nxt82L7LCm7awYcqgI5UHg0UUuSPY1li68lZzdvVnHUUUVRzn//Z',
  'base64',
);
const GIF = Buffer.from('R0lGODdhKAAYAIEAAAECAwAAAAAAAAAAACwAAAAAKAAYAEAINAABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatzIsaPHjyBDihxJsqTJkyhTqlzpMCAAOw==', 'base64');
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect width="40" height="24"/></svg>');

// Sahte Google: kısa bağlantı → (çerez onayı) → yer sayfası
const PLACE = 'https://www.google.com/maps/place/Berber+Mehmet/@41.0400000,29.0000000,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d41.0431234!4d29.0074321';
const hits: string[] = [];
const fakeGoogle: FetchLike = async (url) => {
  hits.push(url);
  const redirect = (to: string) => ({ status: 302, headers: { get: (n: string) => (n === 'location' ? to : null) }, text: async () => '' });
  if (url === 'https://maps.app.goo.gl/AbCdEf123') return redirect(`https://consent.google.com/ml?continue=${encodeURIComponent(PLACE)}&gl=TR`);
  if (url === 'https://maps.app.goo.gl/Sayfa') return redirect('https://www.google.com/maps?cid=123456789');
  if (url === 'https://www.google.com/maps?cid=123456789')
    return { status: 200, headers: { get: () => null }, text: async () => '<meta content="https://maps.google.com/maps/api/staticmap?center=38.4237%2C27.1428&amp;zoom=16" itemprop="image">' };
  if (url === 'https://maps.app.goo.gl/Disari') return redirect('https://kotu.example.com/maps/@41.1,29.1,17z');
  if (url === 'https://maps.app.goo.gl/Kopuk') throw new Error('ağ yok');
  return { status: 404, headers: { get: () => null }, text: async () => '' };
};

let api: Awaited<ReturnType<typeof buildApp>>;
let shop = { id: '', slug: '' };
let owner = '';
let worker = '';
let manageToken = '';

async function req(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, opts: { body?: unknown; token?: string; raw?: Buffer; type?: string } = {}) {
  const headers: Record<string, string> = opts.token ? { authorization: `Bearer ${opts.token}` } : {};
  if (opts.raw) headers['content-type'] = opts.type ?? 'application/octet-stream';
  const r = await api.inject({ method, url, payload: opts.raw ?? (opts.body as object | undefined), headers });
  const json = String(r.headers['content-type'] ?? '').includes('json');
  return { status: r.statusCode, body: json && r.body ? JSON.parse(r.body) : null, raw: r.rawPayload, headers: r.headers };
}
const login = async (email: string, password: string) => (await req('POST', '/auth/login', { body: { email, password } })).body.token as string;

before(async () => {
  api = await buildApp({ app, system, tokens, sms, mapsFetch: fakeGoogle });
  const s = await system.shop.create({
    data: { slug: `konum-${run}`, shortCode: `K${run}`.toUpperCase().slice(0, 20), name: 'Konum Berber', address: 'Moda Cd. 1, Kadıköy', subscription: { create: { status: 'TRIAL', trialEndsAt: new Date(Date.now() + 14 * 864e5) } } },
  });
  shop = { id: s.id, slug: s.slug };
  manageToken = await forShop(app, s.id).run(async (tx) => {
    const o = await tx.user.create({ data: { shopId: s.id, email: `sahip-konum-${run}@ornek.test`, passwordHash: await hashPassword('sahip12345'), name: 'Selin', role: 'OWNER' } });
    const w = await tx.user.create({ data: { shopId: s.id, email: `calisan-konum-${run}@ornek.test`, passwordHash: await hashPassword('calisan12345'), name: 'Can', role: 'STAFF' } });
    const staff = await tx.staff.create({ data: { shopId: s.id, name: 'Selin', userId: o.id } });
    await tx.staff.create({ data: { shopId: s.id, name: 'Can', userId: w.id } });
    const svc = await tx.service.create({ data: { shopId: s.id, name: 'Fön', durationMin: 30, priceMinor: 30_000 } });
    const c = await tx.customer.create({ data: { shopId: s.id, name: 'Ayşe', phone: '+905321112244' } });
    const start = new Date(Date.now() + 3 * 864e5);
    const a = await tx.appointment.create({
      data: { shopId: s.id, staffId: staff.id, serviceId: svc.id, customerId: c.id, startsAt: start, endsAt: new Date(+start + 30 * 60_000), serviceName: 'Fön', durationMin: 30, priceMinor: 30_000 },
    });
    return a.manageToken;
  });
  owner = await login(`sahip-konum-${run}@ornek.test`, 'sahip12345');
  worker = await login(`calisan-konum-${run}@ornek.test`, 'calisan12345');
});

after(async () => {
  await api.close();
  await Promise.all([app.$disconnect(), system.$disconnect()]);
});

// ───────────────────────── birim ─────────────────────────

test('resim türü ve ölçüsü dosyanın içinden okunur (PNG, JPEG, WebP); GIF ve SVG tanınmaz', () => {
  assert.deepEqual(imageInfo(PNG), { mime: 'image/png', width: 40, height: 24 });
  assert.deepEqual(imageInfo(JPEG), { mime: 'image/jpeg', width: 40, height: 24 });
  assert.deepEqual(imageInfo(WEBP_LOSSY), { mime: 'image/webp', width: 40, height: 24 });
  assert.deepEqual(imageInfo(WEBP_LOSSLESS), { mime: 'image/webp', width: 40, height: 24 });
  assert.equal(imageInfo(GIF), null);
  assert.equal(imageInfo(SVG), null);
  assert.equal(imageInfo(PNG.subarray(0, 10)), null);
});

test('Google Haritalar bağlantısı ve koordinat okunur', () => {
  assert.deepEqual(parseCoords('41.0082, 28.9784'), { latitude: 41.0082, longitude: 28.9784 });
  assert.deepEqual(parseCoords(' 41.0082 28.9784 '), { latitude: 41.0082, longitude: 28.9784 });
  assert.deepEqual(parseCoords('41,0082; 28,9784'), { latitude: 41.0082, longitude: 28.9784 });
  assert.equal(parseCoords('91, 28'), null);
  assert.equal(parseCoords('Kadıköy'), null);
  // Yerin işareti, haritanın ortasından önce gelir
  assert.deepEqual(coordsFromUrl(PLACE), { latitude: 41.043123, longitude: 29.007432 });
  assert.deepEqual(coordsFromUrl('https://www.google.com/maps/@38.4237,27.1428,15z'), { latitude: 38.4237, longitude: 27.1428 });
  assert.deepEqual(coordsFromUrl('https://maps.google.com/?q=39.92077,32.85411'), { latitude: 39.92077, longitude: 32.85411 });
  assert.deepEqual(coordsFromUrl('https://www.google.com/maps/search/?api=1&query=36.8841%2C30.7056'), { latitude: 36.8841, longitude: 30.7056 });
  assert.equal(placeName(PLACE), 'Berber Mehmet');
  for (const ok of ['https://maps.app.goo.gl/x', 'https://goo.gl/maps/x', 'https://www.google.com.tr/maps/place/x', 'https://maps.google.com/?q=1,2', 'https://g.co/kgs/abc']) {
    assert.ok(isGoogleMapsUrl(new URL(ok)), ok);
  }
  for (const bad of ['https://google.com.evil.com/maps', 'https://www.google.com/search?q=x', 'javascript:alert(1)', 'https://goo.gl/abc', 'https://user:pw@www.google.com/maps']) {
    assert.ok(!isGoogleMapsUrl(new URL(bad)), bad);
  }
});

// ───────────────────────── logo ─────────────────────────

test('logo: dükkân sahibi yükler; müşteri sayfasında ve randevu sayfasında görünür; adres her yüklemede değişir', async () => {
  const put = (raw: Buffer, type: string, token = owner) => req('PUT', '/panel/settings/logo', { token, raw, type });
  assert.equal((await put(PNG, 'image/png', worker)).status, 403, 'çalışan değiştiremez');
  assert.equal((await put(GIF, 'image/gif')).status, 415, 'GIF kabul edilmez');
  assert.equal((await put(SVG, 'image/svg+xml')).status, 415, 'SVG kabul edilmez');
  const disguised = await put(SVG, 'image/png');
  assert.deepEqual([disguised.status, disguised.body.error], [415, 'LOGO_UNSUPPORTED'], 'PNG diye gönderilen SVG');
  assert.equal((await put(JPEG, 'image/png')).body.error, 'LOGO_UNSUPPORTED', 'türü yanlış bildirilen JPEG');
  const big = Buffer.concat([PNG, Buffer.alloc(512 * 1024)]);
  assert.equal((await put(big, 'image/png')).status, 413, 'çok büyük');

  const r = await put(WEBP_LOSSY, 'image/webp');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const url1 = r.body.shop.logoUrl as string;
  assert.match(url1, /^\/public\/logos\/[0-9a-f-]{36}$/);
  const img = await req('GET', url1);
  assert.equal(img.status, 200);
  assert.equal(img.headers['content-type'], 'image/webp');
  assert.match(String(img.headers['cache-control']), /immutable/);
  assert.equal(img.headers['x-content-type-options'], 'nosniff');
  assert.deepEqual(Buffer.from(img.raw), WEBP_LOSSY);

  assert.equal((await req('GET', `/public/shops/${shop.slug}`)).body.logoUrl, url1);
  assert.equal((await req('GET', `/public/appointments/${manageToken}`)).body.shop.logoUrl, url1);

  // Yeniden yükleme: yeni adres, eskisi artık yok
  const url2 = (await put(PNG, 'image/png')).body.shop.logoUrl as string;
  assert.notEqual(url2, url1);
  assert.equal((await req('GET', url1)).status, 404);
  assert.equal((await req('GET', url2)).headers['content-type'], 'image/png');
  assert.equal(await system.shopLogo.count({ where: { shopId: shop.id } }), 1);

  // Kaldır
  assert.equal((await req('DELETE', '/panel/settings/logo', { token: worker })).status, 403);
  const del = await req('DELETE', '/panel/settings/logo', { token: owner });
  assert.equal(del.body.shop.logoUrl, null);
  assert.equal((await req('GET', url2)).status, 404);
  assert.equal((await req('GET', '/public/logos/yok')).status, 400);
  const audit = await system.auditLog.findMany({ where: { shopId: shop.id, action: { in: ['shop.logo', 'shop.logo_removed'] } } });
  assert.equal(audit.length, 3);
});

test('logo başka dükkânın tablosuna yazılamaz (RLS)', async () => {
  const other = await system.shop.create({ data: { slug: `konum-diger-${run}`, shortCode: `KD${run}`.toUpperCase().slice(0, 20), name: 'Diğer' } });
  await assert.rejects(
    forShop(app, shop.id).run((tx) => tx.shopLogo.create({ data: { shopId: other.id, mime: 'image/png', bytes: new Uint8Array(PNG), width: 40, height: 24 } })),
  );
});

// ───────────────────────── konum ─────────────────────────

test('konum: koordinat, uzun bağlantı, kısa bağlantı (çerez onayı ve yer sayfası dahil) çözülür; Google dışı reddedilir', async () => {
  const resolve = (input: string, token = owner) => req('POST', '/panel/settings/location/resolve', { token, body: { input } });
  assert.equal((await resolve('41.0082, 28.9784', worker)).status, 403);
  assert.deepEqual((await resolve('41.0082, 28.9784')).body, { latitude: 41.0082, longitude: 28.9784, mapsUrl: null, name: null });

  const long = await resolve(PLACE);
  assert.deepEqual([long.body.latitude, long.body.longitude, long.body.name], [41.043123, 29.007432, 'Berber Mehmet']);
  assert.equal(long.body.mapsUrl, PLACE);
  assert.equal(hits.length, 0, 'koordinatlı bağlantı için Google\'a gidilmez');

  const short = await resolve('maps.app.goo.gl/AbCdEf123');
  assert.equal(short.status, 200, JSON.stringify(short.body));
  assert.deepEqual([short.body.latitude, short.body.longitude, short.body.name, short.body.mapsUrl], [41.043123, 29.007432, 'Berber Mehmet', 'https://maps.app.goo.gl/AbCdEf123']);

  const page = await resolve('https://maps.app.goo.gl/Sayfa');
  assert.deepEqual([page.body.latitude, page.body.longitude], [38.4237, 27.1428], 'yer sayfasındaki harita önizlemesinden');

  assert.equal((await resolve('https://maps.app.goo.gl/Disari')).body.error, 'LOCATION_NOT_FOUND', 'Google dışına yönlendirme izlenmez');
  assert.ok(!hits.some((h) => h.includes('kotu.example.com')));
  assert.equal((await resolve('https://maps.app.goo.gl/Kopuk')).body.error, 'MAPS_LINK_UNREACHABLE');
  assert.equal((await resolve('https://ornek.com/harita')).body.error, 'MAPS_LINK_INVALID');
  assert.equal((await resolve('http://169.254.169.254/latest')).body.error, 'MAPS_LINK_INVALID', 'iç adreslere istek atılmaz');
  assert.equal((await resolve('Kadıköy Moda')).body.error, 'MAPS_LINK_INVALID');
});

test('konum: kaydedilir, müşteri sayfasında ve randevu sayfasında görünür, kaldırılır; hatalı değerler reddedilir', async () => {
  const patch = (body: object, token = owner) => req('PATCH', '/panel/settings', { token, body });
  assert.equal((await patch({ location: { latitude: 41, longitude: 29 } }, worker)).status, 403);
  assert.equal((await patch({ location: { latitude: 95, longitude: 29 } })).status, 400);
  assert.equal((await patch({ location: { latitude: 41, longitude: 29, mapsUrl: 'https://kotu.example.com/maps' } })).body.error, 'MAPS_LINK_INVALID');
  assert.equal((await patch({ location: { latitude: 41, longitude: 29, mapsUrl: 'javascript:alert(1)' } })).body.error, 'MAPS_LINK_INVALID');

  const ok = await patch({ location: { latitude: 41.0431234, longitude: 29.0074321, mapsUrl: 'https://maps.app.goo.gl/AbCdEf123' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual([ok.body.shop.latitude, ok.body.shop.longitude, ok.body.shop.mapsUrl], [41.043123, 29.007432, 'https://maps.app.goo.gl/AbCdEf123']);
  const pub = await req('GET', `/public/shops/${shop.slug}`);
  assert.deepEqual(pub.body.location, { latitude: 41.043123, longitude: 29.007432, mapsUrl: 'https://maps.app.goo.gl/AbCdEf123' });
  assert.equal(pub.body.address, 'Moda Cd. 1, Kadıköy');
  assert.deepEqual((await req('GET', `/public/appointments/${manageToken}`)).body.shop.location, pub.body.location);
  const audit = await system.auditLog.findFirst({ where: { shopId: shop.id, action: 'shop.settings' }, orderBy: { createdAt: 'desc' } });
  assert.ok(audit && JSON.stringify(audit.data).includes('latitude'));

  // Yalnızca koordinat: bağlantı boşalır
  const plain = await patch({ location: { latitude: 41.05, longitude: 29.01, mapsUrl: null } });
  assert.equal(plain.body.shop.mapsUrl, null);

  const removed = await patch({ location: null });
  assert.deepEqual([removed.body.shop.latitude, removed.body.shop.longitude, removed.body.shop.mapsUrl], [null, null, null]);
  assert.equal((await req('GET', `/public/shops/${shop.slug}`)).body.location, null);

  // Veritabanı da yarım konumu kabul etmez
  await assert.rejects(system.shop.update({ where: { id: shop.id }, data: { latitude: 41 } }));
});

test('takvim dosyası: sunucudan text/calendar; başlık, saat, adres, konum, 1 saat önce hatırlatma; iptal edilince CANCEL', async () => {
  await req('PATCH', '/panel/settings', { token: owner, body: { location: { latitude: 41.043123, longitude: 29.007432, mapsUrl: null } } });
  const r = await req('GET', `/public/appointments/${manageToken}/calendar.ics`);
  assert.equal(r.status, 200);
  assert.match(String(r.headers['content-type']), /^text\/calendar/);
  const ics = Buffer.from(r.raw).toString('utf8').replace(/\r\n /g, '');
  for (const line of ['BEGIN:VEVENT', 'SUMMARY:Fön · Konum Berber', 'LOCATION:Moda Cd. 1\\, Kadıköy', 'GEO:41.043123;29.007432', 'TRIGGER:-PT1H', 'STATUS:CONFIRMED']) {
    assert.ok(ics.includes(line), line);
  }
  assert.ok(Buffer.from(r.raw).toString('utf8').split('\r\n').every((l) => Buffer.byteLength(l) <= 75), 'satırlar 75 baytta katlanır');
  await system.appointment.update({ where: { manageToken }, data: { status: 'CANCELED' } });
  const c = Buffer.from((await req('GET', `/public/appointments/${manageToken}/calendar.ics`)).raw).toString('utf8');
  assert.ok(c.includes('METHOD:CANCEL') && c.includes('STATUS:CANCELLED') && !c.includes('VALARM'));
  assert.equal((await req('GET', '/public/appointments/yok/calendar.ics')).status, 404);
});
