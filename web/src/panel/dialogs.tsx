import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { errorText } from '../api';
import { addDays, dayLong, localDateOf, timeOf } from '../format';
import { KIND_LABEL, closeTime, conflictsOf } from './api';
import type { CalendarData, Conflict, Kind, Policy } from './api';
import { endLabel, endOptions, hhmm, quarterOptions } from './time';

export interface Prefill {
  mode: 'range' | 'day';
  date: string;
  endDate?: string;
  startMin: number;
  endMin: number;
  staffId: string | null;
  kind: Kind;
}

export function Modal({ labelledBy, onClose, children, wide }: { labelledBy: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    box.current?.querySelector<HTMLElement>('input, select, button')?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="p-modal" role="presentation" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={box} className={`p-modal-box${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={labelledBy}>
        {children}
      </div>
    </div>
  );
}

/** "Bu aralıkta 2 randevu var" — randevular kalsın mı, iptal edilip müşterilere haber mi verilsin? */
export function ConflictBox(p: {
  title: string;
  sub: string;
  conflicts: Conflict[];
  tz: string;
  busy: boolean;
  showDate?: boolean;
  message?: string;
  allowKeep?: boolean;
  onPick: (policy: Policy) => void;
  onBack: () => void;
}) {
  return (
    <div className="p-conflict">
      <h2 id="p-dialog-title">{p.title}</h2>
      <span className="p-muted">{p.sub}</span>
      <div className="p-warn" role="alert">
        {p.message ?? `Bu ${p.showDate ? 'günlerde' : 'aralıkta'} ${p.conflicts.length} randevu var`}
      </div>
      <ul className="p-conflict-list">
        {p.conflicts.slice(0, 8).map((c) => (
          <li key={c.id}>
            {p.showDate && <>{dayLong(localDateOf(c.startsAt, p.tz))} · </>}
            {timeOf(c.startsAt, p.tz)} · {c.customerName} · {c.serviceName} · {c.staffName}
          </li>
        ))}
        {p.conflicts.length > 8 && <li className="p-muted">+{p.conflicts.length - 8} randevu daha</li>}
      </ul>
      {p.allowKeep !== false && (
        <button type="button" className="p-btn p-btn-secondary" disabled={p.busy} onClick={() => p.onPick('KEEP')}>
          Randevular kalsın, yeni alımı kapat
        </button>
      )}
      <button type="button" className="p-btn p-btn-danger" disabled={p.busy} onClick={() => p.onPick('CANCEL_AND_NOTIFY')}>
        İptal et ve müşterilere haber ver
      </button>
      <button type="button" className="p-link" disabled={p.busy} onClick={p.onBack}>
        Vazgeç
      </button>
    </div>
  );
}

const KINDS: Kind[] = ['BREAK', 'SICK_LEAVE', 'HOLIDAY', 'EMERGENCY', 'OTHER'];

/** Saat aralığı ya da gün(ler) kapatma penceresi. */
export function CloseDialog(p: {
  token: string;
  data: CalendarData;
  prefill: Prefill;
  /** Hızlı kapatmada çakışma çıktıysa pencere doğrudan bu adımla açılır */
  initialConflicts?: Conflict[];
  onClose: () => void;
  onDone: (message: string, blockId: string) => void;
  onUnauthorized: () => void;
}) {
  const { data } = p;
  const today = data.shop.today;
  const tz = data.shop.timezone;
  const [mode, setMode] = useState(p.prefill.mode);
  const [date, setDate] = useState(p.prefill.date);
  const [endDate, setEndDate] = useState(p.prefill.endDate ?? p.prefill.date);
  const [startMin, setStartMin] = useState(p.prefill.startMin);
  const [endMin, setEndMin] = useState(p.prefill.endMin);
  const [staffId, setStaffId] = useState(p.prefill.staffId);
  const [kind, setKind] = useState<Kind>(p.prefill.kind);
  const [reason, setReason] = useState('');
  const [conflicts, setConflicts] = useState<Conflict[] | null>(p.initialConflicts ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const who = staffId ? (data.staff.find((s) => s.id === staffId)?.name ?? '') : 'Tüm dükkân';
  const lastDay = endDate > date ? endDate : date;
  const when =
    mode === 'range'
      ? `${dayLong(date)} · ${hhmm(startMin)} – ${hhmm(endMin)}`
      : lastDay === date
        ? `${dayLong(date)} · tüm gün`
        : `${dayLong(date)} – ${dayLong(lastDay)} · tüm gün`;

  const submit = async (policy: Policy) => {
    setError(null);
    if (date < today) return setError('Geçmiş bir gün kapatılamaz.');
    if (mode === 'range' && endMin <= startMin) return setError('Bitiş saati başlangıçtan sonra olmalı.');
    setBusy(true);
    try {
      const r = await closeTime(p.token, {
        date,
        ...(mode === 'range' ? { startMin, endMin } : lastDay > date ? { endDate: lastDay } : {}),
        staffId,
        kind,
        reason: reason.trim() || undefined,
        policy,
      });
      const extra = r.canceled ? ` · ${r.canceled} randevu iptal edildi, müşterilere haber verilecek` : r.kept ? ` · ${r.kept} randevu korundu` : '';
      p.onDone(`${when} kapatıldı (${who})${extra}`, r.id);
    } catch (e) {
      const c = conflictsOf(e);
      if (c) setConflicts(c);
      else if ((e as { status?: number }).status === 401) p.onUnauthorized();
      else setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (conflicts) {
    return (
      <Modal labelledBy="p-dialog-title" onClose={p.onClose}>
        <ConflictBox
          title={mode === 'range' ? `${hhmm(startMin)} – ${hhmm(endMin)} kapatılıyor` : 'Gün kapatılıyor'}
          sub={`${when} · ${who} · ${KIND_LABEL[kind]}`}
          conflicts={conflicts}
          tz={tz}
          busy={busy}
          showDate={mode === 'day' && lastDay > date}
          onPick={(policy) => void submit(policy)}
          onBack={() => setConflicts(null)}
        />
      </Modal>
    );
  }

  const tomorrow = addDays(today, 1);
  return (
    <Modal labelledBy="p-dialog-title" onClose={p.onClose}>
      <form
        className="p-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit('REJECT');
        }}
      >
        <h2 id="p-dialog-title">{mode === 'range' ? 'Saat aralığı kapat' : 'Gün kapat'}</h2>

        <div className="p-seg" role="group" aria-label="Kapatma türü">
          <button type="button" aria-pressed={mode === 'range'} onClick={() => setMode('range')}>
            Saat aralığı
          </button>
          <button type="button" aria-pressed={mode === 'day'} onClick={() => setMode('day')}>
            Tüm gün
          </button>
        </div>

        <fieldset className="p-fieldset">
          <legend>{mode === 'day' ? 'Başlangıç günü' : 'Gün'}</legend>
          <div className="p-chips">
            <button type="button" className="p-chip" aria-pressed={date === today} onClick={() => setDate(today)}>
              Bugün
            </button>
            <button type="button" className="p-chip" aria-pressed={date === tomorrow} onClick={() => setDate(tomorrow)}>
              Yarın
            </button>
            <input type="date" aria-label="Tarih seç" value={date} min={today} onChange={(e) => e.target.value && setDate(e.target.value)} className="p-date" />
          </div>
        </fieldset>

        {mode === 'range' ? (
          <div className="p-row2">
            <label className="p-field">
              <span>Başlangıç</span>
              <select value={startMin} onChange={(e) => setStartMin(Number(e.target.value))}>
                {quarterOptions(0, 1425).map((m) => (
                  <option key={m} value={m}>
                    {hhmm(m)}
                  </option>
                ))}
              </select>
            </label>
            <label className="p-field">
              <span>Bitiş</span>
              <select value={endMin} onChange={(e) => setEndMin(Number(e.target.value))}>
                {endOptions(startMin, endMin).map((m) => (
                  <option key={m} value={m}>
                    {endLabel(m)}
                  </option>
                ))}
              </select>
            </label>
          </div>
        ) : (
          <label className="p-field">
            <span>Son gün (birden fazla gün için)</span>
            <input type="date" value={lastDay} min={date} onChange={(e) => e.target.value && setEndDate(e.target.value)} className="p-date" />
          </label>
        )}

        <fieldset className="p-fieldset">
          <legend>Kim için</legend>
          <div className="p-chips">
            <button type="button" className="p-chip" aria-pressed={staffId === null} onClick={() => setStaffId(null)}>
              Tüm dükkân
            </button>
            {data.staff.map((s) => (
              <button key={s.id} type="button" className="p-chip" aria-pressed={staffId === s.id} onClick={() => setStaffId(s.id)}>
                {s.name}
              </button>
            ))}
          </div>
        </fieldset>

        <fieldset className="p-fieldset">
          <legend>Neden</legend>
          <div className="p-chips">
            {KINDS.map((k) => (
              <button key={k} type="button" className="p-chip" aria-pressed={kind === k} onClick={() => setKind(k)}>
                {KIND_LABEL[k]}
              </button>
            ))}
          </div>
        </fieldset>

        <label className="p-field">
          <span>Not (isteğe bağlı, yalnızca panelde görünür)</span>
          <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} placeholder="Örneğin: bankaya gidiyorum" />
        </label>

        <p className="p-muted p-summary">
          <strong>{when}</strong> · {who} · {KIND_LABEL[kind]}. Bu saatler müşteri ekranından hemen kalkar.
        </p>
        {error && (
          <p className="p-error" role="alert">
            {error}
          </p>
        )}
        <div className="p-form-actions">
          <button type="button" className="p-btn p-btn-secondary" onClick={p.onClose}>
            Vazgeç
          </button>
          <button type="submit" className="p-btn p-btn-dark" disabled={busy}>
            {busy ? 'Kapatılıyor…' : 'Kapat'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
