// Tarih, saat, para ve telefon biçimleri. Saatler her zaman DÜKKÂNIN saat diliminde gösterilir;
// telefonun saat dilimi farklı olsa da (yurt dışındaki müşteri) randevu saati doğru görünür.

const WEEKDAY_SHORT = ['Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt', 'Paz'];

/** "YYYY-AA-GG" + n gün */
export function addDays(ymd: string, n: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** ISO haftanın günü: 1 = Pazartesi … 7 = Pazar */
export function isoWeekday(ymd: string): number {
  const [y, m, d] = ymd.split('-').map(Number);
  const w = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return w === 0 ? 7 : w;
}

export const weekdayShort = (ymd: string) => WEEKDAY_SHORT[isoWeekday(ymd) - 1];
export const dayOfMonth = (ymd: string) => String(Number(ymd.slice(8, 10)));

const cache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string, opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = tz + JSON.stringify(opts);
  let f = cache.get(key);
  if (!f) cache.set(key, (f = new Intl.DateTimeFormat('tr-TR', { timeZone: tz, ...opts })));
  return f;
}

/** "09:30" */
export function timeOf(iso: string, tz: string): string {
  return fmt(tz, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
}

/** Dükkânın saatine göre saat (0–23), sabah/öğleden sonra gruplaması için. */
export function hourOf(iso: string, tz: string): number {
  return Number(fmt(tz, { hour: '2-digit', hourCycle: 'h23' }).format(new Date(iso)));
}

/** Dükkânın yerel tarihi "YYYY-AA-GG" */
export function localDateOf(iso: string, tz: string): string {
  const parts = fmt(tz, { year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** "18 Aralık Cuma" (YYYY-AA-GG için) */
export function dayLong(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return fmt('UTC', { day: 'numeric', month: 'long', weekday: 'long' }).format(new Date(Date.UTC(y, m - 1, d, 12)));
}

/** "18 Aralık Cuma, 09:30" */
export function dateTimeLong(iso: string, tz: string): string {
  return `${dayLong(localDateOf(iso, tz))}, ${timeOf(iso, tz)}`;
}

/** "Bugün", "Yarın" ya da "Cuma" */
export function relativeDay(ymd: string, today: string): string {
  if (ymd === today) return 'Bugün';
  if (ymd === addDays(today, 1)) return 'Yarın';
  return dayLong(ymd).split(' ').pop() ?? '';
}

export function money(minor: number, currency: string): string {
  const whole = minor % 100 === 0;
  return new Intl.NumberFormat('tr-TR', {
    style: 'currency',
    currency,
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  }).format(minor / 100);
}

/** "499,90" / "1.250" / "1250.5" / "₺ 499" → kuruş; geçersizse null. */
export function parseMoney(input: string): number | null {
  let s = input.replace(/[₺\s]/g, '');
  if (!s) return null;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  return Math.round(Number(s) * 100);
}

/** Kuruşu düzenleme kutusu için: 40000 → "400", 49990 → "499,90" */
export const moneyInput = (minor: number) => (minor % 100 === 0 ? String(minor / 100) : (minor / 100).toFixed(2).replace('.', ','));

/** Sunucudaki kuralın aynısı: Türk cep numarasını +905XXXXXXXXX biçimine çevirir; geçersizse null. */
export function normalizeTrMobile(input: string): string | null {
  let d = input.trim().replace(/[\s()\-.]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  else if (d.startsWith('00')) d = d.slice(2);
  if (!/^\d+$/.test(d)) return null;
  if (d.length === 12 && d.startsWith('90')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^5\d{9}$/.test(d) ? `+90${d}` : null;
}

/** "+905551234567" → "0555 123 45 67" */
export function prettyPhone(e164: string): string {
  const d = e164.replace(/^\+90/, '');
  if (!/^\d{10}$/.test(d)) return e164;
  return `0${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6, 8)} ${d.slice(8)}`;
}

/** Takvime eklemek için .ics dosyası indirir (iPhone'da doğrudan Takvim açılır). */
export function downloadIcs(p: { id: string; title: string; startsAt: string; endsAt: string; location?: string | null; url: string }) {
  const stamp = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/[,;]/g, (c) => `\\${c}`).replace(/\n/g, '\\n');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//oleumsrandevu//randevu//TR',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:${p.id}@oleumsrandevu.app`,
    `DTSTAMP:${stamp(new Date().toISOString())}`,
    `DTSTART:${stamp(p.startsAt)}`,
    `DTEND:${stamp(p.endsAt)}`,
    `SUMMARY:${esc(p.title)}`,
    ...(p.location ? [`LOCATION:${esc(p.location)}`] : []),
    `DESCRIPTION:${esc(`Randevunu görmek ya da iptal etmek için: ${p.url}`)}`,
    `URL:${p.url}`,
    'BEGIN:VALARM',
    'TRIGGER:-PT1H',
    'ACTION:DISPLAY',
    `DESCRIPTION:${esc(p.title)}`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  const blob = new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/calendar;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'randevu.ics';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

// ───────────────────────── Türkçe ekler (özel isimler) ─────────────────────────

const VOWELS = 'aeıioöuü';
function lastVowel(word: string): string {
  const w = word.toLocaleLowerCase('tr-TR');
  for (let i = w.length - 1; i >= 0; i--) if (VOWELS.includes(w[i])) return w[i];
  return 'e';
}
const endsWithVowel = (word: string) => VOWELS.includes(word.toLocaleLowerCase('tr-TR').slice(-1));

/** İlgi hâli: Emre'nin, Kaan'ın, Ali'nin, Onur'un */
export function genitive(name: string): string {
  const v = lastVowel(name);
  const suffix = 'aı'.includes(v) ? 'ın' : 'ei'.includes(v) ? 'in' : 'ou'.includes(v) ? 'un' : 'ün';
  return `${name}'${endsWithVowel(name) ? 'n' : ''}${suffix}`;
}

/** Yönelme hâli: Emre'ye, Kaan'a, Ali'ye, Onur'a */
export function dative(name: string): string {
  const v = lastVowel(name);
  const suffix = 'aıou'.includes(v) ? 'a' : 'e';
  return `${name}'${endsWithVowel(name) ? 'y' : ''}${suffix}`;
}
