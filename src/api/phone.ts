/**
 * Türk cep telefonu numarasını E.164 biçimine çevirir; geçersizse null döner.
 *   "0532 123 45 67", "5321234567", "+90 (532) 123-45-67", "0090532…" → "+905321234567"
 */
export function normalizeTrMobile(input: string): string | null {
  let d = input.trim().replace(/[\s()\-.]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  else if (d.startsWith('00')) d = d.slice(2);
  if (!/^\d+$/.test(d)) return null;
  if (d.length === 12 && d.startsWith('90')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^5\d{9}$/.test(d) ? `+90${d}` : null;
}

/**
 * Dükkân telefonu: cep ya da sabit hat (Türkiye alan kodları 2xx, 3xx, 4xx, 5xx, 8xx). Uluslararası "+" ile
 * başlayan numara olduğu gibi (yalnızca rakam) kabul edilir. Geçersizse null.
 *   "0212 555 66 77" → "+902125556677", "444 1 234" (çağrı merkezi) → "+904441234"
 */
export function normalizeShopPhone(input: string): string | null {
  let d = input.trim().replace(/[\s()\-.]/g, '');
  const international = d.startsWith('+') || d.startsWith('00');
  if (d.startsWith('+')) d = d.slice(1);
  else if (d.startsWith('00')) d = d.slice(2);
  if (!/^\d+$/.test(d)) return null;
  if (d.startsWith('90') && d.length === 12) d = d.slice(2);
  else if (d.startsWith('0') && d.length === 11) d = d.slice(1);
  else if (international && !d.startsWith('90')) return d.length >= 8 && d.length <= 15 ? `+${d}` : null;
  if (/^444\d{4}$/.test(d)) return `+90${d}`; // 444 hatları alan kodsuz
  return /^[2-58]\d{9}$/.test(d) ? `+90${d}` : null;
}
