import { useState } from 'react';
import { ApiError, errorText } from '../api';
import { WEEKDAY_NAME, conflictsOf, saveHours } from './api';
import type { CalendarData, Conflict, Policy } from './api';
import { ConflictBox, Modal } from './dialogs';
import { endLabel, endOptions, hhmm, quarterOptions } from './time';
import type { Range } from './time';

type Day = { weekday: number; isOpen: boolean; ranges: Range[] };

const DEFAULT_RANGE: Range = { startMin: 9 * 60, endMin: 19 * 60 };
const MAX_RANGES = 3;

/**
 * Aralıklar sıralı, başlangıç < bitiş ve üst üste binmiyor mu; gece yarısını aşan kapanış ertesi günün açılışına
 * taşıyor mu. Sorun varsa Türkçe açıklama.
 */
function problemOf(d: Day, all: Day[]): string | null {
  if (!d.isOpen) return null;
  if (d.ranges.length === 0) return 'en az bir çalışma aralığı olmalı';
  for (const [i, r] of d.ranges.entries()) {
    if (r.startMin >= r.endMin) return 'açılış saati kapanıştan önce olmalı';
    if (i > 0 && r.startMin < d.ranges[i - 1].endMin) return 'ara, önceki aralık bitmeden başlıyor';
  }
  const tail = d.ranges[d.ranges.length - 1].endMin - 1440;
  const next = all.find((x) => x.weekday === (d.weekday % 7) + 1);
  if (tail > 0 && next?.isOpen && next.ranges.length > 0 && next.ranges[0].startMin < tail) {
    return `gece kapanışı ${hhmm(tail + 1440)}, ${WEEKDAY_NAME[next.weekday - 1]} açılışı ${hhmm(next.ranges[0].startMin)}: ertesi günün açılışıyla çakışıyor`;
  }
  return null;
}

/** Öğle arası ekle: tek aralığı 13:00–14:00'te ikiye böler; olmazsa son aralığın arkasına bir saatlik yeni aralık. */
function withBreak(ranges: Range[]): Range[] {
  const last = ranges[ranges.length - 1];
  if (ranges.length === 1 && last.startMin < 13 * 60 && last.endMin > 14 * 60) {
    return [
      { startMin: last.startMin, endMin: 13 * 60 },
      { startMin: 14 * 60, endMin: last.endMin },
    ];
  }
  const start = Math.min(last.endMin + 60, 1380);
  return [...ranges, { startMin: start, endMin: Math.min(start + 120, 1440) }];
}

/**
 * Dükkânın haftalık açılış / kapanış saatleri: her gün açık mı, saatleri ve öğle arası. Kaydedince müşteri sayfası
 * yeni saatleri hemen gösterir. Yeni saatlerin dışında kalan ileriki randevu varsa ne yapılacağı sorulur.
 */
export function HoursDialog(p: {
  token: string;
  data: CalendarData;
  onClose: () => void;
  onDone: (message: string) => void;
  onUnauthorized: () => void;
}) {
  const tz = p.data.shop.timezone;
  const [days, setDays] = useState<Day[]>(() =>
    p.data.week.shop.map((w) => ({
      weekday: w.weekday,
      isOpen: w.state === 'OPEN' && w.intervals.length > 0,
      ranges: w.intervals.length > 0 ? w.intervals.map((i) => ({ startMin: i.startMin, endMin: i.endMin })) : [{ ...DEFAULT_RANGE }],
    })),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<Conflict[] | null>(null);
  const [copied, setCopied] = useState<number | null>(null);

  const update = (wd: number, change: (d: Day) => Day) => {
    setCopied(null);
    setDays((all) => all.map((d) => (d.weekday === wd ? change(d) : d)));
  };
  const setRange = (wd: number, i: number, key: keyof Range, value: number) =>
    update(wd, (d) => ({ ...d, ranges: d.ranges.map((r, k) => (k === i ? { ...r, [key]: value } : r)) }));
  const copyToAll = (from: Day) => {
    setDays((all) => all.map((d) => (d.isOpen && d.weekday !== from.weekday ? { ...d, ranges: from.ranges.map((r) => ({ ...r })) } : d)));
    setCopied(from.weekday);
  };

  const problems = days.map((d) => ({ d, problem: problemOf(d, days) })).filter((x) => x.problem);

  const save = async (policy: Policy = 'REJECT') => {
    if (problems.length > 0) {
      setError(`${WEEKDAY_NAME[problems[0].d.weekday - 1]}: ${problems[0].problem}.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await saveHours(
        p.token,
        days.map((d) => ({ weekday: d.weekday, isOpen: d.isOpen, intervals: d.ranges })),
        policy,
      );
      const extra = r.canceled ? ` · ${r.canceled} randevu iptal edildi, müşterilere haber verilecek` : r.kept ? ` · ${r.kept} randevu korundu` : '';
      p.onDone(r.changed === 0 ? 'Saatler zaten böyleydi.' : `Çalışma saatleri kaydedildi${extra}.`);
    } catch (e) {
      const c = conflictsOf(e);
      if (c) setConflicts(c);
      else if (e instanceof ApiError && e.status === 401) p.onUnauthorized();
      else setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (conflicts) {
    return (
      <Modal labelledBy="p-dialog-title" onClose={p.onClose}>
        <ConflictBox
          title="Yeni saatlerin dışında randevu var"
          sub="Tüm dükkân · ileriki randevular"
          message={`Yeni saatlerin dışında kalan ${conflicts.length} randevu var`}
          conflicts={conflicts}
          tz={tz}
          busy={busy}
          showDate
          onPick={(policy) => void save(policy)}
          onBack={() => setConflicts(null)}
        />
      </Modal>
    );
  }

  return (
    <Modal labelledBy="p-dialog-title" onClose={p.onClose} wide>
      <form
        className="p-form p-hours"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <h2 id="p-dialog-title">Çalışma saatleri</h2>
        <p className="p-muted">
          Müşteri yalnızca bu saatler içinde randevu alabilir. Öğle arası için güne ikinci bir aralık ekle. Gece yarısından sonra kapanıyorsan
          kapanışta "(gece)" yazan saati seç (en geç 06:00); o saatler aynı güne sayılır.
        </p>

        <div className="p-hours-list">
          {days.map((d) => {
            const name = WEEKDAY_NAME[d.weekday - 1];
            const problem = problemOf(d, days);
            return (
              <div key={d.weekday} className={`p-hours-day${d.isOpen ? '' : ' off'}`}>
                <div className="p-hours-head">
                  <span className="p-hours-name">{name}</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={d.isOpen}
                    aria-label={`${name} açık`}
                    className="p-switch"
                    onClick={() => update(d.weekday, (x) => ({ ...x, isOpen: !x.isOpen }))}
                  >
                    <span />
                  </button>
                  <span className="p-hours-state">{d.isOpen ? 'Açık' : 'Kapalı'}</span>
                </div>
                {d.isOpen && (
                  <div className="p-hours-body">
                    {d.ranges.map((r, i) => (
                      <div key={i} className="p-hours-range">
                        {i > 0 && <span className="p-hours-break">ara</span>}
                        <select aria-label={`${name} ${i + 1}. aralık açılış`} value={r.startMin} onChange={(e) => setRange(d.weekday, i, 'startMin', Number(e.target.value))}>
                          {quarterOptions(0, 1425).map((m) => (
                            <option key={m} value={m}>
                              {hhmm(m)}
                            </option>
                          ))}
                        </select>
                        <span aria-hidden="true">–</span>
                        <select aria-label={`${name} ${i + 1}. aralık kapanış`} value={r.endMin} onChange={(e) => setRange(d.weekday, i, 'endMin', Number(e.target.value))}>
                          {endOptions(r.startMin, r.endMin).map((m) => (
                            <option key={m} value={m}>
                              {endLabel(m)}
                            </option>
                          ))}
                        </select>
                        {d.ranges.length > 1 && (
                          <button
                            type="button"
                            className="p-hours-x"
                            aria-label={`${name} ${i + 1}. aralığı sil`}
                            onClick={() => update(d.weekday, (x) => ({ ...x, ranges: x.ranges.filter((_, k) => k !== i) }))}
                          >
                            ×
                          </button>
                        )}
                      </div>
                    ))}
                    <div className="p-hours-tools">
                      {d.ranges.length < MAX_RANGES && (
                        <button type="button" className="p-link" onClick={() => update(d.weekday, (x) => ({ ...x, ranges: withBreak(x.ranges) }))}>
                          {d.ranges.length === 1 ? 'Öğle arası ekle' : 'Aralık ekle'}
                        </button>
                      )}
                      <button type="button" className="p-link" onClick={() => copyToAll(d)}>
                        {copied === d.weekday ? 'Açık günlere uygulandı' : 'Tüm açık günlere uygula'}
                      </button>
                    </div>
                    {problem && (
                      <span className="p-hours-problem" role="alert">
                        {problem}
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {error && (
          <div className="p-warn" role="alert">
            {error}
          </div>
        )}
        <div className="p-hours-actions">
          <button type="button" className="p-btn p-btn-secondary" disabled={busy} onClick={p.onClose}>
            Vazgeç
          </button>
          <button type="submit" className="p-btn" disabled={busy || problems.length > 0}>
            {busy ? 'Kaydediliyor…' : 'Kaydet'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
