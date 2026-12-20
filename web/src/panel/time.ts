// Takvim ekranı için dakika ve aralık hesapları. "Dakika" = dükkânın yerel gece yarısından geçen dakika.

export type Range = { startMin: number; endMin: number };

/** Kapanış gece yarısını aşabilir: en geç ertesi sabah 06:00 */
export const DAY_END_MAX = 24 * 60 + 6 * 60;

/** "09:30". Gece yarısı ve sonrası saat gibi yazılır: 1440 → "00:00", 1470 → "00:30" ("24:00" yok). */
export function hhmm(min: number): string {
  const m = Math.max(0, Math.min(DAY_END_MAX, Math.round(min))) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** Kapanış / bitiş seçeneğinin yazısı: gece yarısından sonrası belli olsun ("00:30 (gece)"). */
export function endLabel(min: number): string {
  if (min === 1440) return '00:00 (gece yarısı)';
  return min > 1440 ? `${hhmm(min)} (gece)` : hhmm(min);
}

/** Kapanış seçenekleri: açılıştan 15 dk sonrasından ertesi sabah 06:00'ya kadar (seçili değer listede yoksa o da). */
export function endOptions(startMin: number, current: number): number[] {
  const out: number[] = [];
  for (let m = Math.max(15, Math.floor(startMin / 15) * 15 + 15); m <= DAY_END_MAX; m += 15) out.push(m);
  if (!out.includes(current)) out.push(current);
  return out.sort((a, b) => a - b);
}

/** "09:00 – 12:30, 13:30 – 19:00" */
export function rangesText(rs: Range[]): string {
  return rs.map((r) => `${hhmm(r.startMin)} – ${hhmm(r.endMin)}`).join(', ');
}

/** İki aralık listesinin kesişimi (çalışanın kendi saatleri ∩ dükkân saatleri). */
export function intersect(a: Range[], b: Range[]): Range[] {
  const out: Range[] = [];
  for (const x of a)
    for (const y of b) {
      const s = Math.max(x.startMin, y.startMin);
      const e = Math.min(x.endMin, y.endMin);
      if (s < e) out.push({ startMin: s, endMin: e });
    }
  return out.sort((p, q) => p.startMin - q.startMin);
}

/** [lo, hi] içinde, verilen açık aralıkların dışında kalan boşluklar (öğle arası, mesai öncesi/sonrası). */
export function gaps(open: Range[], lo: number, hi: number): Range[] {
  const out: Range[] = [];
  let cur = lo;
  for (const r of [...open].sort((p, q) => p.startMin - q.startMin)) {
    if (r.startMin > cur) out.push({ startMin: cur, endMin: Math.min(r.startMin, hi) });
    cur = Math.max(cur, r.endMin);
  }
  if (cur < hi) out.push({ startMin: cur, endMin: hi });
  return out.filter((g) => g.endMin > g.startMin && g.startMin < hi);
}

/** Bir anın, verilen günün başlangıcına göre dakikası (gün sınırları sunucudan gelir; saat dilimi doğru). */
export function minuteIn(iso: string, dayStartIso: string): number {
  return (Date.parse(iso) - Date.parse(dayStartIso)) / 60_000;
}

/** 15 dakikalık seçenekler: [from, to] */
export function quarterOptions(from = 0, to = 1440): number[] {
  const out: number[] = [];
  for (let m = from; m <= to; m += 15) out.push(m);
  return out;
}

export const roundUp = (min: number, step = 15) => Math.ceil(min / step) * step;
export const roundDown = (min: number, step = 30) => Math.floor(min / step) * step;
