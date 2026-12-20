// Çalıştırma: node --test src/availability.test.ts
// Node ≥ 22.18 .ts dosyalarını doğrudan çalıştırır; bu yüzden import'larda .ts uzantısı var.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MIN,
  addDays,
  businessBounds,
  businessDate,
  dayBounds,
  freeIntervals,
  generateSlots,
  intersect,
  isSlotBookable,
  isoWeekday,
  localDateOf,
  localToUtc,
  normalize,
  onWeekday,
  overnightTails,
  reopenRange,
  subtract,
  tzOffsetMs,
} from './availability.ts';
import type { DayInput, Interval, WeeklyDay } from './availability.ts';

const IST = 'Europe/Istanbul';
const SUN = '2026-11-08';
const MON = '2026-11-09';

const hm = (s: string) => {
  const [h, m] = s.split(':').map(Number);
  return h * 60 + m;
};
const at = (date: string, s: string, tz = IST) => localToUtc(date, hm(s), tz);
const span = (date: string, a: string, b: string, tz = IST): Interval => ({ start: at(date, a, tz), end: at(date, b, tz) });
const day = (open: boolean, ...r: [string, string][]): WeeklyDay => ({
  isOpen: open,
  intervals: r.map(([a, b]) => ({ startMin: hm(a), endMin: hm(b) })),
});
const hhmm = (list: number[], tz = IST) => {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return list.map((t) => f.format(new Date(t)));
};
const input = (over: Partial<DayInput> = {}): DayInput => ({
  date: MON,
  tz: IST,
  shopDay: day(true, ['09:00', '19:00']),
  blocks: [],
  busy: [],
  ...over,
});
const slots = (d: DayInput, durationMin = 30, extra = {}) =>
  hhmm(generateSlots(freeIntervals(d), d.date, d.tz, { durationMin, stepMin: 15, ...extra }), d.tz);

// ───────────────────────── Saat dilimi ─────────────────────────

test('İstanbul UTC+3: yerel 09:00 = 06:00Z', () => {
  assert.equal(tzOffsetMs(Date.UTC(2026, 10, 9, 12), IST), 3 * 60 * MIN);
  assert.equal(at(MON, '09:00'), Date.UTC(2026, 10, 9, 6, 0));
});

test('yaz saati geçiş günlerinde gün uzunluğu (Berlin): 23 / 24 / 25 saat', () => {
  const h = (d: string) => {
    const b = dayBounds(d, 'Europe/Berlin');
    return (b.end - b.start) / (60 * MIN);
  };
  assert.equal(h('2026-03-29'), 23);
  assert.equal(h('2026-10-25'), 25);
  assert.equal(h('2026-06-15'), 24);
});

test('haftanın günü, tarih kaydırma, yerel tarih', () => {
  assert.equal(isoWeekday(MON), 1);
  assert.equal(isoWeekday(SUN), 7);
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(localDateOf(Date.UTC(2026, 10, 9, 22, 30), IST), '2026-11-10'); // 22:30Z = ertesi gün 01:30 yerel
});

// ───────────────────────── Katman 1: haftalık mesai ─────────────────────────

test('haftalık kapalı gün: "her Pazar" tek bayrakla kapanır', () => {
  assert.deepEqual(freeIntervals(input({ date: SUN, shopDay: day(false, ['09:00', '19:00']) })), []);
  assert.deepEqual(freeIntervals(input({ date: SUN, shopDay: undefined })), []);
  assert.equal(slots(input({ date: SUN, shopDay: day(false, ['09:00', '19:00']) })).length, 0);
});

test('bölünmüş mesai (öğle arası)', () => {
  const d = input({ shopDay: day(true, ['09:00', '12:00'], ['13:00', '19:00']) });
  assert.deepEqual(freeIntervals(d), [span(MON, '09:00', '12:00'), span(MON, '13:00', '19:00')]);
});

test('çalışan mesaisi: dükkânla kesişir, satır yoksa devralır, kapalıysa izinli', () => {
  assert.deepEqual(freeIntervals(input({ staffDay: day(true, ['12:00', '20:00']) })), [span(MON, '12:00', '19:00')]);
  assert.deepEqual(freeIntervals(input({ staffDay: undefined })), [span(MON, '09:00', '19:00')]);
  assert.deepEqual(freeIntervals(input({ staffDay: day(false) })), []);
});

// ───────────────────────── Katman 2: anlık kapatma ─────────────────────────

test('saat aralığı kapatma: 14:00–16:00', () => {
  const s = slots(input({ blocks: [span(MON, '14:00', '16:00')] }));
  assert.ok(s.includes('13:30')); // 13:30–14:00 sığar
  assert.ok(!s.includes('13:45')); // 13:45–14:15 kapalı alana taşar
  assert.ok(!s.includes('14:00') && !s.includes('15:45'));
  assert.ok(s.includes('16:00'));
});

test('dokümandaki örnek: mesai + kapatma + randevu → 27 saat', () => {
  const s = slots(input({ blocks: [span(MON, '14:00', '16:00')], busy: [span(MON, '10:00', '10:30')] }));
  assert.equal(s.length, 27);
  assert.deepEqual(s.slice(0, 4), ['09:00', '09:15', '09:30', '10:30']);
  assert.equal(s.at(-1), '18:30');
});

test('tam gün kapatma = yerel günün sınırları', () => {
  const d = input({ blocks: [dayBounds(MON, IST)] });
  assert.deepEqual(freeIntervals(d), []);
  assert.equal(slots(d).length, 0);
});

test('birden çok gün süren kapatma (hastalık) her günü kapatır', () => {
  const block = { start: at(SUN, '00:00'), end: at('2026-11-12', '00:00') };
  for (const date of [MON, '2026-11-10', '2026-11-11']) assert.deepEqual(freeIntervals(input({ date, blocks: [block] })), []);
  assert.notDeepEqual(freeIntervals(input({ date: '2026-11-12', blocks: [block] })), []);
});

test('randevular dolu sayılır; bitişik saatler çakışmaz (yarı-açık)', () => {
  const s = slots(input({ busy: [span(MON, '10:00', '10:30')] }));
  assert.ok(s.includes('09:30')); // 09:30–10:00 randevuya bitişik
  assert.ok(!s.includes('10:00') && !s.includes('10:15'));
  assert.ok(s.includes('10:30'));
});

// ───────────────────────── Saat üretimi ─────────────────────────

test('ızgara yerel gece yarısına hizalanır', () => {
  const s = slots(input({ blocks: [span(MON, '09:00', '09:10')] }));
  assert.equal(s[0], '09:15');
});

test('notBefore (şimdi + bekleme) ve notAfter (ufuk)', () => {
  assert.equal(slots(input(), 30, { notBefore: at(MON, '12:07') })[0], '12:15');
  const s = slots(input(), 30, { notAfter: at(MON, '10:00') });
  assert.equal(s[s.length - 1], '10:00');
});

test('geçersiz kural reddedilir', () => {
  assert.throws(() => generateSlots([], MON, IST, { durationMin: 0, stepMin: 15 }), RangeError);
  assert.throws(() => generateSlots([], MON, IST, { durationMin: 30, stepMin: 0 }), RangeError);
});

test('isSlotBookable: kapatma gelince aynı saat artık alınamaz (yarış kontrolü)', () => {
  const rules = { durationMin: 30, stepMin: 15 };
  const start = at(MON, '15:00');
  assert.equal(isSlotBookable(input(), start, rules), true);
  assert.equal(isSlotBookable(input({ blocks: [span(MON, '14:30', '15:15')] }), start, rules), false);
  assert.equal(isSlotBookable(input({ busy: [span(MON, '15:00', '15:30')] }), start, rules), false);
  assert.equal(isSlotBookable(input(), at(MON, '15:07'), rules), false); // ızgara dışı
});

// ───────────────────────── Yeniden açma / haftanın günü ─────────────────────────

test('reopenRange: tüm gün kapalıyken 12:00–14:00 açılınca iki parça kalır', () => {
  const day0 = dayBounds(MON, IST);
  const plan = reopenRange(
    [
      { id: 'b1', ...day0 },
      { id: 'b2', ...span('2026-11-10', '10:00', '11:00') }, // ilgisiz blok
    ],
    span(MON, '12:00', '14:00'),
  );
  assert.deepEqual(plan.remove, ['b1']);
  assert.deepEqual(plan.create, [
    { from: 'b1', start: day0.start, end: at(MON, '12:00') },
    { from: 'b1', start: at(MON, '14:00'), end: day0.end },
  ]);
});

test('onWeekday: yerel saate göre sınıflar (UTC tarihine göre değil)', () => {
  const items = [
    { id: 'pzr', at: at(SUN, '10:00') },
    { id: 'pzt-gece', at: at(MON, '00:30') }, // UTC'de hâlâ Pazar 21:30Z
  ];
  assert.deepEqual(onWeekday(items, 7, IST, (x) => x.at).map((x) => x.id), ['pzr']);
  assert.deepEqual(onWeekday(items, 1, IST, (x) => x.at).map((x) => x.id), ['pzt-gece']);
});

// ───────────────────────── Aralık aritmetiği: kaba kuvvetle karşılaştırma ─────────────────────────

const N = 48;
const lcg = (seed: number) => {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
};
const randList = (r: () => number): Interval[] =>
  Array.from({ length: Math.floor(r() * 5) }, () => {
    const a = Math.floor(r() * N);
    return { start: a, end: Math.min(a + 1 + Math.floor(r() * 10), N) };
  }).filter((i) => i.end > i.start);
const bits = (l: Interval[]) => {
  const b = new Array<boolean>(N).fill(false);
  for (const i of l) for (let t = i.start; t < i.end; t++) b[t] = true;
  return b;
};
const fromBits = (b: boolean[]): Interval[] => {
  const out: Interval[] = [];
  let s = -1;
  for (let t = 0; t <= N; t++) {
    const on = t < N && b[t];
    if (on && s < 0) s = t;
    if (!on && s >= 0) {
      out.push({ start: s, end: t });
      s = -1;
    }
  }
  return out;
};

test('normalize / subtract / intersect: 1000 rastgele durumda bit dizisi referansıyla birebir', () => {
  const r = lcg(42);
  for (let k = 0; k < 1000; k++) {
    const A = randList(r);
    const B = randList(r);
    const a = bits(A);
    const b = bits(B);
    const snapshot = JSON.stringify(A);
    assert.deepEqual(normalize(A), fromBits(a));
    assert.equal(JSON.stringify(A), snapshot, 'girdi değiştirilmemeli');
    assert.deepEqual(subtract(A, B), fromBits(a.map((x, i) => x && !b[i])));
    assert.deepEqual(intersect(A, B), fromBits(a.map((x, i) => x && b[i])));
  }
});

test('gece yarısını aşan mesai: Cumartesi 09:00–00:30; gece saatleri Cumartesiye sayılır', () => {
  const tz = 'Europe/Istanbul';
  const sat = '2026-12-26';
  const sun = '2026-12-27';
  assert.equal(isoWeekday(sat), 6);
  const tails = overnightTails([
    { weekday: 6, isOpen: true, intervals: [{ startMin: 540, endMin: 1470 }] },
    { weekday: 7, isOpen: false, intervals: [{ startMin: 540, endMin: 1500 }] }, // kapalı gün sayılmaz
    { weekday: 5, isOpen: true, intervals: [{ startMin: 540, endMin: 2000 }] }, // en çok 6 saat
  ]);
  assert.deepEqual(tails, [0, 0, 0, 0, 0, 360, 30, 0]);
  assert.equal(businessDate(localToUtc(sun, 15, tz), tz, tails), sat, 'Pazar 00:15 Cumartesinin');
  assert.equal(businessDate(localToUtc(sun, 30, tz), tz, tails), sun, 'Pazar 00:30 Pazarın');
  assert.equal(businessDate(localToUtc(sat, 600, tz), tz, tails), sat);
  assert.deepEqual(businessBounds(sat, tz, tails), { start: localToUtc(sat, 360, tz), end: localToUtc(sun, 30, tz) }, 'Cuma gecesi 06:00 bitti');

  const day: DayInput = { date: sat, tz, shopDay: { isOpen: true, intervals: [{ startMin: 540, endMin: 1470 }] }, blocks: [], busy: [] };
  assert.deepEqual(freeIntervals(day), [{ start: localToUtc(sat, 540, tz), end: localToUtc(sun, 30, tz) }]);
  const slots = generateSlots(freeIntervals(day), sat, tz, { durationMin: 30, stepMin: 15 });
  assert.equal(slots.at(-1), localToUtc(sun, 0, tz), 'son saat 00:00 (00:30 kapanış)');
  assert.ok(isSlotBookable(day, localToUtc(sun, 0, tz), { durationMin: 30, stepMin: 15 }));
});
