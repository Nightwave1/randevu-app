import { useEffect, useState } from 'react';

// Kütüphanesiz küçük yönlendirici. Adresler:
//   /                 karşılama
//   /:slug            dükkânın randevu sayfası (oleumsrandevu.app/berber-mehmet)
//   /q/:kod           QR kodu: kısa koddan dükkânın güncel adresine geçer (slug değişse de QR bozulmaz)
//   /r/:token         SMS'teki bağlantı: randevuyu gör, iptal et
//   /ekran            dükkânın canlı sıra ekranı (tezgâh tableti ya da salon TV'si)
//   /panel            berber paneli (takvim ve tatil ayarları)
//   /admin            Süper Admin paneli (ekran ve dükkân ?s=…&d=… ile)

export type Route =
  | { name: 'home' }
  | { name: 'shop'; slug: string }
  | { name: 'qr'; code: string }
  | { name: 'manage'; token: string }
  | { name: 'board' }
  | { name: 'panel' }
  | { name: 'admin' }
  | { name: 'notFound' };

// Dükkân adresi (slug) olarak kullanılamayacak adlar
const RESERVED = new Set(['public', 'icons', 'sw.js', 'q', 'r', 'api', 'panel', 'admin', 'ekran', 'board', 'auth']);

export function parseRoute(pathname: string): Route {
  const parts = pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if (parts.length === 0) return { name: 'home' };
  if (parts.length === 2 && parts[0] === 'q') return { name: 'qr', code: parts[1] };
  if (parts.length === 2 && parts[0] === 'r') return { name: 'manage', token: parts[1] };
  if (parts.length === 1 && parts[0].toLowerCase() === 'ekran') return { name: 'board' };
  if (parts.length === 1 && parts[0].toLowerCase() === 'panel') return { name: 'panel' };
  if (parts.length === 1 && parts[0].toLowerCase() === 'admin') return { name: 'admin' };
  if (parts.length === 1 && !RESERVED.has(parts[0].toLowerCase())) return { name: 'shop', slug: parts[0].toLowerCase() };
  return { name: 'notFound' };
}

const EVENT = 'randevu:navigate';

export function navigate(path: string, opts: { replace?: boolean } = {}) {
  if (opts.replace) history.replaceState(null, '', path);
  else history.pushState(null, '', path);
  window.dispatchEvent(new Event(EVENT));
  window.scrollTo(0, 0);
}

export function usePathname(): string {
  const [path, setPath] = useState(() => location.pathname);
  useEffect(() => {
    const on = () => setPath(location.pathname);
    window.addEventListener('popstate', on);
    window.addEventListener(EVENT, on);
    return () => {
      window.removeEventListener('popstate', on);
      window.removeEventListener(EVENT, on);
    };
  }, []);
  return path;
}

/** <a> yerine: sayfa yenilenmeden geçiş. */
export function linkProps(path: string) {
  return {
    href: path,
    onClick: (e: { preventDefault: () => void; metaKey: boolean; ctrlKey: boolean }) => {
      if (e.metaKey || e.ctrlKey) return;
      e.preventDefault();
      navigate(path);
    },
  };
}
