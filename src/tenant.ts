/**
 * Kiracı katmanı: her veritabanı işlemi tek bir dükkânın bağlamında çalışır.
 *
 *   const db = forShop(appPrisma, shopId);
 *   await db.run((tx) => tx.appointment.findMany());   // yalnızca bu dükkânın randevuları
 *
 * run() bir transaction açar ve ilk iş olarak `app.shop_id` ayarını yapar. Ayar transaction'a özeldir
 * (set_config(..., true)): transaction bitince silinir, bağlantı havuzunda başka bir isteğe taşınmaz.
 * Veritabanındaki RLS kuralları (prisma/raw/002_rls.sql) bu ayara bakar; ayar yoksa hiçbir kiracı
 * satırı görünmez ve yazılamaz. Uygulama hatası olsa bile başka dükkânın verisine ulaşılamaz.
 *
 * shopId'yi dışarıdan parametre olarak almak yerine servisler db.shopId'yi kullanır: kiracı bağlamı ile
 * sorgudaki dükkân hiçbir zaman ayrışamaz.
 */
import type { Prisma, PrismaClient } from '../generated/prisma/client';

export type Tx = Prisma.TransactionClient;

export interface TenantDb {
  readonly shopId: string;
  run<T>(fn: (tx: Tx) => Promise<T>, options?: { timeout?: number; maxWait?: number }): Promise<T>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class TenantError extends Error {
  constructor(code: 'INVALID_SHOP_ID' | 'SHOP_NOT_FOUND') {
    super(code);
  }
}

/** Uygulama istemcisini (berber_app, RLS'e tabi) tek bir dükkâna bağlar. */
export function forShop(prisma: PrismaClient, shopId: string): TenantDb {
  if (!UUID.test(shopId)) throw new TenantError('INVALID_SHOP_ID');
  return {
    shopId,
    run: (fn, options) =>
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.shop_id', ${shopId}, true)`;
        return fn(tx);
      }, options),
  };
}

/**
 * Müşteri sayfası için: slug'dan dükkânı bulur (Shop tablosu herkese okunur).
 * Eski bir slug ise yeni slug'ı döner; çağıran 301 ile yönlendirir.
 */
export async function resolveShopBySlug(
  prisma: PrismaClient,
  slug: string,
): Promise<{ shopId: string; slug: string; redirect: boolean } | null> {
  const normalized = slug.trim().toLowerCase();
  const shop = await prisma.shop.findUnique({ where: { slug: normalized }, select: { id: true, slug: true, isPublished: true } });
  if (shop) return shop.isPublished ? { shopId: shop.id, slug: shop.slug, redirect: false } : null;
  const alias = await prisma.shopSlugAlias.findUnique({ where: { slug: normalized }, select: { shop: { select: { id: true, slug: true, isPublished: true } } } });
  if (alias && alias.shop.isPublished) return { shopId: alias.shop.id, slug: alias.shop.slug, redirect: true };
  return null;
}

/** QR kodundaki kısa koddan dükkânı bulur. */
export async function resolveShopByShortCode(prisma: PrismaClient, code: string) {
  const shop = await prisma.shop.findUnique({ where: { shortCode: code }, select: { id: true, slug: true, isPublished: true } });
  return shop && shop.isPublished ? { id: shop.id, slug: shop.slug } : null;
}

/**
 * Transaction içindeki sorguları sırayla çalıştırır ve sonuçları dizi olarak döner (Promise.all yerine).
 * Transaction tek bağlantı kullanır; aynı bağlantıya eşzamanlı sorgu göndermek pg 9'da hata olacak.
 *   const [shop, staff] = await inOrder(() => tx.shop.findFirst(), () => tx.staff.findMany());
 */
export async function inOrder<T extends (() => Promise<unknown>)[]>(...fns: T): Promise<{ [K in keyof T]: T[K] extends () => Promise<infer R> ? R : never }> {
  const out: unknown[] = [];
  for (const f of fns) out.push(await f());
  return out as { [K in keyof T]: T[K] extends () => Promise<infer R> ? R : never };
}
