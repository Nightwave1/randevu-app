/**
 * İki veritabanı istemcisi:
 *
 *  app    → APP_DATABASE_URL (berber_app). API'nin kullandığı istemci. RLS'e tabidir; kiracı verisine
 *           yalnızca forShop(app, shopId).run(...) içinden erişilir.
 *  system → SYSTEM_DATABASE_URL (berber_system, BYPASSRLS). Yalnızca şunlar için:
 *           arka plan işçisi, Süper Admin işlemleri, girişte e-posta ya da cihaz anahtarından dükkânı bulmak.
 *
 * DATABASE_URL (tablo sahibi, örn. postgres) yalnızca Prisma CLI'nin migration'ları içindir; uygulama kullanmaz.
 */
import 'dotenv/config';
import { PrismaClient } from '../generated/prisma/client';
import { pgAdapter } from './pg';

function client(envName: 'APP_DATABASE_URL' | 'SYSTEM_DATABASE_URL'): PrismaClient {
  const url = process.env[envName];
  if (!url) throw new Error(`${envName} tanımlı değil (.env dosyasına bakın)`);
  return new PrismaClient({ adapter: pgAdapter(url) });
}

export function createClients() {
  return { app: client('APP_DATABASE_URL'), system: client('SYSTEM_DATABASE_URL') };
}
