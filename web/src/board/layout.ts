// Salon ekranı (TV) görünüm profilleri: Süper Admin çözünürlüğe göre ayarlar (sunucu: src/board-layout.ts).
// TV, tarayıcının bildirdiği genişliğe (CSS piksel) uyan ilk profili kullanır; son profil "ve üstü".

export type ChairLayout = 'list' | 'grid2' | 'grid3';

export interface BoardProfile {
  id: string;
  name: string;
  maxWidth: number | null;
  chairs: ChairLayout;
  scale: number;
  queueWidth: number;
  queueRows: number;
  showQr: boolean;
}

export const CHAIR_LAYOUT_LABEL: Record<ChairLayout, string> = { list: 'Alt alta', grid2: '2 sütun', grid3: '3 sütun' };

/** Sunucuya ulaşılamazsa (ya da eski sunucu) varsayılan: koltuklar alt alta */
export const DEFAULT_PROFILES: BoardProfile[] = [
  { id: 'kucuk', name: 'Küçük ekran', maxWidth: 1280, chairs: 'list', scale: 100, queueWidth: 40, queueRows: 5, showQr: true },
  { id: 'hd', name: 'HD', maxWidth: 1600, chairs: 'list', scale: 100, queueWidth: 42, queueRows: 6, showQr: true },
  { id: 'full-hd', name: 'Full HD', maxWidth: 2200, chairs: 'list', scale: 100, queueWidth: 42, queueRows: 8, showQr: true },
  { id: '4k', name: '2K / 4K', maxWidth: null, chairs: 'list', scale: 100, queueWidth: 42, queueRows: 10, showQr: true },
];

export function pickProfile(profiles: BoardProfile[] | undefined, width: number): BoardProfile {
  const list = profiles && profiles.length ? profiles : DEFAULT_PROFILES;
  return list.find((p) => p.maxWidth !== null && width <= p.maxWidth) ?? list[list.length - 1];
}

/** Ekranın tarayıcıya bildirdiği boyut: "1920x1080" */
export const screenSize = () => `${Math.round(window.innerWidth)}x${Math.round(window.innerHeight)}`;
