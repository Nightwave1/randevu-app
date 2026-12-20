/**
 * Takvim dosyası (iCalendar, RFC 5545). iPhone'da Safari bu dosyayı sunucudan açınca "Takvime Ekle" penceresini
 * gösterir; bilgisayarda Outlook / Apple Takvim açar. Android'de Google Takvim .ics açmadığı için müşteri sayfası orada
 * Google Takvim'in "etkinlik ekle" bağlantısını kullanır (web/src/calendar.ts).
 */
export interface IcsEvent {
  uid: string;
  start: Date;
  end: Date;
  title: string;
  location?: string | null;
  geo?: { latitude: number; longitude: number } | null;
  description?: string | null;
  url?: string | null;
  canceled?: boolean;
}

const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/[,;]/g, (c) => `\\${c}`).replace(/\r?\n/g, '\\n');

/** 75 baytı aşan satırlar katlanır (UTF-8 karakter ortasından bölünmez). */
function fold(line: string): string {
  const out: string[] = [];
  let cur = '';
  let bytes = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    if (bytes + n > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = '';
      bytes = 0;
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

export function buildIcs(e: IcsEvent, now = new Date()): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//oleumsrandevu//randevu//TR',
    'CALSCALE:GREGORIAN',
    `METHOD:${e.canceled ? 'CANCEL' : 'PUBLISH'}`,
    'BEGIN:VEVENT',
    `UID:${e.uid}@oleumsrandevu.app`,
    `DTSTAMP:${stamp(now)}`,
    `DTSTART:${stamp(e.start)}`,
    `DTEND:${stamp(e.end)}`,
    `SUMMARY:${esc(e.title)}`,
    ...(e.location ? [`LOCATION:${esc(e.location)}`] : []),
    ...(e.geo ? [`GEO:${e.geo.latitude};${e.geo.longitude}`] : []),
    ...(e.description ? [`DESCRIPTION:${esc(e.description)}`] : []),
    ...(e.url ? [`URL:${e.url}`] : []),
    `STATUS:${e.canceled ? 'CANCELLED' : 'CONFIRMED'}`,
    ...(e.canceled
      ? []
      : ['BEGIN:VALARM', 'TRIGGER:-PT1H', 'ACTION:DISPLAY', `DESCRIPTION:${esc(e.title)}`, 'END:VALARM']),
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.map(fold).join('\r\n') + '\r\n';
}
