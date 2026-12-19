import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { PaymentStatus, Status } from './api';
import { PAYMENT_LABEL, STATUS_LABEL, errorText } from './format';

/** Veri yükleme: { data, error, loading, reload }. deps değişince yeniden yükler, eski yanıtı yok sayar. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
  const seq = useRef(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const load = useCallback(fn, deps);
  const reload = useCallback(async () => {
    const n = ++seq.current;
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const data = await load();
      if (n === seq.current) setState({ data, error: null, loading: false });
    } catch (e) {
      if (n === seq.current) setState((s) => ({ ...s, error: errorText(e), loading: false }));
    }
  }, [load]);
  useEffect(() => {
    void reload();
  }, [reload]);
  const set = useCallback((data: T) => setState({ data, error: null, loading: false }), []);
  return { ...state, reload, set };
}

export function StatusBadge({ status, suspended }: { status: Status; suspended?: boolean }) {
  return <span className={`a-badge s-${status.toLowerCase()}`}>{suspended ? 'Askıda' : STATUS_LABEL[status]}</span>;
}

export function PaymentBadge({ status, reason }: { status: PaymentStatus; reason?: string | null }) {
  return (
    <span className={`a-badge p-${status.toLowerCase()}`} title={reason ?? undefined}>
      {PAYMENT_LABEL[status]}
      {status === 'FAILED' && reason ? ` · ${reason.replace(/\s*\(örnek\)$/, '').toLocaleLowerCase('tr-TR')}` : ''}
    </span>
  );
}

export function StatCard({ label, value, note, tone }: { label: string; value: ReactNode; note?: ReactNode; tone?: 'good' | 'info' | 'warn' | 'muted' }) {
  return (
    <div className="a-stat">
      <span className="a-stat-label">{label}</span>
      <span className="a-stat-value">{value}</span>
      {note && <span className={`a-stat-note${tone ? ` t-${tone}` : ''}`}>{note}</span>}
    </div>
  );
}

export function PageHead({ title, children, back }: { title: ReactNode; children?: ReactNode; back?: { label: string; onClick: () => void } }) {
  return (
    <div className="a-pagehead">
      <div className="a-pagehead-title">
        {back && (
          <button type="button" className="a-back" onClick={back.onClick}>
            ← {back.label}
          </button>
        )}
        <h1>{title}</h1>
      </div>
      {children && <div className="a-pagehead-actions">{children}</div>}
    </div>
  );
}

export function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div role="group" aria-label={label} className="a-seg">
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Loading({ error, onRetry }: { error?: string | null; onRetry?: () => void }) {
  if (error) {
    return (
      <div className="a-empty" role="alert">
        <p className="a-error">{error}</p>
        {onRetry && (
          <button type="button" className="a-btn a-btn-secondary" onClick={onRetry}>
            Tekrar dene
          </button>
        )}
      </div>
    );
  }
  return <div className="a-empty">Yükleniyor…</div>;
}

/** Odak içeride kalır, Esc kapatır, açılınca ilk alana odaklanır. */
export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const first = ref.current?.querySelector<HTMLElement>('input, select, textarea, button:not(.a-modal-x)');
    first?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'Tab' && ref.current) {
        const f = [...ref.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input, select, textarea')];
        if (!f.length) return;
        if (e.shiftKey && document.activeElement === f[0]) {
          e.preventDefault();
          f[f.length - 1].focus();
        } else if (!e.shiftKey && document.activeElement === f[f.length - 1]) {
          e.preventDefault();
          f[0].focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      prev?.focus?.();
    };
  }, [onClose]);
  return (
    <div className="a-modal" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`a-modal-box${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId} ref={ref}>
        <div className="a-modal-head">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="a-modal-x" aria-label="Kapat" onClick={onClose}>
            ×
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="a-field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

export function CopyButton({ text, label = 'Kopyala' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="a-btn a-btn-secondary a-btn-sm"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        } catch {
          /* pano izni yok: metin ekranda seçilebilir */
        }
      }}
    >
      {done ? 'Kopyalandı' : label}
    </button>
  );
}

// ───────────────────────── sütun grafiği ─────────────────────────

export interface Bar {
  key: string;
  label: string; // eksende
  title: string; // ipucunda ve tabloda
  value: number;
  note?: string;
}

/**
 * Tek seri sütun grafiği (SVG): ≤24 px sütun, 4 px yuvarlak uç, tek taban çizgisi, soluk yatay ızgara,
 * sütunun üstüne gelince değer ipucu (bant boyunca geniş vuruş alanı), klavyeyle de gezilebilir,
 * altında "Tablo olarak göster". Renk tasarımın yeşili; renk dışında da her değer yazıyla okunur.
 */
export function BarChart({ bars, format, formatAxis, caption, everyNthLabel = 1, height = 220, reference }: {
  bars: Bar[];
  format: (v: number) => string;
  formatAxis?: (v: number) => string;
  caption: string;
  everyNthLabel?: number;
  height?: number;
  /** Sınır çizgisi (ör. aylık kota): kesik, ikincil metin renginde, ucunda adı ve sayısı; tabloda da yazar */
  reference?: { value: number; label: string };
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [hover, setHover] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(280, Math.floor(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const max = Math.max(0, ...bars.map((b) => b.value), reference?.value ?? 0);
  const ticks = niceTicks(max);
  const top = ticks[ticks.length - 1] || 1;
  const axisFmt = formatAxis ?? format;
  const left = 56;
  const right = reference ? Math.ceil(reference.label.length * 6.6) + 12 : 8; // sağda sınır çizgisinin adı (11,5 px yazı)
  const padTop = 12;
  const padBottom = 28;
  const plotW = width - left - right;
  const plotH = height - padTop - padBottom;
  const band = plotW / Math.max(1, bars.length);
  const barW = Math.max(4, Math.min(24, band - 2)); // ≤ 24 px; komşu sütunlar arasında en az 2 px boşluk
  const y = (v: number) => padTop + plotH - (v / top) * plotH;
  const h = hover !== null ? bars[hover] : null;

  return (
    <figure className="a-chart">
      <figcaption className="a-sr">{caption}</figcaption>
      <div className="a-chart-plot" ref={wrap}>
        <svg width={width} height={height} role="img" aria-label={caption}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={left} x2={width - right} y1={y(t)} y2={y(t)} className={t === 0 ? 'a-axis' : 'a-grid'} />
              <text x={left - 8} y={y(t)} dy="0.32em" textAnchor="end" className="a-tick">
                {axisFmt(t)}
              </text>
            </g>
          ))}
          {bars.map((b, i) => {
            const cx = left + band * i + band / 2;
            const x = cx - barW / 2;
            const bh = Math.max(0, y(0) - y(b.value));
            const r = Math.min(4, bh, barW / 2);
            const yt = y(0) - bh;
            const d =
              bh <= 0
                ? ''
                : `M${x},${y(0)} V${yt + r} Q${x},${yt} ${x + r},${yt} H${x + barW - r} Q${x + barW},${yt} ${x + barW},${yt + r} V${y(0)} Z`;
            return (
              <g key={b.key}>
                {d && <path d={d} className={`a-bar${hover === i ? ' on' : ''}`} />}
                {i % everyNthLabel === 0 && (
                  <text x={cx} y={height - 8} textAnchor="middle" className="a-tick">
                    {b.label}
                  </text>
                )}
                <rect
                  x={left + band * i}
                  y={padTop}
                  width={band}
                  height={plotH}
                  className="a-hit"
                  tabIndex={0}
                  aria-label={`${b.title}: ${format(b.value)}${b.note ? `, ${b.note}` : ''}`}
                  onMouseEnter={() => setHover(i)}
                  onMouseLeave={() => setHover(null)}
                  onFocus={() => setHover(i)}
                  onBlur={() => setHover(null)}
                />
              </g>
            );
          })}
          {reference && (
            <g className="a-ref" aria-hidden="true">
              <line x1={left} x2={width - right} y1={y(reference.value)} y2={y(reference.value)} />
              <text x={width - right + 6} y={y(reference.value)} dy="0.32em">
                {reference.label}
              </text>
            </g>
          )}
        </svg>
        {h && hover !== null && (
          <div
            className="a-tip"
            style={{ left: Math.min(width - 150, Math.max(0, left + band * hover + band / 2 - 75)), top: Math.max(0, y(h.value) - 62) }}
            role="status"
          >
            <strong>{format(h.value)}</strong>
            <span>{h.title}</span>
            {h.note && <span className="a-tip-note">{h.note}</span>}
          </div>
        )}
      </div>
      <details className="a-table-toggle">
        <summary>Tablo olarak göster</summary>
        <table className="a-table a-table-compact">
          <tbody>
            {bars.map((b) => (
              <tr key={b.key}>
                <th scope="row">{b.title}</th>
                <td className="num">{format(b.value)}</td>
                <td className="a-muted-cell">{b.note ?? ''}</td>
              </tr>
            ))}
            {reference && (
              <tr>
                <th scope="row">{reference.label}</th>
                <td className="num">{format(reference.value)}</td>
                <td className="a-muted-cell">sınır</td>
              </tr>
            )}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

/** 0'dan başlayan 3–5 yuvarlak aralık çizgisi. */
function niceTicks(max: number): number[] {
  if (max <= 0) return [0, 1];
  const raw = max / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? 10 * pow;
  const out = [];
  for (let v = 0; v <= max + step * 0.001; v += step) out.push(Math.round(v * 100) / 100);
  if (out[out.length - 1] < max) out.push(out[out.length - 1] + step);
  return out;
}
