import { useEffect, useMemo, useState } from 'react';
import type { BoardData } from './api';
import { DEFAULT_PROFILES } from './layout';
import type { BoardProfile } from './layout';
import { useTick } from './live';
import { TvView } from './Tv';

/**
 * Süper Admin → Sıra ekranı sayfasındaki önizleme (/ekran?onizleme=1, iframe içinde). Örnek verilerle gerçek salon
 * ekranını çizer; görünüm profilleri ve koltuk / sıra sayısı üst pencereden (aynı adres) mesajla gelir. Sunucuya
 * istek atmaz, gerçek müşteri bilgisi göstermez.
 */
export function TvPreview() {
  useTick(1000);
  const [cfg, setCfg] = useState<{ profiles: BoardProfile[]; chairs: number; queue: number }>({ profiles: DEFAULT_PROFILES, chairs: 3, queue: 5 });
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (e.origin !== location.origin) return;
      const m = e.data as { type?: string; profiles?: BoardProfile[]; chairs?: number; queue?: number };
      if (m?.type !== 'tv-preview') return;
      setCfg((c) => ({ profiles: m.profiles ?? c.profiles, chairs: m.chairs ?? c.chairs, queue: m.queue ?? c.queue }));
    };
    window.addEventListener('message', on);
    window.parent?.postMessage({ type: 'tv-preview-ready' }, location.origin);
    return () => window.removeEventListener('message', on);
  }, []);

  const now = Date.now();
  const data = useMemo(() => demo(cfg.chairs, cfg.queue, Math.floor(now / 60_000) * 60_000), [cfg.chairs, cfg.queue, Math.floor(now / 60_000)]); // eslint-disable-line react-hooks/exhaustive-deps
  return <TvView data={data} now={now} conn="live" profiles={cfg.profiles} preview />;
}

const STAFF = ['Mehmet', 'Emre', 'Şahin', 'Ahmet', 'Yusuf', 'Burak', 'Can', 'Murat'];
const PEOPLE = ['Muhammed N.', 'Hamza R.', 'Kerem A.', 'Onur K.', 'Serkan Y.', 'Tolga E.', 'Umut P.', 'Volkan K.', 'Deniz A.', 'Emir Ş.', 'Furkan Ç.', 'Gökhan A.', 'İlker K.', 'Mert D.'];
const SERVICES = [
  ['Saç kesimi', 30],
  ['Saç ve sakal', 45],
  ['Sakal', 20],
  ['Saç boyama', 60],
] as const;

function demo(chairs: number, queueCount: number, now: number): BoardData {
  const iso = (ms: number) => new Date(ms).toISOString();
  const staff = STAFF.slice(0, Math.max(1, Math.min(8, chairs))).map((name, i) => ({ id: `s${i}`, name, color: null }));
  const row = (i: number, staffId: string, startMin: number, status: 'IN_PROGRESS' | 'CHECKED_IN' | 'BOOKED') => {
    const [serviceName, durationMin] = SERVICES[i % SERVICES.length];
    const startsAt = iso(now + startMin * 60_000);
    return { id: `a${i}`, staffId, status, startsAt, durationMin, startedAt: status === 'IN_PROGRESS' ? startsAt : null, serviceName, customerName: PEOPLE[i % PEOPLE.length] };
  };
  // Son koltuk boş (boş koltuk nasıl görünüyor), diğerlerinde işlem sürüyor
  const inChair = staff.slice(0, Math.max(1, staff.length - 1)).map((s, i) => {
    const r = row(i, s.id, -8 - i * 6, 'IN_PROGRESS');
    return { ...r, estimatedEnd: iso(Date.parse(r.startsAt) + r.durationMin * 60_000), overrunMin: 0 };
  });
  const queue = Array.from({ length: queueCount }, (_, k) => {
    const r = row(inChair.length + k, staff[k % staff.length].id, 10 + k * 15, k === 0 ? 'CHECKED_IN' : 'BOOKED');
    return { ...r, estimatedStart: r.startsAt, delayMin: 0 };
  });
  return {
    now: iso(now),
    date: iso(now).slice(0, 10),
    scope: 'BOARD_TV',
    shop: { name: 'Berber Mehmet', slug: 'berber-mehmet', shortCode: 'ORNEK', timezone: 'Europe/Istanbul', logoUrl: null },
    staff,
    inChair,
    queue,
    done: [],
    doneCount: 0,
  };
}
