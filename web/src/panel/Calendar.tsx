import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, errorText } from '../api';
import { addDays, dayLong, localDateOf, timeOf } from '../format';
import { KIND_LABEL, WEEKDAY_NAME, closeTime, conflictsOf, getCalendar, reopenBlock, setWeekday } from './api';
import { HoursDialog } from './Hours';
import type { Block, CalendarData, Conflict, Me, Policy, WeekRow } from './api';
import { CloseDialog, ConflictBox, Modal } from './dialogs';
import type { Prefill } from './dialogs';
import { useChangeStream, useMedia } from './live';
import { DAY_END_MAX, gaps, hhmm, intersect, minuteIn, rangesText, roundDown, roundUp } from './time';
import type { Range } from './time';

const PX_PER_HOUR = 52;
const UNDO_MS = 10_000;
const WD_SHORT = ['Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt', 'Paz'];

type Tab = 'all' | string;
interface Toast {
  text: string;
  undoBlockId?: string;
  until: number;
}
interface WeekdayAsk {
  weekday: number;
  staffId: string | null;
  conflicts: Conflict[];
}

/** Bir çalışanın (ya da dükkânın) o haftanın günündeki durumu: kapalıysa neden, açıksa saatleri. */
function effective(data: CalendarData, weekday: number, staffId: string | null): { closed: string | null; open: Range[] } {
  const shop = data.week.shop[weekday - 1];
  if (shop.state !== 'OPEN' || shop.intervals.length === 0) return { closed: 'Haftalık tatil', open: [] };
  if (staffId) {
    const st = data.week.staff[staffId]?.[weekday - 1];
    if (st?.state === 'CLOSED' || (st?.state === 'OPEN' && st.intervals.length === 0)) return { closed: 'İzinli', open: [] };
    if (st?.state === 'OPEN') return { closed: null, open: intersect(shop.intervals, st.intervals) };
  }
  return { closed: null, open: shop.intervals };
}

const weekdayOf = (ymd: string) => ((new Date(`${ymd}T12:00:00Z`).getUTCDay() + 6) % 7) + 1;

/**
 * İş günü: dükkân gece yarısından sonra da açıksa (Cumartesi 09:00–00:30) Pazar 00:15'teki randevu Cumartesi sütununda
 * görünür (sunucudaki businessDate ile aynı kural).
 */
function businessDay(data: CalendarData, iso: string): string {
  const tz = data.shop.timezone;
  const date = localDateOf(iso, tz);
  const prev = addDays(date, -1);
  const row = data.week.shop[weekdayOf(prev) - 1];
  const tail = row.state === 'OPEN' ? Math.max(0, ...row.intervals.map((i) => i.endMin)) - 1440 : 0;
  return tail > 0 && nowMinutes(Date.parse(iso), tz) < tail ? prev : date;
}

/** Dükkânın yerel saatiyle şimdi kaçıncı dakika */
function nowMinutes(nowMs: number, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(nowMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return get('hour') * 60 + get('minute');
}

function weekTitle(days: CalendarData['days']): string {
  if (days.length === 0) return '';
  const f = (ymd: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('tr-TR', { timeZone: 'UTC', ...o }).format(new Date(`${ymd}T12:00:00Z`));
  const a = days[0].date;
  const b = days[days.length - 1].date;
  if (a.slice(0, 7) === b.slice(0, 7)) return `${f(a, { day: 'numeric' })} – ${f(b, { day: 'numeric', month: 'long', year: 'numeric' })}`;
  if (a.slice(0, 4) === b.slice(0, 4)) return `${f(a, { day: 'numeric', month: 'long' })} – ${f(b, { day: 'numeric', month: 'long', year: 'numeric' })}`;
  return `${f(a, { day: 'numeric', month: 'long', year: 'numeric' })} – ${f(b, { day: 'numeric', month: 'long', year: 'numeric' })}`;
}

/** "17 Aralık Perşembe · 14:00 – 16:00" ya da "23 – 27 Aralık · tüm gün" */
function blockTitle(b: Block, tz: string): string {
  const first = localDateOf(b.startsAt, tz);
  const last = localDateOf(new Date(Date.parse(b.endsAt) - 1).toISOString(), tz);
  if (first !== last) return `${dayLong(first)} – ${dayLong(last)} · tüm gün`;
  const s = timeOf(b.startsAt, tz);
  const e = timeOf(b.endsAt, tz);
  return b.allDay || (s === '00:00' && e === '00:00') ? `${dayLong(first)} · tüm gün` : `${dayLong(first)} · ${s} – ${e}`;
}

export function CalendarScreen({ token, me, onUnauthorized }: { token: string; me: Me; onUnauthorized: () => void }) {
  const [weekFrom, setWeekFrom] = useState<string | undefined>(undefined);
  const [data, setData] = useState<CalendarData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('all');
  const [dialog, setDialog] = useState<(Prefill & { conflicts?: Conflict[] }) | null>(null);
  const [weekdayAsk, setWeekdayAsk] = useState<WeekdayAsk | null>(null);
  const [hoursOpen, setHoursOpen] = useState(false);
  const [blockAsk, setBlockAsk] = useState<Block | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [busy, setBusy] = useState(false);
  const [pickedDay, setPickedDay] = useState<string | null>(null);
  const narrow = useMedia('(max-width: 900px)');
  const offset = useRef(0); // sunucu saati − cihaz saati
  const isOwner = me.user.role === 'OWNER';

  const load = useCallback(async () => {
    try {
      const d = await getCalendar(token, weekFrom);
      offset.current = Date.parse(d.now) - Date.now();
      setData(d);
      setLoadError(null);
      if (!weekFrom) setWeekFrom(d.days[0].date);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) onUnauthorized();
      else setLoadError(errorText(e));
    }
  }, [token, weekFrom, onUnauthorized]);

  useEffect(() => {
    void load();
  }, [load]);
  useChangeStream(token, () => void load(), onUnauthorized);

  // Dakikada bir yeniden çiz (şu anki saat çizgisi)
  const [, tick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 60_000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), Math.max(0, toast.until - Date.now()));
    return () => clearTimeout(t);
  }, [toast]);

  const say = (text: string, undoBlockId?: string) => setToast({ text, undoBlockId, until: Date.now() + (undoBlockId ? UNDO_MS : 5000) });
  const fail = (e: unknown) => (e instanceof ApiError && e.status === 401 ? onUnauthorized() : say(errorText(e)));

  const staffId = tab === 'all' ? null : tab;
  const who = staffId ? (data?.staff.find((s) => s.id === staffId)?.name ?? '') : 'Tüm dükkân';

  // Saat ızgarasının aralığı: haftanın en erken açılışı – en geç kapanışı (randevular da sığsın)
  const [lo, hi] = useMemo(() => {
    if (!data) return [540, 1140];
    let a = Infinity;
    let b = -Infinity;
    const all: WeekRow[] = [data.week.shop, ...Object.values(data.week.staff)].flat();
    for (const r of all) for (const i of r.intervals) (a = Math.min(a, i.startMin)), (b = Math.max(b, i.endMin));
    for (const x of data.appointments) {
      const day = data.days.find((d) => d.date === businessDay(data, x.startsAt));
      if (!day) continue;
      a = Math.min(a, Math.max(0, minuteIn(x.startsAt, day.start)));
      b = Math.max(b, Math.min(DAY_END_MAX, minuteIn(x.endsAt, day.start)));
    }
    if (!Number.isFinite(a) || !Number.isFinite(b) || a >= b) return [540, 1140];
    return [Math.floor(a / 60) * 60, Math.ceil(b / 60) * 60];
  }, [data]);

  if (!data) {
    return (
      <div className="p-screen">
        <div className="p-loading">{loadError ?? 'Takvim yükleniyor…'}</div>
      </div>
    );
  }

  const tz = data.shop.timezone;
  const today = data.shop.today;
  const nowMs = Date.now() + offset.current;
  const lanes = staffId ? data.staff.filter((s) => s.id === staffId) : data.staff.length ? data.staff : [{ id: '', name: '', color: null }];
  const shownDays = narrow ? data.days.filter((d) => d.date === (pickedDay && data.days.some((x) => x.date === pickedDay) ? pickedDay : data.days.some((x) => x.date === today) ? today : data.days[0].date)) : data.days;

  // ── kapatmalar
  const openDialog = (p: Partial<Prefill> & { mode: Prefill['mode']; conflicts?: Conflict[] }) => {
    if (!isOwner) return;
    const base = data.days.some((d) => d.date === today) ? today : data.days[0].date;
    const startNow = roundUp(nowMinutes(nowMs, tz));
    const date = p.date ?? base;
    const startMin = p.startMin ?? (date === today ? Math.min(startNow, 1380) : Math.max(lo, 540));
    setDialog({
      mode: p.mode,
      date,
      endDate: p.endDate,
      startMin,
      endMin: p.endMin ?? Math.min(1440, startMin + 120),
      staffId: p.staffId !== undefined ? p.staffId : staffId,
      kind: p.kind ?? (p.mode === 'day' ? 'HOLIDAY' : 'BREAK'),
      conflicts: p.conflicts,
    });
  };

  const quick = async (which: 'rest' | 'today' | 'tomorrow') => {
    if (busy) return;
    const date = which === 'tomorrow' ? addDays(today, 1) : today;
    const wd = ((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7) + 1;
    let range: { startMin?: number; endMin?: number } = {};
    let label = which === 'tomorrow' ? 'Yarın tüm gün' : 'Bugün tüm gün';
    if (which === 'rest') {
      const eff = effective(data, wd, staffId);
      const close = Math.max(0, ...eff.open.map((r) => r.endMin));
      const from = roundUp(nowMinutes(nowMs, tz));
      if (eff.closed || from >= close) return say(`Bugün ${staffId ? `${who} için ` : ''}mesai zaten bitti ya da kapalı.`);
      range = { startMin: from, endMin: close };
      label = `Bugün ${hhmm(from)} – ${hhmm(close)}`;
    }
    setBusy(true);
    try {
      const r = await closeTime(token, { date, ...range, staffId, kind: 'OTHER', policy: 'REJECT' });
      say(`${label} kapatıldı (${who}).`, r.id);
      await load();
    } catch (e) {
      const c = conflictsOf(e);
      if (c) openDialog({ mode: which === 'rest' ? 'range' : 'day', date, ...range, staffId, kind: 'OTHER', conflicts: c });
      else fail(e);
    } finally {
      setBusy(false);
    }
  };

  const reopen = async (b: Block) => {
    setBusy(true);
    try {
      await reopenBlock(token, b.id);
      say(`${blockTitle(b, tz)} yeniden açıldı.`);
      setBlockAsk(null);
      await load();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const undoClose = async (id: string) => {
    setToast(null);
    try {
      await reopenBlock(token, id);
      say('Geri alındı; saatler yeniden açık.');
      await load();
    } catch (e) {
      fail(e);
    }
  };

  // ── haftalık günler
  const weekdayOn = (wd: number): { on: boolean; status: string; disabled: boolean } => {
    const shop = data.week.shop[wd - 1];
    if (!staffId) {
      if (shop.state === 'OPEN' && shop.intervals.length) return { on: true, status: rangesText(shop.intervals), disabled: false };
      return { on: false, status: shop.intervals.length ? `Kapalı · saatler saklı (${rangesText(shop.intervals)})` : 'Kapalı', disabled: false };
    }
    if (shop.state !== 'OPEN') return { on: false, status: 'Dükkân kapalı', disabled: true };
    const st = data.week.staff[staffId]?.[wd - 1];
    if (st?.state === 'CLOSED' || (st?.state === 'OPEN' && st.intervals.length === 0)) return { on: false, status: 'İzinli (her hafta)', disabled: false };
    if (st?.state === 'OPEN') return { on: true, status: rangesText(intersect(shop.intervals, st.intervals)), disabled: false };
    return { on: true, status: `Dükkân saatleri · ${rangesText(shop.intervals)}`, disabled: false };
  };

  const toggleWeekday = async (wd: number, isOpen: boolean, policy: Policy = 'REJECT') => {
    setBusy(true);
    try {
      const r = await setWeekday(token, wd, { isOpen, staffId, policy });
      const name = WEEKDAY_NAME[wd - 1];
      const extra = r.canceled ? ` · ${r.canceled} randevu iptal edildi, müşterilere haber verilecek` : r.kept ? ` · ${r.kept} randevu korundu` : '';
      say(`${staffId ? `${who}: ` : ''}Her ${name} ${isOpen ? 'açık' : staffId ? 'izinli' : 'kapalı'}${extra}.`);
      setWeekdayAsk(null);
      await load();
    } catch (e) {
      const c = conflictsOf(e);
      if (c) setWeekdayAsk({ weekday: wd, staffId, conflicts: c });
      else fail(e);
    } finally {
      setBusy(false);
    }
  };

  const upcoming = data.upcoming.filter((b) => !staffId || b.staffId === null || b.staffId === staffId);
  const blockWho = (b: Block) => (b.staffId ? (data.staff.find((s) => s.id === b.staffId)?.name ?? 'Çalışan') : 'Tüm dükkân');
  const height = ((hi - lo) / 60) * PX_PER_HOUR;
  // Haftalık görünümde birden çok çalışan şeridi dar kalır: ilk satırda yalnızca saat
  const compact = lanes.length > 1 && !narrow;
  const y = (min: number) => ((Math.min(Math.max(min, lo), hi) - lo) / 60) * PX_PER_HOUR;

  return (
    <div className="p-screen">
      <header className="p-head">
        <div className="p-head-text">
          <h1>Çalışma takvimi ve tatil ayarları</h1>
          <span>{data.shop.name} · Değişiklikler müşteri ekranına anında yansır</span>
        </div>
        <div className="p-head-actions">
          <div className="p-seg" role="group" aria-label="Kimin takvimi">
            <button type="button" aria-pressed={tab === 'all'} onClick={() => setTab('all')}>
              Tüm dükkân
            </button>
            {data.staff.map((s) => (
              <button key={s.id} type="button" aria-pressed={tab === s.id} onClick={() => setTab(s.id)}>
                {s.name}
              </button>
            ))}
          </div>
          {isOwner && (
            <>
              <button type="button" className="p-btn p-btn-secondary" onClick={() => openDialog({ mode: 'range' })}>
                Saat aralığı kapat
              </button>
              <button type="button" className="p-btn p-btn-dark" onClick={() => openDialog({ mode: 'day' })}>
                Gün kapat
              </button>
            </>
          )}
        </div>
      </header>

      {!isOwner && (
        <p className="p-readonly" role="note">
          Kapatma ve haftalık gün ayarlarını dükkân sahibi yapar; sen takvimi görüntüleyebilirsin.
        </p>
      )}

      <main className="p-main">
        <aside className="p-aside">
          {isOwner && (
            <section className="p-card">
              <h2>Hızlı kapat</h2>
              <p className="p-muted">
                Tek dokunuş · <strong>{who}</strong> için. 10 saniye içinde geri alabilirsin.
              </p>
              <div className="p-quick">
                <button type="button" className="p-btn p-btn-secondary" disabled={busy} onClick={() => void quick('rest')}>
                  Bugün şu andan sonra
                </button>
                <button type="button" className="p-btn p-btn-secondary" disabled={busy} onClick={() => void quick('today')}>
                  Bugün tüm gün
                </button>
                <button type="button" className="p-btn p-btn-secondary" disabled={busy} onClick={() => void quick('tomorrow')}>
                  Yarın tüm gün
                </button>
              </div>
            </section>
          )}

          <section className="p-card">
            <div className="p-card-head">
              <h2>{staffId ? `${who} · haftalık izin günleri` : 'Haftalık çalışma günleri'}</h2>
              {!staffId && isOwner && (
                <button type="button" className="p-btn p-btn-secondary p-btn-sm" disabled={busy} onClick={() => setHoursOpen(true)}>
                  Saatleri düzenle
                </button>
              )}
            </div>
            <p className="p-muted">
              {staffId
                ? 'Kapattığın gün her hafta izinli sayılır.'
                : 'Açılış ve kapanış saatlerini, öğle arasını "Saatleri düzenle"den ayarla. Kapattığın gün her hafta kapalı kalır; saatler saklanır.'}
            </p>
            {WEEKDAY_NAME.map((name, i) => {
              const wd = i + 1;
              const s = weekdayOn(wd);
              return (
                <div key={wd} className="p-week-row">
                  <div className="p-week-text">
                    <span className={s.on ? '' : 'off'}>{name}</span>
                    <small>{s.status}</small>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={s.on}
                    aria-label={`${name} ${staffId ? `${who} çalışıyor` : 'açık'}`}
                    className="p-switch"
                    disabled={!isOwner || s.disabled || busy}
                    onClick={() => void toggleWeekday(wd, !s.on)}
                  >
                    <span />
                  </button>
                </div>
              );
            })}
          </section>

          <section className="p-card">
            <h2>Yaklaşan kapatmalar</h2>
            {upcoming.length === 0 && <p className="p-muted">Yaklaşan kapatma yok.</p>}
            {upcoming.map((b) => (
              <div key={b.id} className="p-closure">
                <div>
                  <span>{blockTitle(b, tz)}</span>
                  <small>
                    {KIND_LABEL[b.kind]} · {blockWho(b)}
                    {b.reason ? ` · ${b.reason}` : ''}
                  </small>
                </div>
                {isOwner && (
                  <button type="button" className="p-link" disabled={busy} onClick={() => void reopen(b)}>
                    Geri aç
                  </button>
                )}
              </div>
            ))}
          </section>
        </aside>

        <section className="p-card p-cal" aria-label="Haftalık takvim">
          <div className="p-cal-head">
            <div className="p-cal-nav">
              <button type="button" className="p-icon-btn" aria-label="Önceki hafta" onClick={() => setWeekFrom(addDays(data.days[0].date, -7))}>
                ‹
              </button>
              <span className="p-cal-title">{weekTitle(data.days)}</span>
              <button type="button" className="p-icon-btn" aria-label="Sonraki hafta" onClick={() => setWeekFrom(addDays(data.days[0].date, 7))}>
                ›
              </button>
              {!data.days.some((d) => d.date === today) && (
                <button type="button" className="p-link" onClick={() => setWeekFrom(undefined)}>
                  Bu hafta
                </button>
              )}
            </div>
            <div className="p-legend" aria-hidden="true">
              <span>
                <i className="lg-appt" />
                Randevu
              </span>
              <span>
                <i className="lg-closed" />
                Kapalı
              </span>
              <span>
                <i className="lg-off" />
                Mesai dışı
              </span>
            </div>
          </div>

          {narrow && (
            <div className="p-daypick" role="group" aria-label="Gün">
              {data.days.map((d) => (
                <button key={d.date} type="button" aria-pressed={shownDays[0]?.date === d.date} className={d.date === today ? 'today' : ''} onClick={() => setPickedDay(d.date)}>
                  <span>{WD_SHORT[d.weekday - 1]}</span>
                  <strong>{Number(d.date.slice(8))}</strong>
                </button>
              ))}
            </div>
          )}

          {!narrow && (
            <div className="p-grid-head">
              <div className="p-axis-head" />
              {shownDays.map((d) => (
                <div key={d.date} className="p-day-head">
                  <span className={d.date === today ? 'today' : ''}>
                    {WD_SHORT[d.weekday - 1]} {Number(d.date.slice(8))}
                  </span>
                </div>
              ))}
            </div>
          )}
          {lanes.length > 1 && (
            <div className="p-grid-head p-lane-head">
              <div className="p-axis-head" />
              {shownDays.map((d) => (
                <div key={d.date} className="p-day-head p-lanes-names">
                  {lanes.map((l) => (
                    <span key={l.id}>{l.name}</span>
                  ))}
                </div>
              ))}
            </div>
          )}

          <div className="p-grid-scroll">
            <div className="p-grid" style={{ height }}>
              <div className="p-axis">
                {Array.from({ length: (hi - lo) / 60 + 1 }, (_, i) => (
                  <span key={i} style={{ top: (i * PX_PER_HOUR) - 7 }}>
                    {hhmm(lo + i * 60)}
                  </span>
                ))}
              </div>
              {shownDays.map((d) => {
                const isPast = d.date < today;
                const shopEff = effective(data, d.weekday, null);
                const dayBlocks = data.blocks.filter((b) => Date.parse(b.startsAt) < Date.parse(d.end) && Date.parse(b.endsAt) > Date.parse(d.start));
                const nowIso = new Date(nowMs).toISOString();
                const nowMin = d.date === businessDay(data, nowIso) ? minuteIn(nowIso, d.start) : null;
                return (
                  <div key={d.date} className={`p-day${isPast ? ' past' : ''}`} style={{ backgroundSize: `100% ${PX_PER_HOUR}px` }}>
                    {lanes.map((l, li) => {
                      const eff = effective(data, d.weekday, l.id || null);
                      const left = `${(li / lanes.length) * 100}%`;
                      const width = `${100 / lanes.length}%`;
                      const appts = data.appointments.filter((a) => (l.id ? a.staffId === l.id : true) && businessDay(data, a.startsAt) === d.date);
                      const laneBlocks = dayBlocks.filter((b) => b.staffId !== null && b.staffId === l.id);
                      return (
                        <div
                          key={l.id || 'shop'}
                          className="p-lane"
                          style={{ left, width }}
                          onClick={(e) => {
                            if (!isOwner || isPast || e.target !== e.currentTarget) return;
                            const rect = e.currentTarget.getBoundingClientRect();
                            const min = lo + ((e.clientY - rect.top) / PX_PER_HOUR) * 60;
                            const start = roundDown(min, 30);
                            // Gece yarısından sonrası ertesi günün saati olarak kapatılır
                            const night = start >= 1440;
                            openDialog({
                              mode: 'range',
                              date: night ? addDays(d.date, 1) : d.date,
                              startMin: start % 1440,
                              endMin: Math.min(DAY_END_MAX, (start % 1440) + 60),
                              staffId: tab === 'all' ? null : l.id || null,
                            });
                          }}
                          title={isOwner && !isPast ? 'Kapatmak için dokun' : undefined}
                        >
                          {!eff.closed &&
                            gaps(eff.open, lo, hi).map((g) => (
                              <div key={g.startMin} className="p-offhours" style={{ top: y(g.startMin), height: y(g.endMin) - y(g.startMin) }} />
                            ))}
                          {eff.closed && !shopEff.closed && (
                            <div className="p-closed" style={{ top: 0, height }}>
                              <strong>{eff.closed}</strong>
                              <small>her {WEEKDAY_NAME[d.weekday - 1]}</small>
                            </div>
                          )}
                          {laneBlocks.map((b) => (
                            <BlockBox key={b.id} b={b} day={d} y={y} isOwner={isOwner} onPick={setBlockAsk} />
                          ))}
                          {appts.map((a) => {
                            const top = y(minuteIn(a.startsAt, d.start));
                            const h = Math.max(22, y(minuteIn(a.endsAt, d.start)) - top - 2);
                            return (
                              <div key={a.id} className={`p-appt${a.status === 'COMPLETED' ? ' done' : ''}`} style={{ top, height: h }} title={`${timeOf(a.startsAt, tz)} ${a.serviceName} · ${a.customerName}`}>
                                <span>
                                  {timeOf(a.startsAt, tz)}
                                  {compact ? '' : ` ${a.serviceName}`}
                                </span>
                                {h >= 36 && <small>{compact ? a.serviceName : a.customerName}</small>}
                                {h >= 50 && compact && <small>{a.customerName}</small>}
                              </div>
                            );
                          })}
                        </div>
                      );
                    })}
                    {shopEff.closed && (
                      <div className="p-closed full" style={{ top: 0, height }}>
                        <strong>{shopEff.closed}</strong>
                        <small>her {WEEKDAY_NAME[d.weekday - 1]}</small>
                      </div>
                    )}
                    {dayBlocks
                      .filter((b) => b.staffId === null) // dükkânın tamamı: bütün şeritleri kaplar
                      .map((b) => (
                        <BlockBox key={b.id} b={b} day={d} y={y} isOwner={isOwner} onPick={setBlockAsk} full />
                      ))}
                    {nowMin !== null && nowMin >= lo && nowMin <= hi && <div className="p-now" style={{ top: y(nowMin) }} aria-hidden="true" />}
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      </main>

      {dialog && (
        <CloseDialog
          token={token}
          data={data}
          prefill={dialog}
          initialConflicts={dialog.conflicts}
          onClose={() => setDialog(null)}
          onUnauthorized={onUnauthorized}
          onDone={(msg, id) => {
            setDialog(null);
            say(msg, id);
            void load();
          }}
        />
      )}

      {hoursOpen && (
        <HoursDialog
          token={token}
          data={data}
          onClose={() => setHoursOpen(false)}
          onUnauthorized={onUnauthorized}
          onDone={(message) => {
            setHoursOpen(false);
            say(message);
            void load();
          }}
        />
      )}

      {weekdayAsk && (
        <Modal labelledBy="p-dialog-title" onClose={() => setWeekdayAsk(null)}>
          <ConflictBox
            title={`Her ${WEEKDAY_NAME[weekdayAsk.weekday - 1]} ${weekdayAsk.staffId ? 'izinli' : 'kapalı'} olacak`}
            sub={`${weekdayAsk.staffId ? (data.staff.find((s) => s.id === weekdayAsk.staffId)?.name ?? '') : 'Tüm dükkân'} · ileriki ${WEEKDAY_NAME[weekdayAsk.weekday - 1]} randevuları`}
            conflicts={weekdayAsk.conflicts}
            tz={tz}
            busy={busy}
            showDate
            onPick={(policy) => void toggleWeekday(weekdayAsk.weekday, false, policy)}
            onBack={() => setWeekdayAsk(null)}
          />
        </Modal>
      )}

      {blockAsk && (
        <Modal labelledBy="p-dialog-title" onClose={() => setBlockAsk(null)}>
          <div className="p-form">
            <h2 id="p-dialog-title">Kapalı</h2>
            <p>
              <strong>{blockTitle(blockAsk, tz)}</strong>
              <br />
              {KIND_LABEL[blockAsk.kind]} · {blockWho(blockAsk)}
              {blockAsk.reason ? ` · ${blockAsk.reason}` : ''}
            </p>
            <p className="p-muted">Geri açarsan bu saatler müşteri ekranında hemen yeniden görünür.</p>
            <div className="p-form-actions">
              <button type="button" className="p-btn p-btn-secondary" onClick={() => setBlockAsk(null)}>
                Kapat
              </button>
              <button type="button" className="p-btn p-btn-dark" disabled={busy} onClick={() => void reopen(blockAsk)}>
                Geri aç
              </button>
            </div>
          </div>
        </Modal>
      )}

      {toast && (
        <div className="p-toast" role="status">
          <span>{toast.text}</span>
          {toast.undoBlockId && (
            <button type="button" onClick={() => void undoClose(toast.undoBlockId!)}>
              Geri al
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function BlockBox({ b, day, y, isOwner, onPick, full }: { b: Block; day: CalendarData['days'][number]; y: (m: number) => number; isOwner: boolean; onPick: (b: Block) => void; full?: boolean }) {
  const s = Math.max(0, minuteIn(b.startsAt, day.start));
  // Tüm gün kapatma o günün gece yarısından sonraki mesaisini de kapatır
  const e = b.allDay ? DAY_END_MAX : Math.min(DAY_END_MAX, minuteIn(b.endsAt, day.start));
  const top = y(s);
  const h = y(e) - top;
  if (h <= 0) return null;
  const cls = `p-block${full ? ' full' : ''}`;
  const style = { top, height: Math.max(h - 2, 18) };
  const body = (
    <>
      <strong>Kapalı</strong>
      {h >= 34 && <small>{KIND_LABEL[b.kind]}</small>}
    </>
  );
  return isOwner ? (
    <button type="button" className={cls} style={style} onClick={() => onPick(b)} aria-label={`Kapalı: ${KIND_LABEL[b.kind]}. Ayrıntı ve geri açmak için dokun.`}>
      {body}
    </button>
  ) : (
    <div className={cls} style={style}>
      {body}
    </div>
  );
}
