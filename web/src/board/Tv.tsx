import { useEffect, useMemo, useRef, useState } from 'react';
import { renderSVG } from 'uqr';
import type { ChairRow, QueueRow } from './api';
import { BoardHeader, hm, progressOf } from './common';
import { toggleFullscreen, useLiveBoard, useTick, useWakeLock } from './live';

const CALLED_MS = 8_000; // koltuğa yeni biri geçince kart bu süre boyunca vurgulanır
const MAX_ROWS = 8;
const HIDE_UNSEEN_AFTER_MIN = 60; // gelmeyip işaretlenmemiş eski randevular salonda gösterilmez

/** Salona dönük ekran: yalnızca gösterim, isimler maskeli ("Ahmet Y."), büyük yazı, randevu QR'ı. */
export function Tv({ token, onUnpaired }: { token: string; onUnpaired: () => void }) {
  const live = useLiveBoard(token, onUnpaired);
  useTick(1000);
  useWakeLock();
  const idle = useIdleCursor();

  // "Sıradaki müşteri koltuğa" vurgusu
  const lastInChair = useRef<Map<string, string> | null>(null);
  const [called, setCalled] = useState<Map<string, number>>(new Map());
  useEffect(() => {
    const d = live.data;
    if (!d) return;
    const nowMap = new Map(d.inChair.map((c) => [c.staffId, c.id]));
    const prev = lastInChair.current;
    lastInChair.current = nowMap;
    if (!prev) return; // ilk yüklemede vurgu yok
    const fresh = [...nowMap].filter(([staffId, id]) => prev.get(staffId) !== id).map(([staffId]) => staffId);
    if (fresh.length === 0) return;
    setCalled((m) => {
      const next = new Map(m);
      for (const s of fresh) next.set(s, Date.now() + CALLED_MS);
      return next;
    });
  }, [live.data]);

  const data = live.data;
  const qrSvg = useMemo(() => {
    if (!data) return '';
    return renderSVG(`${location.origin}/q/${encodeURIComponent(data.shop.shortCode)}`, { border: 2 });
  }, [data?.shop.shortCode]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!data) {
    return (
      <div className="b-root b-tv">
        <div className="b-loading">{live.error ?? 'Sıra yükleniyor…'}</div>
      </div>
    );
  }

  const now = live.serverNow();
  const tz = data.shop.timezone;
  const staffName = (id: string) => data.staff.find((s) => s.id === id)?.name ?? '';
  const queue = data.queue.filter((q) => !(q.status === 'BOOKED' && now - Date.parse(q.startsAt) > HIDE_UNSEEN_AFTER_MIN * 60_000));
  const shown = queue.slice(0, MAX_ROWS);
  const host = `${location.host}/${data.shop.slug}`;

  return (
    <div className={`b-root b-tv${idle ? ' b-idle' : ''}`}>
      <BoardHeader shop={data.shop} subtitle="Canlı sıra" now={now} conn={live.conn}>
        {!idle && !document.fullscreenElement && (
          <button type="button" className="b-btn b-btn-secondary b-fs-btn" onClick={toggleFullscreen}>
            Tam ekran
          </button>
        )}
      </BoardHeader>

      <main className="b-tv-main">
        <section className={`b-tv-chairs n${Math.min(data.staff.length, 4)}`} aria-label="Şu an koltukta">
          <h2 className="b-label">Şu an koltukta</h2>
          <div className="b-tv-chair-grid">
            {data.staff.map((s) => (
              <TvChair
                key={s.id}
                staffName={s.name}
                cur={data.inChair.find((c) => c.staffId === s.id) ?? null}
                next={queue.find((q) => q.staffId === s.id) ?? null}
                called={(called.get(s.id) ?? 0) > now}
                tz={tz}
                now={now}
              />
            ))}
          </div>
        </section>

        <section className="b-tv-queue" aria-label="Sıradakiler">
          <h2 className="b-label">Sıradakiler</h2>
          {shown.length === 0 ? (
            <p className="b-tv-empty">Şu an bekleyen yok</p>
          ) : (
            <ol className="b-tv-list">
              {shown.map((q) => (
                <li key={q.id} className={q.status === 'CHECKED_IN' ? 'arrived' : undefined}>
                  <span className="b-tv-time">
                    {hm(q.delayMin > 0 ? q.estimatedStart : q.startsAt, tz)}
                    {q.delayMin > 0 && <span className="b-tv-delay">+{q.delayMin} dk</span>}
                  </span>
                  <span className="b-tv-name">{q.customerName}</span>
                  <span className="b-tv-staff">{staffName(q.staffId)}</span>
                  <span className={`b-chip ${q.status === 'CHECKED_IN' ? 'b-chip-arrived' : ''}`}>{q.status === 'CHECKED_IN' ? 'Geldi' : 'Bekleniyor'}</span>
                </li>
              ))}
            </ol>
          )}
          {queue.length > shown.length && <p className="b-tv-more">+{queue.length - shown.length} kişi daha</p>}
        </section>
      </main>

      <footer className="b-tv-foot">
        <div className="b-qr" aria-label="Randevu sayfasının QR kodu" dangerouslySetInnerHTML={{ __html: qrSvg }} />
        <div className="b-tv-foot-text">
          <strong>Sıra beklemeden randevu al</strong>
          <span>Telefonunun kamerasıyla QR kodu okut ya da {host} adresini aç.</span>
        </div>
      </footer>
    </div>
  );
}

function TvChair({ staffName, cur, next, called, tz, now }: { staffName: string; cur: ChairRow | null; next: QueueRow | null; called: boolean; tz: string; now: number }) {
  if (cur) {
    const plannedEnd = Date.parse(cur.startedAt ?? cur.startsAt) + cur.durationMin * 60_000;
    return (
      <article className={`b-tv-chair busy${called ? ' called' : ''}`} aria-live="polite">
        <div className="b-chair-top">
          <span className="b-tv-chair-staff">{staffName}</span>
          <span className="b-chip b-chip-progress">İşlemde</span>
        </div>
        <span className="b-tv-chair-name">{cur.customerName}</span>
        <span className="b-tv-chair-service">{cur.serviceName}</span>
        <div className="b-progress" aria-hidden="true">
          <div style={{ width: `${progressOf(cur.startedAt, cur.startsAt, cur.durationMin, now)}%` }} />
        </div>
        <span className="b-tv-chair-end">{now < plannedEnd ? `Tahmini bitiş ${hm(new Date(plannedEnd).toISOString(), tz)}` : 'Birazdan bitiyor'}</span>
      </article>
    );
  }
  return (
    <article className="b-tv-chair">
      <div className="b-chair-top">
        <span className="b-tv-chair-staff">{staffName}</span>
        <span className="b-chip">Boş</span>
      </div>
      <span className="b-tv-chair-free">Koltuk boş</span>
      {next && (
        <span className="b-tv-chair-next">
          Sıradaki: <strong>{next.customerName}</strong>
        </span>
      )}
    </article>
  );
}

/** Fare 3 saniye kıpırdamazsa imleç ve "Tam ekran" düğmesi gizlenir. */
function useIdleCursor() {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const wake = () => {
      setIdle(false);
      clearTimeout(t);
      t = setTimeout(() => setIdle(true), 3000);
    };
    wake();
    window.addEventListener('mousemove', wake);
    window.addEventListener('touchstart', wake);
    window.addEventListener('keydown', wake);
    return () => {
      clearTimeout(t);
      window.removeEventListener('mousemove', wake);
      window.removeEventListener('touchstart', wake);
      window.removeEventListener('keydown', wake);
    };
  }, []);
  return idle;
}
