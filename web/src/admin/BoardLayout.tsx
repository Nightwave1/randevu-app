import { useEffect, useMemo, useRef, useState } from 'react';
import type { AdminApi, BoardLayoutData } from './api';
import { CHAIR_LAYOUT_LABEL, pickProfile } from '../board/layout';
import type { BoardProfile, ChairLayout } from '../board/layout';
import { errorText, relative } from './format';
import { Loading, PageHead, useLoad } from './ui';

/** Önizlemede seçilebilen ekran boyutları (tarayıcının bildirdiği CSS pikseli). */
const SIZES = [
  { w: 1280, h: 720, label: '1280×720' },
  { w: 1366, h: 768, label: '1366×768' },
  { w: 1920, h: 1080, label: '1920×1080' },
  { w: 2560, h: 1440, label: '2560×1440' },
  { w: 3840, h: 2160, label: '3840×2160' },
  { w: 1080, h: 1920, label: 'Dikey 1080×1920' },
];

const same = (a: BoardProfile[], b: BoardProfile[]) => JSON.stringify(a) === JSON.stringify(b);

/** Profil listesindeki sorun (genişlikler küçükten büyüğe, son profil "ve üstü"); yoksa null. */
function problemOf(list: BoardProfile[]): string | null {
  if (list.length === 0) return 'En az bir profil olmalı.';
  for (const [i, p] of list.entries()) {
    if (!p.name.trim()) return `${i + 1}. profilin adı boş.`;
    if (i < list.length - 1) {
      if (p.maxWidth === null || !Number.isInteger(p.maxWidth) || p.maxWidth < 320 || p.maxWidth > 8000) return `${p.name}: genişlik 320–8000 px arasında olmalı.`;
      const prev = list[i - 1]?.maxWidth;
      if (i > 0 && prev !== null && prev !== undefined && p.maxWidth <= prev) return `${p.name}: genişlikler küçükten büyüğe sıralanmalı.`;
    }
  }
  return null;
}

/**
 * Süper Admin → Sıra ekranı: salon ekranının (TV) görünümü çözünürlüğe göre. Her profil bir genişliğe kadar geçerli
 * (son profil "ve üstü"); TV kendi genişliğine uyan profili kullanır. Sağda gerçek salon ekranının örnek verilerle
 * önizlemesi, altta dükkânlardaki TV'lerin bildirdiği ekran boyutları.
 */
export function BoardLayoutScreen({ api }: { api: AdminApi }) {
  const s = useLoad(() => api.boardLayout(), [api]);
  const [draft, setDraft] = useState<BoardProfile[] | null>(null);
  const [size, setSize] = useState(SIZES[2]);
  const [chairs, setChairs] = useState(3);
  const [queue, setQueue] = useState(6);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  if (!s.data) return <Loading error={s.error} onRetry={s.reload} />;
  const saved = s.data.profiles;
  const profiles = draft ?? saved;
  const dirty = !same(profiles, saved);
  const problem = problemOf(profiles);
  const active = pickProfile(profiles, size.w);

  const update = (i: number, patch: Partial<BoardProfile>) => {
    setNote(null);
    setDraft(profiles.map((p, k) => (k === i ? { ...p, ...patch } : p)));
  };
  const remove = (i: number) => {
    const next = profiles.filter((_, k) => k !== i);
    if (next.length) next[next.length - 1] = { ...next[next.length - 1], maxWidth: null };
    setNote(null);
    setDraft(next);
  };
  const add = () => {
    // Son profilden ("ve üstü") önce yeni bir genişlik basamağı
    const prevMax = profiles.length > 1 ? (profiles[profiles.length - 2].maxWidth ?? 1280) : 1280;
    const last = profiles[profiles.length - 1];
    const fresh: BoardProfile = { ...last, id: `p-${Date.now().toString(36)}`, name: `${prevMax + 400} px'e kadar`, maxWidth: prevMax + 400 };
    setNote(null);
    setDraft([...profiles.slice(0, -1), fresh, last]);
  };
  const save = async (list: BoardProfile[], msg: string) => {
    setBusy(true);
    setNote(null);
    try {
      await api.saveBoardLayout(list);
      setDraft(null);
      await s.reload();
      setNote({ tone: 'ok', text: msg });
    } catch (e) {
      setNote({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHead title="Sıra ekranı (TV) görünümü">
        <button type="button" className="a-btn a-btn-secondary" disabled={busy || same(profiles, s.data.defaults)} onClick={() => setDraft(s.data!.defaults)}>
          Varsayılana dön
        </button>
        {dirty && (
          <button type="button" className="a-btn a-btn-secondary" disabled={busy} onClick={() => setDraft(null)}>
            Vazgeç
          </button>
        )}
        <button type="button" className="a-btn a-btn-dark" disabled={busy || !dirty || problem !== null} onClick={() => void save(profiles, 'Kaydedildi. Dükkânlardaki TV ekranları en geç 30 saniye içinde yeni görünüme geçer.')}>
          {busy ? 'Kaydediliyor…' : 'Kaydet'}
        </button>
      </PageHead>
      <p className="a-muted a-tv-lead">
        Salon ekranı kendi genişliğine uyan profili kullanır: genişlik profilin sınırına kadar o profil, son profil "ve üstü". Genişlik, ekranın tarayıcıya
        bildirdiği boyuttur (çoğu 4K televizyon 1920 bildirir); dükkânlardaki ekranların bildirdiği boyutlar sayfanın altında.
      </p>
      {(problem || note) && (
        <p className={problem || note?.tone === 'error' ? 'a-error' : 'a-ok'} role="status">
          {problem ?? note?.text}
        </p>
      )}

      <div className="a-tv">
        <section className="a-card a-pad a-tv-profiles" aria-labelledby="h-tv-profiles">
          <h2 id="h-tv-profiles" className="a-card-title">
            Çözünürlük profilleri
          </h2>
          {profiles.map((p, i) => (
            <ProfileEditor
              key={p.id}
              p={p}
              last={i === profiles.length - 1}
              from={i === 0 ? 0 : (profiles[i - 1].maxWidth ?? 0) + 1}
              on={p.id === active.id}
              canRemove={profiles.length > 1}
              onChange={(patch) => update(i, patch)}
              onRemove={() => remove(i)}
            />
          ))}
          {profiles.length < 6 && (
            <button type="button" className="a-btn a-btn-secondary a-tv-add" onClick={add}>
              + Çözünürlük ekle
            </button>
          )}
        </section>

        <section className="a-card a-pad a-tv-preview" aria-labelledby="h-tv-preview">
          <h2 id="h-tv-preview" className="a-card-title">
            Önizleme
          </h2>
          <div className="a-seg" role="group" aria-label="Ekran boyutu">
            {SIZES.map((x) => (
              <button key={x.label} type="button" aria-pressed={x.label === size.label} onClick={() => setSize(x)}>
                {x.label}
              </button>
            ))}
          </div>
          <div className="a-tv-controls">
            <label className="a-field">
              <span>Koltuk</span>
              <select value={chairs} onChange={(e) => setChairs(Number(e.target.value))}>
                {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <label className="a-field">
              <span>Sırada bekleyen</span>
              <select value={queue} onChange={(e) => setQueue(Number(e.target.value))}>
                {[0, 2, 4, 6, 8, 10, 12].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <p className="a-muted">
              Bu boyutta: <strong>{active.name}</strong> profili
            </p>
          </div>
          <Preview w={size.w} h={size.h} profiles={profiles} chairs={chairs} queue={queue} />
        </section>
      </div>

      <section className="a-card" aria-labelledby="h-tv-screens">
        <div className="a-pad">
          <h2 id="h-tv-screens" className="a-card-title">
            Dükkânlardaki TV ekranları
          </h2>
          <p className="a-muted">Ekranlar her açılışta boyutlarını bildirir. "Önizle" o boyutu yukarıda gösterir.</p>
        </div>
        {s.data.screens.length === 0 ? (
          <p className="a-muted a-pad">Henüz bağlı TV ekranı yok.</p>
        ) : (
          <table className="a-table">
            <thead>
              <tr>
                <th scope="col">Dükkân</th>
                <th scope="col">Ekran</th>
                <th scope="col">Boyut</th>
                <th scope="col">Profil</th>
                <th scope="col">Son görülme</th>
                <th scope="col" />
              </tr>
            </thead>
            <tbody>
              {s.data.screens.map((x) => {
                const dims = x.screen?.split('x').map(Number) ?? null;
                return (
                  <tr key={x.id}>
                    <td>{x.shopName}</td>
                    <td>{x.name}</td>
                    <td>{x.screen ? x.screen.replace('x', '×') : '—'}</td>
                    <td>{dims ? pickProfile(profiles, dims[0]).name : '—'}</td>
                    <td>{x.lastSeenAt ? relative(x.lastSeenAt) : 'hiç bağlanmadı'}</td>
                    <td>
                      {dims && (
                        <button type="button" className="a-btn a-btn-secondary a-btn-sm" onClick={() => setSize({ w: dims[0], h: dims[1], label: `${dims[0]}×${dims[1]}` })}>
                          Önizle
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}

function ProfileEditor(p: {
  p: BoardProfile;
  last: boolean;
  from: number;
  on: boolean;
  canRemove: boolean;
  onChange: (patch: Partial<BoardProfile>) => void;
  onRemove: () => void;
}) {
  const x = p.p;
  return (
    <fieldset className={`a-tv-profile${p.on ? ' on' : ''}`}>
      <legend>
        {x.name || 'Adsız'}
        <small>
          {p.last ? `${p.from} px ve üstü` : `${p.from} – ${x.maxWidth ?? ''} px`}
          {p.on ? ' · önizlemede' : ''}
        </small>
      </legend>
      <div className="a-tv-grid">
        <label className="a-field">
          <span>Ad</span>
          <input value={x.name} maxLength={40} onChange={(e) => p.onChange({ name: e.target.value })} />
        </label>
        <label className="a-field">
          <span>En fazla genişlik</span>
          {p.last ? (
            <input value="ve üstü" disabled />
          ) : (
            <input type="number" min={320} max={8000} step={1} value={x.maxWidth ?? ''} onChange={(e) => p.onChange({ maxWidth: e.target.value === '' ? null : Number(e.target.value) })} />
          )}
        </label>
      </div>
      <div className="a-seg-field">
        <span>Koltuklar</span>
        <div className="a-seg" role="group" aria-label={`${x.name}: koltuk yerleşimi`}>
          {(Object.keys(CHAIR_LAYOUT_LABEL) as ChairLayout[]).map((k) => (
            <button key={k} type="button" aria-pressed={x.chairs === k} onClick={() => p.onChange({ chairs: k })}>
              {CHAIR_LAYOUT_LABEL[k]}
            </button>
          ))}
        </div>
      </div>
      <div className="a-tv-grid">
        <label className="a-field">
          <span>Yazı boyutu · %{x.scale}</span>
          <input type="range" min={60} max={160} step={5} value={x.scale} onChange={(e) => p.onChange({ scale: Number(e.target.value) })} />
        </label>
        <label className="a-field">
          <span>Sıradakiler sütunu · %{x.queueWidth}</span>
          <input type="range" min={25} max={60} step={1} value={x.queueWidth} onChange={(e) => p.onChange({ queueWidth: Number(e.target.value) })} />
        </label>
        <label className="a-field">
          <span>Gösterilen sıradaki</span>
          <select value={x.queueRows} onChange={(e) => p.onChange({ queueRows: Number(e.target.value) })}>
            {Array.from({ length: 10 }, (_, i) => i + 3).map((n) => (
              <option key={n} value={n}>
                {n} kişi
              </option>
            ))}
          </select>
        </label>
        <label className="a-check">
          <input type="checkbox" checked={x.showQr} onChange={(e) => p.onChange({ showQr: e.target.checked })} />
          <span>Randevu QR kodu</span>
        </label>
      </div>
      {p.canRemove && (
        <button type="button" className="a-link-btn a-tv-remove" onClick={p.onRemove}>
          Bu profili sil
        </button>
      )}
    </fieldset>
  );
}

/** Gerçek salon ekranı (iframe, örnek verilerle), seçilen boyutta çizilip karta sığacak kadar küçültülür. */
function Preview({ w, h, profiles, chairs, queue }: { w: number; h: number; profiles: BoardProfile[]; chairs: number; queue: number }) {
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [boxW, setBoxW] = useState(640);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBoxW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (e.origin === location.origin && (e.data as { type?: string })?.type === 'tv-preview-ready' && e.source === frame.current?.contentWindow) setReady(true);
    };
    window.addEventListener('message', on);
    return () => window.removeEventListener('message', on);
  }, []);
  const msg = useMemo(() => ({ type: 'tv-preview', profiles, chairs, queue }), [profiles, chairs, queue]);
  useEffect(() => {
    if (ready) frame.current?.contentWindow?.postMessage(msg, location.origin);
  }, [ready, msg]);
  const scale = Math.min(1, boxW / w, 560 / h);
  return (
    <div ref={box} className="a-tv-frame-box" style={{ height: h * scale }}>
      <iframe
        ref={frame}
        title="Salon ekranı önizlemesi"
        src="/ekran?onizleme=1"
        width={w}
        height={h}
        style={{ transform: `scale(${scale})`, width: w, height: h }}
        onLoad={() => frame.current?.contentWindow?.postMessage(msg, location.origin)}
      />
    </div>
  );
}

export type { BoardLayoutData };
