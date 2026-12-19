/**
 * Web Push için sunucu anahtar çifti (VAPID).
 *
 *   npm run vapid            yeni anahtarları ekrana yazar (canlı sunucuya elle koymak için)
 *   npm run vapid -- --env   .env'de anahtar yoksa üretip ekler; varsa DOKUNMAZ
 *
 * Anahtarlar bir kez üretilir ve değiştirilmez: değişirse müşterilerin açtığı bütün bildirimler geçersiz olur.
 * Özel anahtar (VAPID_PRIVATE_KEY) gizlidir: yalnızca .env'de durur, kimseyle paylaşılmaz.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { generateVapidKeys } from '../src/notify/push';

const toEnv = process.argv.includes('--env');
const path = '.env';

if (!toEnv) {
  const k = generateVapidKeys();
  console.log(`VAPID_PUBLIC_KEY=${k.publicKey}\nVAPID_PRIVATE_KEY=${k.privateKey}\nVAPID_SUBJECT=mailto:destek@alanadiniz.com`);
  process.exit(0);
}

if (!existsSync(path)) {
  console.error('.env bulunamadı. Önce .env.example dosyasını .env olarak kopyala.');
  process.exit(1);
}
const text = readFileSync(path, 'utf8');
const eol = text.includes('\r\n') ? '\r\n' : '\n';
const value = (name: string) => text.match(new RegExp(`^${name}=(.*)$`, 'm'))?.[1]?.trim() ?? '';

if (value('VAPID_PUBLIC_KEY') && value('VAPID_PRIVATE_KEY')) {
  console.log('Bildirim anahtarları .env\'de zaten var; değiştirilmedi.');
  process.exit(0);
}
if (value('VAPID_PUBLIC_KEY') || value('VAPID_PRIVATE_KEY')) {
  console.error('.env\'de VAPID anahtarlarından yalnızca biri var. Eksik olanı tamamla ya da ikisini de silip yeniden çalıştır.');
  process.exit(1);
}

const k = generateVapidKeys();
const lines = { VAPID_PUBLIC_KEY: k.publicKey, VAPID_PRIVATE_KEY: k.privateKey, VAPID_SUBJECT: value('VAPID_SUBJECT') || 'mailto:destek@ornek.com' };
let out = text;
const missing: string[] = [];
for (const [name, v] of Object.entries(lines)) {
  const re = new RegExp(`^${name}=.*$`, 'm');
  if (re.test(out)) out = out.replace(re, `${name}=${v}`);
  else missing.push(`${name}=${v}`);
}
if (missing.length) {
  if (!out.endsWith('\n')) out += eol;
  out += [
    '',
    '# ── Bildirim (Web Push) ── npm run vapid -- --env ile üretildi.',
    '# DEĞİŞTİRME: anahtar değişirse müşterilerin açtığı bildirimler geçersiz olur. Özel anahtarı paylaşma.',
    ...missing,
    '',
  ].join(eol);
}
writeFileSync(path, out);
console.log('Bildirim anahtarları .env\'ye eklendi (VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT).');
