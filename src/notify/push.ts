/**
 * Web Push: SMS'e ek, ücretsiz hatırlatma. Müşteri randevu sayfasında "Bildirimleri aç" deyince tarayıcısı
 * bir abonelik (endpoint + p256dh + auth) verir; işçi mesajı bu anahtarlarla şifreleyip (RFC 8291, aes128gcm)
 * tarayıcının push sunucusuna gönderir. Push sunucusu (Google, Mozilla, Apple, Microsoft) içeriği göremez.
 * Sunucumuzun kimliği VAPID anahtar çiftidir (RFC 8292):
 *
 *   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY   npm run vapid ile bir kez üretilir. DEĞİŞTİRİLMEZ: değişirse
 *                                         bütün abonelikler geçersiz olur, müşterilerin yeniden açması gerekir.
 *   VAPID_SUBJECT                         ulaşılabilir adres: mailto:destek@alanadi.com ya da https://alanadi.com
 *   PUSH_ALLOWED_HOSTS                    (yalnızca test) virgülle ek push sunucuları, ör. 127.0.0.1:4555
 *
 * Güvenlik: işçi, müşterinin tarayıcısından gelen adrese istek attığı için adres yalnızca bilinen push
 * sunucularından biri olabilir (aksi hâlde iç ağdaki bir adrese istek attırılabilirdi).
 */
import webpush from 'web-push';

type Env = Record<string, string | undefined>;
type FetchFn = typeof fetch;

/** Tarayıcıların push sunucuları. Alt alan adları da kabul edilir (wns2-par02p.notify.windows.com gibi). */
export const PUSH_HOSTS = ['fcm.googleapis.com', 'android.googleapis.com', 'push.services.mozilla.com', 'push.apple.com', 'notify.windows.com'];

export interface PushConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
  /** Testte sahte push sunucusu: "127.0.0.1:4555" (http'ye yalnızca bunlar için izin verilir) */
  extraHosts: string[];
}

export function pushConfigFromEnv(env: Env): PushConfig | null {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKey) return null;
  return {
    publicKey,
    privateKey,
    subject: env.VAPID_SUBJECT?.trim() || 'mailto:destek@ornek.com',
    extraHosts: (env.PUSH_ALLOWED_HOSTS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
  };
}

// ───────────────────────── abonelik doğrulama ─────────────────────────

const b64url = (s: string) => /^[A-Za-z0-9_-]+={0,2}$/.test(s);
const bytes = (s: string) => Buffer.from(s.replace(/=+$/, ''), 'base64url');

export interface SubscriptionInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** Sorun varsa kodunu döner (API: 400 INVALID_SUBSCRIPTION / PUSH_HOST_NOT_ALLOWED). */
export function subscriptionProblem(s: SubscriptionInput, extraHosts: string[] = []): 'INVALID_SUBSCRIPTION' | 'PUSH_HOST_NOT_ALLOWED' | null {
  let url: URL;
  try {
    url = new URL(s.endpoint);
  } catch {
    return 'INVALID_SUBSCRIPTION';
  }
  if (url.username || url.password || s.endpoint.length > 1024) return 'INVALID_SUBSCRIPTION';
  const host = url.hostname.toLowerCase();
  const known = url.protocol === 'https:' && !url.port && PUSH_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
  const extra = (url.protocol === 'https:' || url.protocol === 'http:') && extraHosts.includes(url.host.toLowerCase());
  if (!known && !extra) return 'PUSH_HOST_NOT_ALLOWED';
  const { p256dh, auth } = s.keys;
  if (!b64url(p256dh) || !b64url(auth)) return 'INVALID_SUBSCRIPTION';
  const pub = bytes(p256dh);
  if (pub.length !== 65 || pub[0] !== 0x04 || bytes(auth).length !== 16) return 'INVALID_SUBSCRIPTION';
  return null;
}

/** "Android · Chrome", "iPhone · Safari": panelde ve sorun ararken; tam tarayıcı imzası saklanmaz. */
export function shortAgent(ua: string | undefined): string | null {
  if (!ua) return null;
  const device = /iPhone|iPad/.test(ua) ? (ua.includes('iPad') ? 'iPad' : 'iPhone') : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Cihaz';
  const browser = /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : 'Tarayıcı';
  return `${device} · ${browser}`;
}

// ───────────────────────── gönderim ─────────────────────────

export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/** Service worker'ın gösterdiği bildirim (web/public/sw.js). */
export interface PushPayload {
  title: string;
  body: string;
  /** Dokununca açılacak sayfa: randevuyu gör / yeni randevu */
  url: string;
  /** Aynı randevunun bildirimleri birbirinin yerine geçer (24 saatlik yerine 1 saatlik görünür) */
  tag: string;
  ts: number;
}

export interface PushOptions {
  /** Push sunucusu cihaz kapalıysa en çok bu kadar saniye saklar; sonra mesaj anlamsızdır */
  ttlSec: number;
  urgency: 'normal' | 'high';
  /** Teslim edilmemiş eski mesajın yerine geçer (ör. randevu başına tek konu) */
  topic: string;
}

export type PushResult =
  | { ok: true; status: number }
  | { ok: false; status: number | null; gone: boolean; permanent: boolean; code: string; message: string };

export interface PushSender {
  readonly name: string;
  send(t: PushTarget, p: PushPayload, o: PushOptions): Promise<PushResult>;
}

const TIMEOUT_MS = 15_000;

export class WebPushSender implements PushSender {
  readonly name = 'web-push';
  private readonly c: PushConfig;
  private readonly fetchFn: FetchFn;

  constructor(c: PushConfig, fetchFn: FetchFn = fetch) {
    this.c = c;
    this.fetchFn = fetchFn;
  }

  async send(t: PushTarget, p: PushPayload, o: PushOptions): Promise<PushResult> {
    // Kayıtlı adres sonradan izin listesinden çıkmış olabilir: istek atılmaz, abonelik silinir.
    if (subscriptionProblem({ endpoint: t.endpoint, keys: { p256dh: t.p256dh, auth: t.auth } }, this.c.extraHosts)) {
      return { ok: false, status: null, gone: true, permanent: true, code: 'ENDPOINT_NOT_ALLOWED', message: 'Push adresi izin verilen sunuculardan değil' };
    }
    let req: ReturnType<typeof webpush.generateRequestDetails>;
    try {
      req = webpush.generateRequestDetails({ endpoint: t.endpoint, keys: { p256dh: t.p256dh, auth: t.auth } }, JSON.stringify(p), {
        vapidDetails: { subject: this.c.subject, publicKey: this.c.publicKey, privateKey: this.c.privateKey },
        TTL: Math.max(0, Math.round(o.ttlSec)),
        urgency: o.urgency,
        topic: o.topic,
        contentEncoding: 'aes128gcm',
      });
    } catch (e) {
      return { ok: false, status: null, gone: false, permanent: true, code: 'ENCRYPT', message: (e as Error).message };
    }
    let res: Response;
    try {
      res = await this.fetchFn(req.endpoint, {
        method: 'POST',
        headers: req.headers as Record<string, string>,
        body: req.body ? new Uint8Array(req.body) : null,
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: 'error',
      });
    } catch (e) {
      return { ok: false, status: null, gone: false, permanent: false, code: 'NETWORK', message: `Push sunucusuna ulaşılamadı: ${(e as Error).message}` };
    }
    const status = res.status;
    const text = (await res.text().catch(() => '')).slice(0, 200);
    if (status >= 200 && status < 300) return { ok: true, status };
    // 404 / 410: abonelik bitti (uygulama silindi, izin kaldırıldı, tarayıcı yeniledi)
    if (status === 404 || status === 410) return { ok: false, status, gone: true, permanent: true, code: 'GONE', message: `Abonelik geçersiz (${status})` };
    if (status === 429 || status >= 500) return { ok: false, status, gone: false, permanent: false, code: status === 429 ? 'RATE_LIMIT' : 'PUSH_SERVER', message: `Push sunucusu ${status}: ${text}` };
    // 400 (bozuk istek), 401/403 (VAPID anahtarı ya da konusu kabul edilmedi), 413 (mesaj büyük)
    return { ok: false, status, gone: false, permanent: true, code: status === 401 || status === 403 ? 'VAPID' : 'REJECTED', message: `Push sunucusu ${status}: ${text}` };
  }
}

export function pushSenderFromEnv(env: Env): PushSender | null {
  const c = pushConfigFromEnv(env);
  return c ? new WebPushSender(c) : null;
}

/** npm run vapid */
export function generateVapidKeys(): { publicKey: string; privateKey: string } {
  return webpush.generateVAPIDKeys();
}
