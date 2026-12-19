import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../api';
import { getBoard, readStream } from './api';
import type { BoardData } from './api';

export type Connection = 'connecting' | 'live' | 'offline';

// Akış açıkken liste her değişiklikte (olay gelince) yenilenir; ayrıca 30 saniyede bir tahmini saatler
// için. Akış koparsa 10 saniyede bir yoklanır ve artan aralıklarla yeniden bağlanılır. Sunucu 10 saniyede
// bir "ping" gönderir: 25 saniye hiç veri gelmezse bağlantı ölü sayılıp yenilenir (uyuyan Wi-Fi, arada
// bağlantıyı açık tutan bir vekil vb.). Liste çekilemezse de akış hemen yenilenir.
const POLL_LIVE_MS = 30_000;
const POLL_OFFLINE_MS = 10_000;
const STALE_STREAM_MS = 25_000;
const DEBOUNCE_MS = 200;

export function useLiveBoard(token: string, onUnauthorized: () => void) {
  const [data, setData] = useState<BoardData | null>(null);
  const [conn, setConn] = useState<Connection>('connecting');
  const [error, setError] = useState<string | null>(null);
  /** sunucu saati − cihaz saati: TV'nin saati yanlış olsa da süreler doğru akar */
  const offset = useRef(0);
  const unauthorized = useRef(onUnauthorized);
  unauthorized.current = onUnauthorized;

  const streamCtrl = useRef<AbortController | null>(null);
  const inFlight = useRef<Promise<void> | null>(null);
  const again = useRef(false);
  const refresh = useCallback(async (): Promise<void> => {
    if (inFlight.current) {
      again.current = true; // sürerken yeni olay geldiyse bitince bir kez daha çek
      return inFlight.current;
    }
    const p = (async () => {
      try {
        const b = await getBoard(token);
        offset.current = Date.parse(b.now) - Date.now();
        setData(b);
        setError(null);
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) unauthorized.current();
        else {
          setError(e instanceof ApiError && e.code === 'NETWORK' ? 'Sunucuya ulaşılamıyor' : 'Liste alınamadı');
          streamCtrl.current?.abort(); // liste gelmiyorsa akış da büyük olasılıkla ölü
        }
      }
    })();
    inFlight.current = p;
    await p;
    inFlight.current = null;
    if (again.current) {
      again.current = false;
      await refresh();
    }
  }, [token]);

  useEffect(() => {
    void refresh(); // akış açılmasa da ilk liste hemen gelsin
  }, [refresh]);

  // Anlık akış
  useEffect(() => {
    let stopped = false;
    let ctrl: AbortController | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastData = Date.now();
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void refresh(), DEBOUNCE_MS);
    };
    const watchdog = setInterval(() => {
      if (Date.now() - lastData > STALE_STREAM_MS) ctrl?.abort();
    }, 5_000);

    void (async () => {
      let attempt = 0;
      while (!stopped) {
        ctrl = new AbortController();
        streamCtrl.current = ctrl;
        lastData = Date.now();
        try {
          await readStream(
            token,
            (name) => {
              if (name === 'ready') {
                attempt = 0;
                setConn('live');
                void refresh(); // kopukken kaçan değişiklikler
              } else if (name === 'change') schedule();
            },
            ctrl.signal,
            () => (lastData = Date.now()),
          );
        } catch (e) {
          if (e instanceof ApiError && e.status === 401) {
            unauthorized.current();
            return;
          }
        }
        if (stopped) return;
        setConn('offline');
        await new Promise((r) => setTimeout(r, Math.min(1000 * 2 ** attempt++, 15_000)));
      }
    })();

    return () => {
      stopped = true;
      ctrl?.abort();
      clearTimeout(timer);
      clearInterval(watchdog);
    };
  }, [token, refresh]);

  // Yedek yoklama + sekmeye / ekrana dönüldüğünde hemen yenile
  useEffect(() => {
    const id = setInterval(() => void refresh(), conn === 'live' ? POLL_LIVE_MS : POLL_OFFLINE_MS);
    const onVisible = () => document.visibilityState === 'visible' && void refresh();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [conn, refresh]);

  return { data, conn, error, refresh, serverNow: () => Date.now() + offset.current };
}

/** Her saniye (ya da verilen aralıkta) yeniden çizim için. */
export function useTick(ms = 1000) {
  const [, set] = useState(0);
  useEffect(() => {
    const id = setInterval(() => set((n) => n + 1), ms);
    return () => clearInterval(id);
  }, [ms]);
}

/** Ekran kararmasın (tablet ve TV). Destekleyen tarayıcılarda; sekme gizlenip geri gelince yeniden istenir. */
export function useWakeLock() {
  useEffect(() => {
    type Sentinel = { release: () => Promise<void> };
    const nav = navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<Sentinel> } };
    if (!nav.wakeLock) return;
    let lock: Sentinel | null = null;
    const take = () => {
      if (document.visibilityState !== 'visible') return;
      nav.wakeLock!.request('screen').then((l) => (lock = l)).catch(() => undefined);
    };
    take();
    document.addEventListener('visibilitychange', take);
    return () => {
      document.removeEventListener('visibilitychange', take);
      void lock?.release().catch(() => undefined);
    };
  }, []);
}

export function toggleFullscreen() {
  if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  else void document.documentElement.requestFullscreen?.().catch(() => undefined);
}
