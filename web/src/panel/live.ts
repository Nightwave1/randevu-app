import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../api';
import { readStream } from '../board/api';

/**
 * Dükkândaki her değişiklikte (yeni randevu, iptal, kapatma — başka bir cihazdan da olsa) onChange çağrılır.
 * Panel oturumuyla sıra ekranının akışı (/board/stream) kullanılır. Koparsa artan aralıklarla yeniden bağlanır;
 * 25 saniye hiç veri gelmezse (sunucu 10 saniyede bir ping atar) bağlantı yenilenir.
 */
export function useChangeStream(token: string, onChange: () => void, onUnauthorized: () => void) {
  const cb = useRef({ onChange, onUnauthorized });
  cb.current = { onChange, onUnauthorized };
  useEffect(() => {
    let stopped = false;
    let ctrl: AbortController | null = null;
    let last = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const watchdog = setInterval(() => {
      if (Date.now() - last > 25_000) ctrl?.abort();
    }, 5_000);
    void (async () => {
      let attempt = 0;
      while (!stopped) {
        ctrl = new AbortController();
        last = Date.now();
        try {
          await readStream(
            token,
            (name) => {
              if (name === 'ready') {
                attempt = 0;
                cb.current.onChange(); // kopukken kaçan değişiklikler
              } else if (name === 'change') {
                clearTimeout(timer);
                timer = setTimeout(() => cb.current.onChange(), 200);
              }
            },
            ctrl.signal,
            () => (last = Date.now()),
          );
        } catch (e) {
          if (e instanceof ApiError && e.status === 401) {
            cb.current.onUnauthorized();
            return;
          }
        }
        if (stopped) return;
        await new Promise((r) => setTimeout(r, Math.min(1000 * 2 ** attempt++, 15_000)));
      }
    })();
    return () => {
      stopped = true;
      ctrl?.abort();
      clearInterval(watchdog);
      clearTimeout(timer);
    };
  }, [token]);
}

/** CSS medya sorgusu (dar ekranda tek günlük görünüm için) */
export function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const on = () => setMatches(m.matches);
    on();
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [query]);
  return matches;
}
