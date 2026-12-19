/**
 * Bildirim işçisini başlatır:  npm run worker
 * API'den ayrı bir süreçtir; birden fazla çalıştırılabilir (aynı işi iki işçi almaz).
 */
import 'dotenv/config';
import { createClients } from '../db';
import { RealtimeHub } from '../realtime';
import { providersFromEnv } from './providers';
import { pushSenderFromEnv } from './push';
import { NotificationWorker } from './worker';

const log = (s: string) => console.log(`${new Date().toLocaleTimeString('tr-TR')} ${s}`);
const providers = providersFromEnv(process.env, (s) => console.log(s));
const { app, system } = createClients();
const publicUrl = process.env.PUBLIC_URL ?? 'http://localhost:5173';
const push = pushSenderFromEnv(process.env);
const worker = new NotificationWorker({ db: system, providers, push, publicUrl, log });

// Yeni randevu ya da iptal olunca 5 saniyelik turu beklemeden çalış (onay mesajı hemen gitsin)
const hub = new RealtimeHub(process.env.APP_DATABASE_URL!, (m) => log(`[anlık] ${m}`));
let pokeTimer: ReturnType<typeof setTimeout> | undefined;
try {
  await hub.start();
  hub.subscribeAll(() => {
    clearTimeout(pokeTimer);
    pokeTimer = setTimeout(() => worker.poke(), 300);
  });
} catch (e) {
  log(`[anlık] dinlenemiyor (${(e as Error).message}); yalnızca 5 saniyelik turlarla çalışılacak`);
}

const names = [...Object.values(providers).map((p) => `${p!.channel}: ${p!.name}`), push ? 'bildirim (Web Push): açık' : 'bildirim (Web Push): kapalı, .env\'de VAPID anahtarı yok (npm run vapid)'].join(', ');
log(`Bildirim işçisi çalışıyor · kanallar: ${names} · bağlantılar: ${publicUrl}`);

let stopping = false;
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    if (stopping) return;
    stopping = true;
    log('Durduruluyor: süren gönderimler bitiyor…');
    await worker.stop();
    await hub.stop();
    await Promise.all([app.$disconnect(), system.$disconnect()]);
    process.exit(0);
  });
}

await worker.start();
