import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { renderSVG } from 'uqr';
import type { BoardData, ChairRow, QueueRow } from './api';
import { BoardHeader, hm, progressOf } from './common';
import type { Connection } from './live';
import { toggleFullscreen, useLiveBoard, useTick, useWakeLock } from './live';
import { pickProfile } from './layout';
import type { BoardProfile } from './layout';

const CALLED_MS = 8_000; // koltuğa yeni biri geçince kart bu süre boyunca vurgulanır
const HIDE_UNSEEN_AFTER_MIN = 60; // gelmeyip işaretlenmemiş eski randevular salonda gösterilmez

/** Salona dönük ekran: yalnızca gösterim, isimler maskeli ("Ahmet Y."), büyük yazı, randevu QR'ı. */
export function Tv({ token, onUnpaired }: { token: string; onUnpaired: () => void }) {
  const live = useLiveBoard(token, onUnpaired);
  useTick(1000);
  useWakeLock();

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

  if (!live.data) {
    return (
      <div className="b-root b-tv">
        <div className="b-loading">{live.error ?? 'Sıra yükleniyor…'}</div>
      </div>
    );
  }
  return <TvView data={live.data} now={live.serverNow()} conn={live.conn} called={called} profiles={live.data.layout} />;
}

/** Ekranın genişliği (pencere büyüyüp küçülünce profil yeniden seçilir) */
function useWidth() {
  const [w, setW] = useState(() => window.innerWidth);
  useEffect(() => {
    const on = () => setW(window.innerWidth);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return w;
}

/**
 * Salon ekranının görünümü (canlı TV ve Süper Admin'deki önizleme aynı bileşeni kullanır). Çözünürlüğe uyan profil:
 * koltuklar alt alta ya da sütunlu, yazı boyutu, sıradakiler sütunu, satır sayısı, QR.
 */
export function TvView(p: { data: BoardData; now: number; conn: Connection; called?: Map<string, number>; profiles?: BoardProfile[]; preview?: boolean }) {
  const { data, now } = p;
  const idle = useIdleCursor();
  const width = useWidth();
  const profile = pickProfile(p.profiles, width);

  // Yazı boyutu: TV'de bütün ölçüler rem; kök yazı boyutu ekrana göre (board.css) × profilin yüzdesi
  useEffect(() => {
    const html = document.documentElement;
    html.style.setProperty('--tv-scale', String(profile.scale / 100));
    return () => void html.style.removeProperty('--tv-scale');
  }, [profile.scale]);

  const qrSvg = useMemo(() => renderSVG(`${location.origin}/q/${encodeURIComponent(data.shop.shortCode)}`, { border: 2 }), [data.shop.shortCode]);

  const tz = data.shop.timezone;
  const staffName = (id: string) => data.staff.find((s) => s.id === id)?.name ?? '';
  const queue = data.queue.filter((q) => !(q.status === 'BOOKED' && now - Date.parse(q.startsAt) > HIDE_UNSEEN_AFTER_MIN * 60_000));
  // Profildeki satır sayısı ama en çok ekrana sığan kadar (fazlası "+N kişi daha")
  const queueRef = useRef<HTMLElement>(null);
  const fit = useRowsThatFit(queueRef, [width, profile.scale, queue.length, profile.showQr]);
  const shown = queue.slice(0, Math.max(1, Math.min(profile.queueRows, fit)));
  const host = `${location.host}/${data.shop.slug}`;
  const called = p.called ?? new Map<string, number>();

  return (
    <div className={`b-root b-tv chairs-${profile.chairs}${idle ? ' b-idle' : ''}`} data-profile={profile.id} style={{ ['--tv-queue' as string]: profile.queueWidth }}>
      <BoardHeader shop={data.shop} subtitle="Canlı sıra" now={now} conn={p.conn}>
        {!p.preview && !idle && !document.fullscreenElement && (
          <button type="button" className="b-btn b-btn-secondary b-fs-btn" onClick={toggleFullscreen}>
            Tam ekran
          </button>
        )}
      </BoardHeader>

      <main className="b-tv-main">
        <section className="b-tv-chairs" aria-label="Şu an koltukta">
          <h2 className="b-label">Şu an koltukta</h2>
          <div className={`b-tv-chair-grid n${Math.min(data.staff.length, 8)}`}>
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

        <section className="b-tv-queue" aria-label="Sıradakiler" ref={queueRef}>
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

      {profile.showQr && (
        <footer className="b-tv-foot">
          <div className="b-qr" aria-label="Randevu sayfasının QR kodu" dangerouslySetInnerHTML={{ __html: qrSvg }} />
          <div className="b-tv-foot-text">
            <strong>Sıra beklemeden randevu al</strong>
            <span>Telefonunun kamerasıyla QR kodu okut ya da {host} adresini aç.</span>
          </div>
        </footer>
      )}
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
        <div className="b-tv-chair-info">
          <span className="b-tv-chair-service">{cur.serviceName}</span>
          <span className="b-tv-chair-end">{now < plannedEnd ? `Tahmini bitiş ${hm(new Date(plannedEnd).toISOString(), tz)}` : 'Birazdan bitiyor'}</span>
        </div>
        <div className="b-progress" aria-hidden="true">
          <div style={{ width: `${progressOf(cur.startedAt, cur.startsAt, cur.durationMin, now)}%` }} />
        </div>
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

/**
 * Sıradakiler sütununa kaç satır sığar: sütunun yüksekliği − başlık − "+N kişi daha" satırı, bir satırın yüksekliğine
 * bölünür. Ölçülemezse (ilk çizim) sınır yok.
 */
function useRowsThatFit(ref: React.RefObject<HTMLElement | null>, deps: unknown[]) {
  const [fit, setFit] = useState(Infinity);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const li = el.querySelector('li');
      const list = el.querySelector('ol');
      if (!li || !list) return setFit(Infinity);
      const title = el.querySelector('.b-label')?.getBoundingClientRect().height ?? 0;
      const gap = parseFloat(getComputedStyle(el).rowGap || '0') || 0;
      const pad = list.getBoundingClientRect().height - [...list.children].reduce((h, c) => h + c.getBoundingClientRect().height, 0);
      const more = li.getBoundingClientRect().height * 0.6 + gap; // "+N kişi daha" için yer
      const room = el.clientHeight - title - gap - Math.max(0, pad) - more;
      setFit(Math.max(1, Math.floor(room / li.getBoundingClientRect().height)));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  return fit;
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
