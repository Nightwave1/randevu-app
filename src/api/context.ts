/**
 * Uç noktaların ortak bağımlılıkları ve oturum yardımcıları.
 */
import type { FastifyRequest } from 'fastify';
import type { PrismaClient } from '../../generated/prisma/client';
import { forShop, resolveShopBySlug } from '../tenant';
import type { TenantDb } from '../tenant';
import { bearer } from './auth';
import type { CustomerClaims, Role, StaffClaims, Tokens } from './auth';
import { HttpError } from './errors';
import type { SmsSender } from './otp';
import type { WhatsAppCodeSender } from '../notify/providers';
import type { Realtime } from '../realtime';

export interface Deps {
  /** berber_app: RLS'e tabi. Kiracı verisine yalnızca forShop(...) üzerinden erişilir. */
  app: PrismaClient;
  /** berber_system: RLS'i atlar. Yalnızca giriş, SMS bağlantısı ve dükkânı henüz bilinmeyen aramalar için. */
  system: PrismaClient;
  tokens: Tokens;
  sms: SmsSender;
  /** Doğrulama kodu WhatsApp'tan (platformda WhatsApp bağlıysa). Yoksa müşteriye WhatsApp seçeneği gösterilmez. */
  whatsapp?: WhatsAppCodeSender | null;
  /** Anlık güncellemeler (PostgreSQL LISTEN). Yoksa ekranlar yalnızca yoklamayla güncellenir. */
  realtime?: Realtime;
  /** Web Push (.env'de VAPID anahtarları). Yoksa müşteri sayfasında "Bildirimleri aç" görünmez. */
  push?: { publicKey: string; extraHosts: string[] } | null;
  now?: () => Date;
  /** Google Haritalar kısa bağlantılarını açmak için (testlerde sahte); yoksa fetch */
  mapsFetch?: import('../maps').FetchLike;
}

export const nowOf = (d: Deps) => (d.now ? d.now() : new Date());

/** Slug'dan dükkân bağlamı. Eski slug da kabul edilir; dükkân yoksa ya da yayında değilse 404. */
export async function shopFromSlug(d: Deps, slug: string): Promise<{ db: TenantDb; slug: string; redirect: boolean }> {
  const r = await resolveShopBySlug(d.app, slug);
  if (!r) throw new HttpError(404, 'SHOP_NOT_FOUND');
  return { db: forShop(d.app, r.shopId), slug: r.slug, redirect: r.redirect };
}

export async function requireCustomer(d: Deps, req: FastifyRequest, shopId: string): Promise<CustomerClaims> {
  const token = bearer(req.headers.authorization);
  const claims = token ? await d.tokens.verify(token) : null;
  if (!claims || claims.typ !== 'customer') throw new HttpError(401, 'UNAUTHORIZED');
  if (claims.shopId !== shopId) throw new HttpError(403, 'WRONG_SHOP');
  return claims;
}

/** Panel oturumu: geçerli belirteç + istenen rol. Dönen db yalnızca oturumdaki dükkânı görür. */
export async function requireStaff(
  d: Deps,
  req: FastifyRequest,
  roles: Role[] = ['OWNER', 'STAFF'],
  opts: { allowTemporaryPassword?: boolean } = {},
): Promise<{ claims: StaffClaims; db: TenantDb }> {
  const token = bearer(req.headers.authorization);
  const claims = token ? await d.tokens.verify(token) : null;
  if (!claims || claims.typ !== 'staff') throw new HttpError(401, 'UNAUTHORIZED');
  // Hesap kapatıldıysa (çalışan ayrıldı, girişi kaldırıldı) açık oturum da hemen geçersiz olur
  const user = await d.system.user.findUnique({ where: { id: claims.sub }, select: { isActive: true, shopId: true, passwordTemporary: true } });
  if (!user || !user.isActive || user.shopId !== claims.shopId) throw new HttpError(401, 'UNAUTHORIZED');
  if (!roles.includes(claims.role)) throw new HttpError(403, 'FORBIDDEN');
  // Başkasının verdiği geçici şifreyle yalnızca kendi şifresini belirleyebilir
  if (user.passwordTemporary && !opts.allowTemporaryPassword) throw new HttpError(403, 'PASSWORD_CHANGE_REQUIRED');
  return { claims, db: forShop(d.app, claims.shopId) };
}
