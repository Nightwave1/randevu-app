/**
 * Müsaitlik çekirdeği: saf fonksiyonlar (veritabanı, ağ ve saat bağımlılığı yok).
 *
 *   Müsait zaman = haftalık mesai − kapatma blokları − aktif randevular
 *
 * Kurallar
 *  • Tüm aralıklar yarı-açık [start, end) ve epoch-ms'dir: 10:00–10:30 ile 10:30–11:00 çakışmaz.
 *  • Haftalık mesai, dükkânın saat diliminde "gece yarısından itibaren dakika" olarak gelir. Kapanış gece yarısını
 *    aşabilir (en geç ertesi sabah 06:00: endMin ≤ 1800). Gece yarısından sonraki kısım o güne sayılır ("iş günü"):
 *    Cumartesi 09:00–00:30 ise Pazar 00:15'teki randevu Cumartesinin listesinde ve takviminde görünür.
 *  • Saat ızgarası yerel gece yarısına sabitlenir (09:00, 09:15, …): aralık 09:10'da başlasa da
 *    ilk saat 09:15 olur.
 */

export type Instant = number; // epoch ms

export interface Interval {
  start: number;
  end: number;
}

export interface MinuteInterval {
  startMin: number;
  endMin: number;
}

export interface WeeklyDay {
  isOpen: boolean;
  intervals: MinuteInterval[];
}

export const MIN = 60_000;

/** Yeni açılan bir günün varsayılan mesaisi: 09:00–19:00 */
export const DEFAULT_OPEN: MinuteInterval[] = [{ startMin: 9 * 60, endMin: 19 * 60 }];

/** Mesai gece yarısını en çok bu kadar aşabilir (ertesi sabah 06:00). */
export const OVERNIGHT_MAX_MIN = 6 * 60;
/** Bir günün kapanışı en geç: 1440 + 360 (ertesi gün 06:00) */
export const DAY_END_MAX = 24 * 60 + OVERNIGHT_MAX_MIN;

// ───────────────────────── Saat dilimi yardımcıları (bağımlılıksız, Intl tabanlı) ─────────────────────────

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(tz, f);
  }
  return f;
}

function wallParts(utc: Instant, tz: string) {
  const out: Record<string, number> = {};
  for (const p of formatter(tz).formatToParts(new Date(utc))) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return out as { year: number; month: number; day: number; hour: number; minute: number; second: number };
}

/** Verilen anda saat diliminin UTC'den farkı (ms). */
export function tzOffsetMs(utc: Instant, tz: string): number {
  const w = wallParts(utc, tz);
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) - Math.floor(utc / 1000) * 1000;
}

/**
 * Yerel duvar saati → UTC anı. date = 'YYYY-MM-DD' (dükkânın yerel tarihi), minutes = gece yarısından
 * dakika (1440 = ertesi gün 00:00). İki geçişli düzeltme yaz saati sınırlarında da doğru sonucu verir;
 * var olmayan yerel saat (ileri alma boşluğu) bir sonraki geçerli ana kayar.
 */
export function localToUtc(date: string, minutes: number, tz: string): Instant {
  const [y, m, d] = date.split('-').map(Number);
  const naive = Date.UTC(y, m - 1, d, 0, minutes);
  const guess = naive - tzOffsetMs(naive, tz);
  return naive - tzOffsetMs(guess, tz);
}

export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** ISO haftanın günü: 1 = Pazartesi … 7 = Pazar */
export function isoWeekday(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  const js = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return js === 0 ? 7 : js;
}

/** Bir UTC anının dükkândaki yerel tarihi ('YYYY-MM-DD'). */
export function localDateOf(utc: Instant, tz: string): string {
  const w = wallParts(utc, tz);
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${String(w.year).padStart(4, '0')}-${p2(w.month)}-${p2(w.day)}`;
}

/** Yerel günün [00:00, ertesi gün 00:00) aralığı. Yaz saati geçiş günlerinde 23 ya da 25 saattir. */
export function dayBounds(date: string, tz: string): Interval {
  return { start: localToUtc(date, 0, tz), end: localToUtc(addDays(date, 1), 0, tz) };
}

// ───────────────────────── Gece yarısını aşan mesai ("iş günü") ─────────────────────────

/** Haftanın her günü (1–7) için mesainin ertesi güne taşan kısmı (dakika; 0 = taşmıyor). Dizi 8 elemanlı, [0] boş. */
export type Tails = number[];

export function overnightTails(rows: { weekday: number; isOpen: boolean; intervals: MinuteInterval[] }[]): Tails {
  const tails = Array<number>(8).fill(0);
  for (const r of rows) {
    if (!r.isOpen) continue;
    const end = Math.max(0, ...r.intervals.map((i) => i.endMin));
    tails[r.weekday] = Math.max(tails[r.weekday], Math.min(OVERNIGHT_MAX_MIN, Math.max(0, end - 24 * 60)));
  }
  return tails;
}

/** Anın iş günü: gece yarısından sonra, önceki günün taşan mesaisi içinde kalan an önceki güne sayılır. */
export function businessDate(utc: Instant, tz: string, tails: Tails): string {
  const date = localDateOf(utc, tz);
  const prev = addDays(date, -1);
  const minute = (utc - localToUtc(date, 0, tz)) / MIN;
  return minute < tails[isoWeekday(prev)] ? prev : date;
}

/** İş gününün [başlangıç, bitiş) aralığı: önceki günün taşan kısmından sonra başlar, bu günün taşan kısmıyla biter. */
export function businessBounds(date: string, tz: string, tails: Tails): Interval {
  return {
    start: localToUtc(date, tails[isoWeekday(addDays(date, -1))], tz),
    end: localToUtc(addDays(date, 1), tails[isoWeekday(date)], tz),
  };
}

// ───────────────────────── Aralık aritmetiği ─────────────────────────

/** Sıralar, boşları atar, çakışan ve bitişik aralıkları birleştirir. Girdiyi değiştirmez. */
export function normalize(list: Interval[]): Interval[] {
  const sorted = list.filter((i) => i.end > i.start).sort((a, b) => a.start - b.start);
  const out: Interval[] = [];
  for (const i of sorted) {
    const last = out[out.length - 1];
    if (last && i.start <= last.end) last.end = Math.max(last.end, i.end);
    else out.push({ start: i.start, end: i.end });
  }
  return out;
}

/** base − cuts */
export function subtract(base: Interval[], cuts: Interval[]): Interval[] {
  const c = normalize(cuts);
  const out: Interval[] = [];
  for (const b of normalize(base)) {
    let cur = b.start;
    for (const x of c) {
      if (x.end <= cur) continue;
      if (x.start >= b.end) break;
      if (x.start > cur) out.push({ start: cur, end: x.start });
      cur = Math.max(cur, x.end);
      if (cur >= b.end) break;
    }
    if (cur < b.end) out.push({ start: cur, end: b.end });
  }
  return out;
}

/** a ∩ b */
export function intersect(a: Interval[], b: Interval[]): Interval[] {
  const A = normalize(a);
  const B = normalize(b);
  const out: Interval[] = [];
  let i = 0;
  let j = 0;
  while (i < A.length && j < B.length) {
    const start = Math.max(A[i].start, B[j].start);
    const end = Math.min(A[i].end, B[j].end);
    if (start < end) out.push({ start, end });
    if (A[i].end < B[j].end) i++;
    else j++;
  }
  return out;
}

// ───────────────────────── Katman 1: haftalık mesai ─────────────────────────

const asMinutes = (d: WeeklyDay): Interval[] => d.intervals.map((i) => ({ start: i.startMin, end: i.endMin }));

/**
 * Haftalık kurallardan o günün açık aralıkları (dakika cinsinden).
 *  • dükkân satırı yok ya da kapalı → kapalı
 *  • çalışan satırı yok            → dükkân mesaisini devral
 *  • çalışan satırı kapalı         → çalışan o gün izinli
 *  • çalışan satırı açık           → dükkân ∩ çalışan
 */
export function weeklyOpenMinutes(shopDay?: WeeklyDay, staffDay?: WeeklyDay): Interval[] {
  if (!shopDay || !shopDay.isOpen) return [];
  const shop = asMinutes(shopDay);
  if (!staffDay) return normalize(shop);
  if (!staffDay.isOpen) return [];
  return intersect(shop, asMinutes(staffDay));
}

// ───────────────────────── Müsaitlik ─────────────────────────

export interface DayInput {
  date: string; // dükkânın yerel tarihi
  tz: string;
  shopDay?: WeeklyDay; // haftanın o gününe ait dükkân satırı
  staffDay?: WeeklyDay; // haftanın o gününe ait çalışan satırı
  blocks: Interval[]; // dükkân geneli + bu çalışanın kapatmaları (günle kesişenler)
  busy: Interval[]; // bu çalışanın aktif randevuları (günle kesişenler)
}

/** O gün için serbest aralıklar: mesai − kapatmalar − randevular. */
export function freeIntervals(d: DayInput): Interval[] {
  const open = weeklyOpenMinutes(d.shopDay, d.staffDay).map((m) => ({
    start: localToUtc(d.date, m.start, d.tz),
    end: localToUtc(d.date, m.end, d.tz),
  }));
  return subtract(open, [...d.blocks, ...d.busy]);
}

export interface SlotRules {
  durationMin: number;
  stepMin: number;
  notBefore?: Instant; // şimdi + en kısa bekleme
  notAfter?: Instant; // randevu ufku
}

/** Serbest aralıklardan, hizmet süresinin sığdığı ve ızgaraya oturan başlangıç anları. */
export function generateSlots(free: Interval[], date: string, tz: string, r: SlotRules): Instant[] {
  if (!(r.stepMin > 0) || !(r.durationMin > 0)) throw new RangeError('stepMin ve durationMin > 0 olmalı');
  const step = r.stepMin * MIN;
  const dur = r.durationMin * MIN;
  const anchor = localToUtc(date, 0, tz);
  const out: Instant[] = [];
  for (const f of free) {
    const from = Math.max(f.start, r.notBefore ?? f.start);
    let t = anchor + Math.ceil((from - anchor) / step) * step;
    for (; t + dur <= f.end; t += step) {
      if (r.notAfter !== undefined && t > r.notAfter) return out;
      out.push(t);
    }
  }
  return out;
}

/**
 * Randevu kaydedilmeden hemen önce, kilit altında ve taze veriyle çağrılan YETKİLİ kontrol.
 * Müşteri ekranındaki liste ile aynı fonksiyonlardan geçer: ekranda görünen = alınabilen.
 */
export function isSlotBookable(d: DayInput, start: Instant, r: SlotRules): boolean {
  return generateSlots(freeIntervals(d), d.date, d.tz, r).includes(start);
}

// ───────────────────────── Kapatma yardımcıları ─────────────────────────

/** Haftanın belirli gününe (1–7, dükkânın yerel saatiyle) düşen kayıtlar. */
export function onWeekday<T>(items: T[], weekday: number, tz: string, startOf: (t: T) => Instant): T[] {
  return items.filter((t) => isoWeekday(localDateOf(startOf(t), tz)) === weekday);
}

export interface BlockSpan extends Interval {
  id: string;
}

export interface ReopenPlan {
  remove: string[]; // silinecek blok id'leri
  create: (Interval & { from: string })[]; // kalan parçalar (from = kaynak blok; tür ve açıklama oradan kopyalanır)
}

/** Kapalı bir aralığın bir kısmını yeniden açar: tüm gün kapalıyken 12:00–14:00 açılırsa iki parça kalır. */
export function reopenRange(blocks: BlockSpan[], range: Interval): ReopenPlan {
  const plan: ReopenPlan = { remove: [], create: [] };
  for (const b of blocks) {
    if (b.end <= range.start || b.start >= range.end) continue;
    plan.remove.push(b.id);
    if (b.start < range.start) plan.create.push({ from: b.id, start: b.start, end: range.start });
    if (b.end > range.end) plan.create.push({ from: b.id, start: range.end, end: b.end });
  }
  return plan;
}
