import type { ReactNode } from 'react';
import type { Shop } from './api';
import { mapsLinks } from './maps';

// ───────────────────────── simgeler (24'lük çizgi simgeler) ─────────────────────────

const Svg = ({ children, size = 20 }: { children: ReactNode; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
);

export const ScissorsIcon = ({ size }: { size?: number }) => (
  <Svg size={size}>
    <circle cx="6" cy="6" r="3" />
    <circle cx="6" cy="18" r="3" />
    <path d="M20 4L8.1 15.9M14.5 14.5L20 20M8.1 8.1L12 12" />
  </Svg>
);
export const BackIcon = () => (
  <Svg>
    <path d="M15 18l-6-6 6-6" />
  </Svg>
);
export const ChevronIcon = () => (
  <Svg size={18}>
    <path d="M9 18l6-6-6-6" />
  </Svg>
);
export const PhoneIcon = () => (
  <Svg>
    <path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z" />
  </Svg>
);
export const CheckIcon = ({ size }: { size?: number }) => (
  <Svg size={size}>
    <path d="M20 6L9 17l-5-5" />
  </Svg>
);
export const AlertIcon = () => (
  <Svg size={18}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v6M12 16.5v.5" />
  </Svg>
);
export const CloseIcon = () => (
  <Svg size={18}>
    <path d="M18 6L6 18M6 6l12 12" />
  </Svg>
);
export const CalendarIcon = () => (
  <Svg size={18}>
    <rect x="3" y="4.5" width="18" height="16.5" rx="2.5" />
    <path d="M3 9.5h18M8 2.5v4M16 2.5v4" />
  </Svg>
);
export const ShareIcon = () => (
  <Svg size={16}>
    <path d="M12 3v12M7.5 7.5L12 3l4.5 4.5" />
    <path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" />
  </Svg>
);
export const BellIcon = ({ size = 20 }: { size?: number }) => (
  <Svg size={size}>
    <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
    <path d="M10.3 21a1.9 1.9 0 0 0 3.4 0" />
  </Svg>
);
/** Sohbet balonu: WhatsApp seçeneği (markanın logosu değil, genel bir sohbet simgesi) */
export const ChatIcon = ({ size = 20 }: { size?: number }) => (
  <Svg size={size}>
    <path d="M20.5 11.6a8.4 8.4 0 0 1-12.4 7.4L3.5 20.5l1.5-4.4a8.4 8.4 0 1 1 15.5-4.5z" />
    <path d="M8.5 11.5h.01M12 11.5h.01M15.5 11.5h.01" strokeWidth={2.6} />
  </Svg>
);
/** Kısa mesaj (SMS) */
export const SmsIcon = ({ size = 20 }: { size?: number }) => (
  <Svg size={size}>
    <path d="M20 15.5a2 2 0 0 1-2 2H8l-4.5 3.5V6a2 2 0 0 1 2-2H18a2 2 0 0 1 2 2z" />
    <path d="M8 9h8M8 12.5h5" />
  </Svg>
);
export const PinIcon = () => (
  <Svg size={16}>
    <path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z" />
    <circle cx="12" cy="9.5" r="2.5" />
  </Svg>
);

// ───────────────────────── ortak parçalar ─────────────────────────

export const STEPS = ['Hizmet seç', 'Berber seç', 'Gün ve saat seç', 'Bilgiler ve onay'];

export function ShopHeader({ shop, step, onBack }: { shop: Pick<Shop, 'name' | 'address' | 'phone' | 'logoUrl'> & { location?: Shop['location'] }; step?: number; onBack?: () => void }) {
  const links = mapsLinks(shop.location ?? null, shop.address);
  return (
    <header className="top">
      <div className="top-row">
        {onBack && (
          <button type="button" className="icon-btn" aria-label="Geri" onClick={onBack}>
            <BackIcon />
          </button>
        )}
        <div className={`logo${shop.logoUrl ? ' has-img' : ''}`} aria-hidden="true">
          {shop.logoUrl ? <img src={shop.logoUrl} alt="" /> : <ScissorsIcon size={22} />}
        </div>
        <div className="shop-meta">
          <h1>{shop.name}</h1>
          {shop.address && <span>{shop.address}</span>}
        </div>
        {links && (
          <a className="icon-btn" href={links.directions} target="_blank" rel="noopener noreferrer" aria-label="Yol tarifi al (Google Haritalar)">
            <PinIcon />
          </a>
        )}
        {shop.phone && (
          <a className="icon-btn" href={`tel:${shop.phone}`} aria-label="Dükkânı ara">
            <PhoneIcon />
          </a>
        )}
      </div>
      {step !== undefined && (
        <div className="progress">
          <div className="bars" aria-hidden="true">
            {STEPS.map((_, i) => (
              <span key={i} className={i < step ? 'on' : ''} />
            ))}
          </div>
          <span className="progress-label">
            Adım {step} / {STEPS.length} · {STEPS[step - 1]}
          </span>
        </div>
      )}
    </header>
  );
}

/** Dükkânın yeri: küçük Google haritası, adres, "Yol tarifi al" ve "Haritada aç". Konum da adres de yoksa görünmez. */
export function LocationCard({ shop, map = true }: { shop: Pick<Shop, 'name' | 'address'> & { location: Shop['location'] }; map?: boolean }) {
  const links = mapsLinks(shop.location, shop.address);
  if (!links) return null;
  return (
    <section className="loc-card" aria-label="Dükkânın konumu">
      {map && links.embed && (
        <div className="loc-map">
          <iframe src={links.embed} title={`${shop.name} haritada`} loading="lazy" referrerPolicy="no-referrer-when-downgrade" />
        </div>
      )}
      <div className="loc-body">
        {shop.address && (
          <p className="loc-address">
            <PinIcon />
            <span>{shop.address}</span>
          </p>
        )}
        <div className="loc-actions">
          <a className="btn btn-small" href={links.directions} target="_blank" rel="noopener noreferrer">
            Yol tarifi al
          </a>
          <a className="btn btn-small btn-secondary" href={links.open} target="_blank" rel="noopener noreferrer">
            Haritada aç
          </a>
        </div>
      </div>
    </section>
  );
}

export function Notice({ tone = 'warn', children, onClose }: { tone?: 'warn' | 'error' | 'info'; children: ReactNode; onClose?: () => void }) {
  return (
    <div role={tone === 'info' ? 'status' : 'alert'} className={`notice notice-${tone}`}>
      <AlertIcon />
      <span>{children}</span>
      {onClose && (
        <button type="button" className="notice-close" aria-label="Uyarıyı kapat" onClick={onClose}>
          <CloseIcon />
        </button>
      )}
    </div>
  );
}

export function Loading({ label = 'Yükleniyor…' }: { label?: string }) {
  return (
    <div className="loading" role="status">
      <span className="spinner" aria-hidden="true" />
      {label}
    </div>
  );
}

export function Page({ children }: { children: ReactNode }) {
  return <div className="page">{children}</div>;
}
