import type { ReactNode } from 'react';
import { dayLong, localDateOf, timeOf } from '../format';
import { ScissorsIcon } from '../ui';
import type { BoardShop } from './api';
import type { Connection } from './live';

export function BoardHeader({ shop, subtitle, now, conn, children }: { shop: BoardShop; subtitle: string; now: number; conn: Connection; children?: ReactNode }) {
  const iso = new Date(now).toISOString();
  return (
    <header className="b-head">
      <div className="b-brand">
        <div className={`b-logo${shop.logoUrl ? ' has-img' : ''}`} aria-hidden="true">
          {shop.logoUrl ? <img src={shop.logoUrl} alt="" /> : <ScissorsIcon size={22} />}
        </div>
        <div className="b-brand-text">
          <h1>{shop.name}</h1>
          <span>{subtitle}</span>
        </div>
      </div>
      <div className="b-head-right">
        <span className="b-date">{dayLong(localDateOf(iso, shop.timezone))}</span>
        <span className="b-clock" aria-label="Saat">
          {timeOf(iso, shop.timezone)}
        </span>
        <ConnPill conn={conn} />
        {children}
      </div>
    </header>
  );
}

export function ConnPill({ conn }: { conn: Connection }) {
  const label = conn === 'live' ? 'Bağlı' : conn === 'connecting' ? 'Bağlanıyor' : 'Bağlantı yok';
  return (
    <span className={`b-conn b-conn-${conn}`} role="status" aria-live="polite">
      <span className="b-dot" aria-hidden="true" />
      {label}
    </span>
  );
}

/** "14:05" — dükkân saatiyle */
export const hm = (iso: string, tz: string) => timeOf(iso, tz);

/** "0532 111 22 33" */
export function phoneText(e164?: string | null) {
  if (!e164) return '';
  const d = e164.replace(/^\+90/, '');
  return /^\d{10}$/.test(d) ? `0${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6, 8)} ${d.slice(8)}` : e164;
}

/** İşlemdeki randevunun ilerleme yüzdesi (en az %4 ki çubuk görünsün) */
export function progressOf(startedAt: string | null, startsAt: string, durationMin: number, now: number) {
  const start = Date.parse(startedAt ?? startsAt);
  return Math.max(4, Math.min(100, Math.round(((now - start) / (durationMin * 60_000)) * 100)));
}
