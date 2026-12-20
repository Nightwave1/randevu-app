import { useEffect, useRef, useState } from 'react';
import { ApiError, errorText } from '../api';
import { ACTION_DONE, ACTION_LABEL, STATUS_LABEL, changeStatus, claimPairing, listDevices, revokeDevice, undoStatus, unpairSelf } from './api';
import type { Action, ChairRow, DeviceInfo, QueueRow, Row } from './api';
import { BoardHeader, hm, phoneText, progressOf } from './common';
import { toggleFullscreen, useLiveBoard, useTick, useWakeLock } from './live';
import { AddChairDialog, MoveDialog, WalkInDialog, takeCandidate } from './WalkIn';

const UNDO_MS = 10_000;

interface Undo {
  id: string;
  revision: number;
  text: string;
  until: number;
}
interface Ask {
  row: Row;
  action: Action;
  current: { appointmentId: string; customerName: string };
}

/** Tezgâh tableti: koltuktakiler, sıra ve tek dokunuşla durum butonları. */
export function Counter({ token, onUnpaired }: { token: string; onUnpaired: () => void }) {
  const live = useLiveBoard(token, onUnpaired);
  useTick(1000);
  useWakeLock();
  const [pending, setPending] = useState<string | null>(null);
  const [undo, setUndo] = useState<Undo | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const [allDone, setAllDone] = useState(false);
  // Kapıdan gelen (null: koltuk seçilmeden), boş koltuğa alma, koltuk ekleme pencereleri
  const [walkIn, setWalkIn] = useState<{ staffId: string | null } | null>(null);
  const [take, setTake] = useState<{ row: QueueRow; toStaff: { id: string; name: string } } | null>(null);
  const [chairOpen, setChairOpen] = useState(false);
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const say = (text: string) => {
    setToast(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 4500);
  };
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  const now = live.serverNow();
  // "Geri Al" 10 saniye görünür
  useEffect(() => {
    if (!undo) return;
    const t = setTimeout(() => setUndo(null), Math.max(0, undo.until - Date.now() - (now - Date.now())));
    return () => clearTimeout(t);
  }, [undo]);

  const act = async (row: Row, action: Action, completeCurrent = false) => {
    if (pending || row.revision === undefined) return;
    setPending(row.id);
    setAsk(null);
    try {
      const r = await changeStatus(token, row.id, { action, revision: row.revision, completeCurrent });
      setUndo({ id: row.id, revision: r.revision, text: `${row.customerName} ${ACTION_DONE[action]}`, until: live.serverNow() + UNDO_MS });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'ANOTHER_IN_PROGRESS') {
        setAsk({ row, action, current: (e.body as { current: Ask['current'] }).current });
      } else if (e instanceof ApiError && (e.code === 'STALE_REVISION' || e.code === 'INVALID_TRANSITION' || e.status === 404)) {
        say('Bu randevu başka bir cihazdan değiştirilmiş; liste yenilendi.');
      } else if (e instanceof ApiError && e.status === 401) {
        onUnpaired();
      } else say(errorText(e));
    } finally {
      setPending(null);
      await live.refresh();
    }
  };

  const doUndo = async () => {
    if (!undo || pending) return;
    setPending(undo.id);
    try {
      await undoStatus(token, undo.id, undo.revision);
      say('Geri alındı.');
    } catch (e) {
      say(e instanceof ApiError && e.code === 'UNDO_EXPIRED' ? 'Geri alma süresi doldu.' : e instanceof ApiError && e.code === 'STALE_REVISION' ? 'Randevu bu arada değişmiş; geri alınamadı.' : errorText(e));
    } finally {
      setUndo(null);
      setPending(null);
      await live.refresh();
    }
  };

  const data = live.data;
  if (!data) {
    return (
      <div className="b-root b-counter">
        <div className="b-loading">{live.error ?? 'Sıra yükleniyor…'}</div>
      </div>
    );
  }
  const tz = data.shop.timezone;
  const staffName = (id: string) => data.staff.find((s) => s.id === id)?.name ?? '';
  const finished = (text: string) => {
    setWalkIn(null);
    setTake(null);
    setChairOpen(false);
    say(text);
    void live.refresh();
  };

  return (
    <div className="b-root b-counter">
      <BoardHeader shop={data.shop} subtitle="Canlı sıra · Tezgâh modu" now={now} conn={live.conn}>
        <button type="button" className="b-btn b-btn-start b-head-btn" onClick={() => setWalkIn({ staffId: null })}>
          + Müşteri
        </button>
        <button type="button" className="b-icon-btn" aria-label="Menü" aria-haspopup="dialog" onClick={() => setMenu(true)}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <circle cx="5" cy="12" r="2" />
            <circle cx="12" cy="12" r="2" />
            <circle cx="19" cy="12" r="2" />
          </svg>
        </button>
      </BoardHeader>

      <main className="b-main">
        <section className="b-chairs" aria-label="Şu an koltukta">
          <h2 className="b-label">Şu an koltukta</h2>
          {data.staff.map((s) => (
            <ChairCard
              key={s.id}
              staffName={s.name}
              cur={data.inChair.find((c) => c.staffId === s.id) ?? null}
              next={data.queue.find((q) => q.staffId === s.id) ?? null}
              cand={takeCandidate(data, s.id, now)}
              candFrom={staffName}
              tz={tz}
              now={now}
              pending={pending}
              onAct={act}
              onWalkIn={() => setWalkIn({ staffId: s.id })}
              onTake={(row) => setTake({ row, toStaff: s })}
            />
          ))}
          {data.staff.length === 0 && <p className="b-muted">Henüz çalışan eklenmemiş.</p>}
          <button type="button" className="b-chair-add" onClick={() => setChairOpen(true)}>
            + Koltuk ekle
          </button>
          {undo && (
            <div role="status" className="b-undo">
              <span>{undo.text}</span>
              <button type="button" className="b-btn-ghost" disabled={pending !== null} onClick={() => void doUndo()}>
                Geri Al <span className="b-count">{Math.max(0, Math.ceil((undo.until - now) / 1000))}</span>
              </button>
            </div>
          )}
        </section>

        <section className="b-queue" aria-label="Sıradakiler">
          <div className="b-queue-head">
            <h2 className="b-label">Sıradakiler</h2>
            <span className="b-muted">{data.queue.length} randevu · saat sırasına göre</span>
          </div>
          <div className="b-card b-table-wrap">
            {data.queue.length === 0 ? (
              <p className="b-empty">Bugün için bekleyen randevu yok.</p>
            ) : (
              <table className="b-table">
                <thead>
                  <tr>
                    <th scope="col">Saat</th>
                    <th scope="col">Müşteri</th>
                    <th scope="col">Hizmet</th>
                    <th scope="col">Durum</th>
                    <th scope="col" className="b-right">
                      İşlem
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.queue.map((r) => (
                    <QueueLine key={r.id} r={r} tz={tz} staffName={staffName(r.staffId)} pending={pending} onAct={act} />
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {data.doneCount > 0 && (
            <div className="b-done">
              <div className="b-done-head">
                <span className="b-label">Bitenler · {data.doneCount}</span>
                {data.done.length > 4 && (
                  <button type="button" className="b-link" onClick={() => setAllDone((v) => !v)}>
                    {allDone ? 'Daha az göster' : 'Tümünü göster'}
                  </button>
                )}
              </div>
              {(allDone ? data.done : data.done.slice(0, 4)).map((x) => (
                <div key={x.id} className="b-done-row">
                  <span className="b-done-time">{hm(x.startsAt, tz)}</span>
                  <span className="b-done-name">
                    {x.customerName} · {x.serviceName} · {staffName(x.staffId)}
                  </span>
                  <span className={x.status === 'COMPLETED' ? 'b-ok' : 'b-bad'}>{STATUS_LABEL[x.status]}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      </main>

      {ask && (
        <div className="b-modal" role="dialog" aria-modal="true" aria-labelledby="ask-title">
          <div className="b-modal-box">
            <h2 id="ask-title">Koltuk dolu</h2>
            <p>
              {staffName(ask.row.staffId)} şu an <b>{ask.current.customerName}</b> ile işlemde. Onu tamamlayıp <b>{ask.row.customerName}</b> işleme alınsın mı?
            </p>
            <div className="b-modal-actions">
              <button type="button" className="b-btn b-btn-secondary" onClick={() => setAsk(null)}>
                Vazgeç
              </button>
              <button type="button" className="b-btn b-btn-start" disabled={pending !== null} onClick={() => void act(ask.row, ask.action, true)}>
                Tamamla ve başlat
              </button>
            </div>
          </div>
        </div>
      )}

      {walkIn && <WalkInDialog token={token} data={data} staffId={walkIn.staffId} onClose={() => setWalkIn(null)} onDone={finished} onUnpaired={onUnpaired} />}
      {take && (
        <MoveDialog
          token={token}
          row={take.row}
          toStaff={take.toStaff}
          fromName={staffName(take.row.staffId)}
          onClose={() => {
            setTake(null);
            void live.refresh();
          }}
          onDone={finished}
          onUnpaired={onUnpaired}
        />
      )}
      {chairOpen && <AddChairDialog token={token} onClose={() => setChairOpen(false)} onDone={finished} onUnpaired={onUnpaired} />}

      {menu && <Menu token={token} onClose={() => setMenu(false)} onUnpaired={onUnpaired} say={say} />}

      {toast && (
        <div className="b-toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}

function ChairCard(p: {
  staffName: string;
  cur: ChairRow | null;
  next: QueueRow | null;
  cand: QueueRow | null;
  candFrom: (staffId: string) => string;
  tz: string;
  now: number;
  pending: string | null;
  onAct: (r: Row, a: Action) => void;
  onWalkIn: () => void;
  onTake: (r: QueueRow) => void;
}) {
  const { cur, next, tz, now } = p;
  if (cur) {
    const plannedEnd = Date.parse(cur.startedAt ?? cur.startsAt) + cur.durationMin * 60_000;
    const overMin = Math.floor((now - plannedEnd) / 60_000);
    return (
      <article className="b-chair busy">
        <div className="b-chair-top">
          <span className="b-chair-staff">{p.staffName}</span>
          <span className="b-chip b-chip-progress">İşlemde</span>
        </div>
        <div className="b-chair-who">
          <span className="b-chair-name">{cur.customerName}</span>
          <span className="b-chair-service">
            {cur.serviceName} · {cur.durationMin} dk
          </span>
          {cur.note && <span className="b-note">Not: {cur.note}</span>}
        </div>
        <div className="b-chair-times">
          <span>
            Başladı <strong>{hm(cur.startedAt ?? cur.startsAt, tz)}</strong>
          </span>
          {overMin > 0 ? (
            <span className="b-late">Süre {overMin} dk aştı</span>
          ) : (
            <span>
              Tahmini bitiş <strong>{hm(new Date(plannedEnd).toISOString(), tz)}</strong>
            </span>
          )}
        </div>
        <div className="b-progress" aria-hidden="true">
          <div style={{ width: `${progressOf(cur.startedAt, cur.startsAt, cur.durationMin, now)}%` }} className={overMin > 0 ? 'over' : ''} />
        </div>
        <button type="button" className="b-btn b-btn-complete b-btn-big" disabled={p.pending !== null} onClick={() => p.onAct(cur, 'COMPLETE')}>
          {p.pending === cur.id ? '…' : 'Tamamla'}
        </button>
      </article>
    );
  }
  return (
    <article className="b-chair">
      <div className="b-chair-top">
        <span className="b-chair-staff">{p.staffName}</span>
        <span className="b-chip">Boş</span>
      </div>
      <span className="b-chair-empty">Koltuk boş</span>
      {next ? (
        <>
          <span className="b-muted b-chair-next">
            Sıradaki: <strong>{next.customerName}</strong> · {hm(next.startsAt, tz)}
            {next.status === 'CHECKED_IN' && <span className="b-chip b-chip-arrived b-chip-sm">Geldi</span>}
          </span>
          <button type="button" className="b-btn b-btn-start b-btn-big" disabled={p.pending !== null} onClick={() => p.onAct(next, 'START')}>
            {p.pending === next.id ? '…' : 'İşleme Al'}
          </button>
        </>
      ) : (
        !p.cand && <span className="b-muted">Bugün bekleyen yok</span>
      )}
      {p.cand && (
        <div className="b-take">
          <span className="b-muted">
            Bekleyen müşteri · {p.candFrom(p.cand.staffId)} sırasında
            <span className="b-chip b-chip-arrived b-chip-sm">Geldi</span>
          </span>
          <span className="b-take-who">
            <strong>{p.cand.customerName}</strong> · {p.cand.serviceName}, {p.cand.durationMin} dk
          </span>
          <button type="button" className={`b-btn b-btn-big ${next ? 'b-btn-take' : 'b-btn-start'}`} disabled={p.pending !== null} onClick={() => p.cand && p.onTake(p.cand)}>
            Bu koltuğa al
          </button>
        </div>
      )}
      <button type="button" className="b-btn b-btn-secondary b-chair-walk" disabled={p.pending !== null} onClick={p.onWalkIn}>
        + Kapıdan gelen müşteri
      </button>
    </article>
  );
}

function QueueLine({ r, tz, staffName, pending, onAct }: { r: QueueRow; tz: string; staffName: string; pending: string | null; onAct: (r: Row, a: Action) => void }) {
  const arrived = r.status === 'CHECKED_IN';
  const primary = r.actions?.primary ?? null;
  return (
    <tr className={pending === r.id ? 'b-row-busy' : undefined}>
      <td>
        <div className="b-cell">
          <span className="b-time">{hm(r.startsAt, tz)}</span>
          {r.delayMin > 0 && (
            <span className="b-late">
              Tahmini {hm(r.estimatedStart, tz)} (+{r.delayMin} dk)
            </span>
          )}
        </div>
      </td>
      <td>
        <div className="b-cell">
          <span className="b-name">
            {r.customerName}
            {r.source === 'WALK_IN' && <span className="b-chip b-chip-sm">Kayıtsız</span>}
          </span>
          <span className="b-muted">{phoneText(r.phone)}</span>
          {r.note && <span className="b-note">Not: {r.note}</span>}
        </div>
      </td>
      <td>
        <div className="b-cell">
          <span>{r.serviceName}</span>
          <span className="b-muted">
            {staffName} · {r.durationMin} dk
          </span>
        </div>
      </td>
      <td>
        <span className={`b-chip ${arrived ? 'b-chip-arrived' : ''}`}>{STATUS_LABEL[r.status]}</span>
      </td>
      <td className="b-right">
        <div className="b-actions">
          {r.actions?.secondary.includes('NO_SHOW') && (
            <button type="button" className="b-btn b-btn-secondary" disabled={pending !== null} onClick={() => onAct(r, 'NO_SHOW')}>
              Gelmedi
            </button>
          )}
          {primary && (
            <button type="button" className={`b-btn ${primary === 'START' ? 'b-btn-start' : 'b-btn-arrive'}`} disabled={pending !== null} onClick={() => onAct(r, primary)}>
              {pending === r.id ? '…' : ACTION_LABEL[primary]}
            </button>
          )}
        </div>
      </td>
    </tr>
  );
}

// ───────────────────────── menü: TV ekle, bağlı ekranlar, bağlantıyı kaldır ─────────────────────────

function Menu({ token, onClose, onUnpaired, say }: { token: string; onClose: () => void; onUnpaired: () => void; say: (t: string) => void }) {
  const [code, setCode] = useState('');
  const [name, setName] = useState('Salon ekranı');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [devices, setDevices] = useState<DeviceInfo[] | null>(null);
  const [confirmUnpair, setConfirmUnpair] = useState(false);

  const load = () =>
    listDevices(token)
      .then((r) => setDevices(r.devices))
      .catch(() => setDevices([]));
  useEffect(() => {
    void load();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const claim = async () => {
    const digits = code.replace(/\D/g, '');
    if (digits.length !== 6) return setError('TV ekranındaki 6 haneli kodu yaz.');
    setBusy(true);
    setError(null);
    try {
      await claimPairing(token, digits, name.trim() || 'Salon ekranı');
      setCode('');
      say('TV ekranı bağlandı.');
      await load();
    } catch (e) {
      setError(
        e instanceof ApiError && e.code === 'PAIRING_NOT_FOUND'
          ? 'Kod bulunamadı ya da süresi doldu. TV ekranındaki güncel kodu yaz.'
          : e instanceof ApiError && e.code === 'TOO_MANY_ATTEMPTS'
            ? 'Çok fazla yanlış kod girildi. Birkaç dakika sonra tekrar dene.'
            : errorText(e),
      );
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    try {
      await revokeDevice(token, id);
      await load();
    } catch (e) {
      say(errorText(e));
    }
  };

  const unpair = async () => {
    try {
      await unpairSelf(token);
    } finally {
      onUnpaired();
    }
  };

  const seen = (iso: string | null) => {
    if (!iso) return 'hiç bağlanmadı';
    const min = Math.round((Date.now() - Date.parse(iso)) / 60_000);
    return min <= 1 ? 'şu an bağlı' : min < 60 ? `${min} dk önce görüldü` : `${Math.round(min / 60)} saat önce görüldü`;
  };

  return (
    <div className="b-modal" role="dialog" aria-modal="true" aria-labelledby="menu-title" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="b-modal-box b-menu">
        <div className="b-menu-head">
          <h2 id="menu-title">Ekran ayarları</h2>
          <button type="button" className="b-icon-btn" aria-label="Kapat" onClick={onClose}>
            ✕
          </button>
        </div>

        <section className="b-menu-sec">
          <h3>TV ekranı ekle</h3>
          <p className="b-muted">
            TV'nin tarayıcısında <b>{location.host}/ekran</b> adresini aç ve "Salon ekranı"nı seç. TV'de görünen 6 haneli kodu buraya yaz.
          </p>
          <form
            className="b-pair-form"
            onSubmit={(e) => {
              e.preventDefault();
              void claim();
            }}
          >
            <label className="b-field">
              <span>Kod</span>
              <input value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="off" placeholder="123 456" maxLength={7} className="b-code-input" />
            </label>
            <label className="b-field">
              <span>Ekranın adı</span>
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
            </label>
            <button type="submit" className="b-btn b-btn-start" disabled={busy}>
              {busy ? 'Bağlanıyor…' : 'Bağla'}
            </button>
          </form>
          {error && (
            <p className="b-error" role="alert">
              {error}
            </p>
          )}
        </section>

        <section className="b-menu-sec">
          <h3>Bağlı ekranlar</h3>
          {devices === null ? (
            <p className="b-muted">Yükleniyor…</p>
          ) : (
            <ul className="b-devices">
              {devices.map((d) => (
                <li key={d.id}>
                  <span>
                    <strong>{d.name}</strong>
                    <span className="b-muted">
                      {' '}
                      · {d.scope === 'BOARD_TV' ? 'TV' : 'Tablet'}
                      {d.screen ? ` · ${d.screen.replace('x', '×')}` : ''} · {d.current ? 'bu cihaz' : seen(d.lastSeenAt)}
                    </span>
                  </span>
                  {!d.current && (
                    <button type="button" className="b-btn-ghost" onClick={() => void remove(d.id)}>
                      Kaldır
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="b-menu-sec b-menu-row">
          <button type="button" className="b-btn b-btn-secondary" onClick={toggleFullscreen}>
            Tam ekran
          </button>
          {!confirmUnpair ? (
            <button type="button" className="b-btn b-btn-danger" onClick={() => setConfirmUnpair(true)}>
              Bu tabletin bağlantısını kaldır
            </button>
          ) : (
            <button type="button" className="b-btn b-btn-danger" onClick={() => void unpair()}>
              Eminim, bağlantıyı kaldır
            </button>
          )}
        </section>
      </div>
    </div>
  );
}

