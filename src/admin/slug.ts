/**
 * Dükkân adresi (slug) ve QR kısa kodu.
 *   "Berber Mehmet Çağlar" → "berber-mehmet-caglar"
 */
import { randomInt } from 'node:crypto';

const TR: Record<string, string> = { ç: 'c', ğ: 'g', ı: 'i', i: 'i', ö: 'o', ş: 's', ü: 'u', â: 'a', î: 'i', û: 'u' };

/** Sayfa yönlendiricisinin ayırdığı adlar (web/src/router.ts ile aynı) ve karışıklık yaratacak birkaç ad. */
export const RESERVED_SLUGS = new Set([
  'public', 'icons', 'sw.js', 'q', 'r', 'api', 'panel', 'admin', 'ekran', 'board', 'auth',
  'health', 'manifest.webmanifest', 'favicon.ico', 'robots.txt', 'assets', 'static', 'yardim', 'destek',
]);

export function slugify(name: string): string {
  return name
    .toLocaleLowerCase('tr-TR')
    .replace(/[çğıiöşüâîû]/g, (c) => TR[c] ?? c)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
}

/** Geçersizse nedenini, geçerliyse null döner. */
export function slugProblem(slug: string): string | null {
  if (slug.length < 3) return 'En az 3 karakter olmalı';
  if (slug.length > 40) return 'En fazla 40 karakter olmalı';
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return 'Yalnızca küçük harf, rakam ve tire (başta ve sonda tire olmadan)';
  if (RESERVED_SLUGS.has(slug)) return 'Bu ad sistemde kullanılıyor';
  return null;
}

/** QR'a gömülen, hiç değişmeyen kısa kod: karıştırılan harfler (0/O, 1/I/L) yok. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function randomShortCode(length = 6): string {
  let s = '';
  for (let i = 0; i < length; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return s;
}

/** Yeni dükkân sahibine verilen ilk şifre: okunması ve yazdırılması kolay, 12 karakter. */
export function temporaryPassword(): string {
  const a = 'abcdefghjkmnpqrstuvwxyz';
  const d = '23456789';
  const pick = (set: string, n: number) => Array.from({ length: n }, () => set[randomInt(set.length)]).join('');
  return `${pick(a, 4)}-${pick(d, 4)}-${pick(a, 2)}${pick(d, 2)}`;
}
