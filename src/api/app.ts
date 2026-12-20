/**
 * HTTP uygulaması (Fastify). Testler bunu ağ açmadan app.inject() ile çağırır; server.ts dinlemeye başlatır.
 */
import cors from '@fastify/cors';
import Fastify from 'fastify';
import type { Deps } from './context';
import { errorHandler } from './errors';
import { adminRoutes } from './routes/admin';
import { boardRoutes } from './routes/board';
import { panelRoutes } from './routes/panel';
import { publicRoutes } from './routes/public';

export type { Deps } from './context';

/**
 * TRUST_PROXY: API bir ters vekilin (Caddy, nginx) arkasındaysa istemcinin gerçek adresi X-Forwarded-For'dan okunur.
 * Yoksa bütün istekler vekilin adresinden (127.0.0.1) gelmiş görünür ve giriş / kayıt hız sınırları herkesi tek kişi sayar.
 * Değer: boş (kapalı) | loopback (aynı makinedeki vekil, önerilen) | 127.0.0.1,::1 gibi adresler | true (her vekile güven).
 */
export function trustProxyFrom(v: string | undefined): boolean | string {
  const s = v?.trim() ?? '';
  if (!s || s === '0' || s.toLowerCase() === 'false') return false;
  if (s === '1' || s.toLowerCase() === 'true') return true;
  return s;
}

export async function buildApp(d: Deps, opts: { logger?: boolean; corsOrigins?: string[]; trustProxy?: boolean | string } = {}) {
  // forceCloseConnections: kapanırken açık SSE bağlantıları beklenmez
  const f = Fastify({ logger: opts.logger ?? false, bodyLimit: 64 * 1024, forceCloseConnections: true, trustProxy: opts.trustProxy ?? false });
  await f.register(cors, { origin: opts.corsOrigins && opts.corsOrigins.length ? opts.corsOrigins : false });
  f.setErrorHandler(errorHandler);
  // features: kurulum betikleri açık API'nin yeni sürüm olup olmadığını buradan anlar;
  // whatsapp: API .env'deki WhatsApp ayarıyla mı başladı (müşteriye WhatsApp seçeneği gösterilebilir mi)
  f.get('/health', async () => ({
    ok: true,
    features: ['web-push', 'push-only-1h', 'sms-usage', 'sms-list', 'sms-quota', 'whatsapp-choice', 'no-code', 'hours', 'walk-in', 'logo-location', 'overnight', 'tv-layout'],
    whatsapp: Boolean(d.whatsapp),
  }));
  await f.register(publicRoutes(d), { prefix: '/public' });
  await f.register(panelRoutes(d));
  await f.register(boardRoutes(d));
  await f.register(adminRoutes(d));
  return f;
}
