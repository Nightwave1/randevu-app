// Bildirim (Web Push): tarayıcı tarafı. İzin isteği yalnızca müşteri "Bildirimleri aç"a dokununca açılır.
// iPhone'da bildirim yalnızca ana ekrana eklenmiş uygulamada çalışır (iOS 16.4 ve sonrası).
import { pushOff, pushOn, pushStatus } from './api';
import { isIos, isStandalone } from './install';

export type PushSupport = 'ok' | 'ios-install' | 'unsupported';

export function pushSupport(): PushSupport {
  // Bildirim yalnızca güvenli sayfada çalışır: https ya da localhost (http://192.168… ile açılan sayfada olmaz)
  if (!window.isSecureContext) return 'unsupported';
  const api = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  if (isIos()) {
    const m = /OS (\d+)_(\d+)/.exec(navigator.userAgent);
    if (m && (Number(m[1]) < 16 || (Number(m[1]) === 16 && Number(m[2]) < 4))) return 'unsupported';
    if (!isStandalone()) return 'ios-install';
  }
  return api ? 'ok' : 'unsupported';
}

export const permission = (): NotificationPermission => ('Notification' in window ? Notification.permission : 'denied');

function keyBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64url.length % 4)) % 4));
  const out = new Uint8Array(new ArrayBuffer(s.length));
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a) return true; // bilinmiyorsa dokunma
  const x = new Uint8Array(a);
  return x.length === b.length && x.every((v, i) => v === b[i]);
}

async function registration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration();
  if (!existing) await navigator.serviceWorker.register('/sw.js');
  return navigator.serviceWorker.ready;
}

/** Bu tarayıcının mevcut aboneliği (izin verilmişse). */
export async function currentSubscription(): Promise<PushSubscription | null> {
  if (pushSupport() !== 'ok' || permission() !== 'granted') return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}

/** Bu cihaz bu müşteri için açık mı? */
export async function isEnabled(manageToken: string): Promise<boolean> {
  const sub = await currentSubscription();
  if (!sub) return false;
  return (await pushStatus(manageToken, sub.endpoint)).enabled;
}

export class PermissionError extends Error {
  readonly state: NotificationPermission;
  constructor(state: NotificationPermission) {
    super('PERMISSION');
    this.state = state;
  }
}

/** Dokunuşla çağrılır: önce izin (tarayıcı penceresi), sonra abonelik, sonra sunucuya kayıt. */
export async function enable(manageToken: string, publicKey: string): Promise<number> {
  // İzin isteği dokunuşun hemen ardından olmalı (Safari başka türlü pencere açmaz)
  const state = await Notification.requestPermission();
  if (state !== 'granted') throw new PermissionError(state);
  const reg = await registration();
  const key = keyBytes(publicKey);
  let sub = await reg.pushManager.getSubscription();
  // Sunucunun anahtarı değiştiyse eski abonelik işe yaramaz
  if (sub && !sameKey(sub.options.applicationServerKey, key)) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  const json = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
  return (await pushOn(manageToken, { endpoint: json.endpoint, keys: json.keys })).reminders;
}

/** Yalnızca bu müşteri için kapatır; tarayıcının aboneliği başka dükkânlarda kullanılıyor olabilir. */
export async function disable(manageToken: string): Promise<void> {
  const sub = await currentSubscription();
  if (sub) await pushOff(manageToken, sub.endpoint);
}
