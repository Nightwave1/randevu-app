/**
 * API sunucusunu başlatır.  npm run dev   (dosya değişince yeniden başlar)
 *                           npm start
 */
import 'dotenv/config';
import { createClients } from '../db';
import { buildApp, trustProxyFrom } from './app';
import { Tokens } from './auth';
import { smsSenderFromEnv, whatsappCodeSenderFromEnv } from '../notify/providers';
import { pushConfigFromEnv } from '../notify/push';
import { RealtimeHub } from '../realtime';

const secret = process.env.JWT_SECRET;
if (!secret) throw new Error('JWT_SECRET tanımlı değil (.env dosyasına bakın)');

const { app, system } = createClients();
// Anlık güncellemeler: tek bir LISTEN bağlantısı (uygulama kullanıcısıyla; tablo erişimi gerekmez)
const realtime = new RealtimeHub(process.env.APP_DATABASE_URL!, (msg) => console.warn(`[anlık] ${msg}`));
await realtime.start();
const server = await buildApp(
  // Doğrulama kodu, bildirimlerle aynı SMS sağlayıcısından gider (geliştirmede pencereye yazılır)
  // Müşteri "WhatsApp" seçerse kod WhatsApp'tan gider (WHATSAPP_PROVIDER=console | cloud)
  {
    app,
    system,
    tokens: new Tokens(secret),
    sms: smsSenderFromEnv(process.env),
    whatsapp: whatsappCodeSenderFromEnv(process.env),
    realtime,
    push: pushConfigFromEnv(process.env),
  },
  {
    logger: true,
    corsOrigins: process.env.WEB_ORIGIN?.split(',').map((s) => s.trim()).filter(Boolean),
    trustProxy: trustProxyFrom(process.env.TRUST_PROXY),
  },
);

const port = Number(process.env.PORT ?? 3000);
// 'localhost' hem 127.0.0.1'i hem ::1'i dinler; Windows'ta tarayıcı ve PowerShell ikisinden birini seçebilir.
await server.listen({ port, host: 'localhost' });

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    await server.close();
    await realtime.stop();
    await Promise.all([app.$disconnect(), system.$disconnect()]);
    process.exit(0);
  });
}
