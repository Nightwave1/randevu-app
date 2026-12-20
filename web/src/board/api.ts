// Sıra ekranı API istemcisi. Cihaz belirteci bu tarayıcıda saklanır (dükkânın tableti / TV'si).
import { ApiError } from '../api';
import { screenSize } from './layout';
import type { BoardProfile } from './layout';

export type Scope = 'BOARD_COUNTER' | 'BOARD_TV';
export type Status = 'BOOKED' | 'CHECKED_IN' | 'IN_PROGRESS' | 'COMPLETED' | 'NO_SHOW' | 'CANCELED';
export type Action = 'CHECK_IN' | 'START' | 'COMPLETE' | 'NO_SHOW';

export interface Row {
  id: string;
  staffId: string;
  status: Status;
  startsAt: string;
  durationMin: number;
  startedAt: string | null;
  serviceName: string;
  customerName: string;
  // yalnızca tezgâh tabletinde:
  serviceId?: string;
  phone?: string | null; // kapıdan gelen telefonsuz eklenebilir
  note?: string | null;
  source?: 'ONLINE' | 'WALK_IN' | 'MANUAL';
  revision?: number;
  statusChangedAt?: string | null;
  actions?: { primary: Action | null; secondary: Action[] };
}

export interface ChairRow extends Row {
  estimatedEnd: string;
  overrunMin: number;
}

export interface QueueRow extends Row {
  estimatedStart: string;
  delayMin: number;
}

export interface BoardShop {
  name: string;
  slug: string;
  shortCode: string;
  timezone: string;
  logoUrl: string | null;
}

export interface BoardData {
  now: string;
  date: string;
  scope: Scope;
  shop: BoardShop;
  staff: { id: string; name: string; color: string | null }[];
  inChair: ChairRow[];
  queue: QueueRow[];
  done: Row[];
  doneCount: number;
  /** Yalnızca tezgâhta: kapıdan gelen müşteri için hizmetler; staffIds null = bütün çalışanlar verir */
  services?: BoardService[];
  /** Yalnızca salon ekranında: Süper Admin'in çözünürlüğe göre görünüm profilleri */
  layout?: BoardProfile[];
}

export interface BoardService {
  id: string;
  name: string;
  durationMin: number;
  priceMinor: number;
  staffIds: string[] | null;
}

export interface DeviceInfo {
  id: string;
  name: string;
  scope: Scope;
  lastSeenAt: string | null;
  createdAt: string;
  current: boolean;
  /** Ekranın bildirdiği boyut, "1920x1080" */
  screen?: string | null;
}

// ───────────────────────── cihaz belirteci ─────────────────────────

const KEY = 'randevu:ekran';

export function savedDevice(): { token: string; scope: Scope } | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as { token: string; scope: Scope }) : null;
  } catch {
    return null;
  }
}

export function saveDevice(v: { token: string; scope: Scope } | null) {
  try {
    if (v) localStorage.setItem(KEY, JSON.stringify(v));
    else localStorage.removeItem(KEY);
  } catch {
    /* depolama kapalıysa bu oturumluk kalır */
  }
}

// ───────────────────────── istekler ─────────────────────────

async function call<T>(method: string, path: string, token: string | null, body?: unknown, extra: Record<string, string> = {}): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json', ...extra };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store' });
  } catch {
    throw new ApiError(0, 'NETWORK', null);
  }
  const text = await res.text();
  const data = text ? (JSON.parse(text) as unknown) : null;
  if (!res.ok) {
    const code = data && typeof data === 'object' && 'error' in data ? String((data as { error: unknown }).error) : `HTTP_${res.status}`;
    throw new ApiError(res.status, code, data);
  }
  return data as T;
}

export const setupWithOwner = (p: { email: string; password: string; scope: Scope; name: string }) =>
  call<{ token: string; device: { id: string; name: string; scope: Scope } }>('POST', '/board/setup', null, p);

export const startPairing = () => call<{ code: string; token: string; expiresAt: string }>('POST', '/board/pairing', null, {});
export const pairingStatus = (token: string) => call<{ status: 'PENDING' | 'PAIRED'; expiresAt?: string }>('GET', '/board/pairing', token);
export const claimPairing = (token: string, code: string, name: string) =>
  call<{ device: { id: string; name: string } }>('POST', '/board/pairing/claim', token, { code, name });

export const getMe = (token: string) =>
  call<{ device: { id: string; name: string; scope: Scope } | null; scope: Scope; shop: BoardShop }>('GET', '/board/me', token);
export const unpairSelf = (token: string) => call<null>('DELETE', '/board/me', token);
export const listDevices = (token: string) => call<{ devices: DeviceInfo[] }>('GET', '/board/devices', token);
export const revokeDevice = (token: string, id: string) => call<null>('POST', `/board/devices/${id}/revoke`, token);

// Ekran boyutu da gider: Süper Admin hangi TV'nin hangi görünüm profiline düştüğünü görür
export const getBoard = (token: string) => call<BoardData>('GET', '/board', token, undefined, { 'x-screen': screenSize() });
export const changeStatus = (token: string, id: string, p: { action: Action; revision: number; completeCurrent?: boolean }) =>
  call<{ status: Status; revision: number }>('PATCH', `/board/appointments/${id}/status`, token, p);
export const undoStatus = (token: string, id: string, revision: number) =>
  call<{ status: Status; revision: number }>('POST', `/board/appointments/${id}/undo`, token, { revision });
/** Kapıdan gelen müşteri: hemen koltuğa (now) ya da o koltuğun sırasına (queue) */
export const addWalkIn = (token: string, p: { name: string; phone: string; serviceId: string; staffId: string; start: 'now' | 'queue' }) =>
  call<{ id: string; status: Status; startsAt: string; staffName: string; customerName: string }>('POST', '/board/walk-ins', token, p);
/** Gelmiş müşteriyi boş koltuğa al ve işlemi başlat */
export const moveToChair = (token: string, id: string, p: { staffId: string; revision: number }) =>
  call<{ status: Status; revision: number; staffName: string }>('POST', `/board/appointments/${id}/move`, token, p);
export const addChair = (token: string, name: string) => call<{ id: string; name: string; color: string }>('POST', '/board/chairs', token, { name });

/**
 * Anlık güncelleme akışı (Server-Sent Events). EventSource başlık gönderemediği için fetch ile okunur;
 * böylece cihaz belirteci adres çubuğuna ya da sunucu kayıtlarına düşmez.
 * Akış bitince ya da koparsa döner; 401 gelirse ApiError fırlatır.
 */
export async function readStream(token: string, onEvent: (name: string) => void, signal: AbortSignal, onData: () => void): Promise<void> {
  const res = await fetch('/board/stream', { headers: { authorization: `Bearer ${token}`, accept: 'text/event-stream' }, signal, cache: 'no-store' });
  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => '');
    let code = `HTTP_${res.status}`;
    try {
      code = (JSON.parse(text) as { error?: string }).error ?? code;
    } catch {
      /* gövde yok */
    }
    throw new ApiError(res.status, code, null);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    onData();
    buf += decoder.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const name = /^event: (.+)$/m.exec(block)?.[1];
      if (name) onEvent(name);
    }
  }
}

export const STATUS_LABEL: Record<Status, string> = {
  BOOKED: 'Bekleniyor',
  CHECKED_IN: 'Geldi / Bekliyor',
  IN_PROGRESS: 'İşlemde',
  COMPLETED: 'Tamamlandı',
  NO_SHOW: 'Gelmedi',
  CANCELED: 'İptal',
};

export const ACTION_LABEL: Record<Action, string> = {
  CHECK_IN: 'Geldi',
  START: 'İşleme Al',
  COMPLETE: 'Tamamla',
  NO_SHOW: 'Gelmedi',
};

export const ACTION_DONE: Record<Action, string> = {
  CHECK_IN: 'geldi olarak işaretlendi',
  START: 'işleme alındı',
  COMPLETE: 'tamamlandı',
  NO_SHOW: 'gelmedi olarak işaretlendi',
};
