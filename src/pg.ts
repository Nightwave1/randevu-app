import { PrismaPg } from '@prisma/adapter-pg';

/**
 * Veritabanı bağlantısı her zaman UTC oturumuyla açılır. Prisma'nın pg bağdaştırıcısı tarihleri saat dilimi
 * eki olmadan gönderir; sunucunun saat dilimi UTC değilse (ör. Windows kurulumunda Europe/Istanbul)
 * PostgreSQL bunları yerel saat sanar ve her an 3 saat kaymış saklanır. Uygulama kendi içinde tutarlı
 * kalsa da veritabanına doğrudan bakan her şey (psql, rapor, başka servis) yanlış saati görür.
 */
export function pgAdapter(connectionString: string) {
  return new PrismaPg({ connectionString, options: '-c TimeZone=UTC' });
}
