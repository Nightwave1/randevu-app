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

export async function buildApp(d: Deps, opts: { logger?: boolean; corsOrigins?: string[] } = {}) {
  // forceCloseConnections: kapanırken açık SSE bağlantıları beklenmez
  const f = Fastify({ logger: opts.logger ?? false, bodyLimit: 64 * 1024, forceCloseConnections: true });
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
