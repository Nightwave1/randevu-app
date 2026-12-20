/**
 * Sıra ekranı cihazları (tezgâh tableti ve salon TV'si).
 *
 * Cihaz belirteci uzun ömürlüdür ve yalnızca o cihazın tarayıcısında durur: "dev_" + 32 rastgele bayt.
 * Veritabanında yalnızca sha256 özeti tutulur; dükkân sahibi cihazı istediği an iptal edebilir.
 * Panel girişi yapmış dükkân sahibi ve çalışanlar da aynı uç noktaları tezgâh tableti gibi kullanabilir.
 */
import { createHash, randomBytes, randomInt } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { forShop } from '../tenant';
import type { TenantDb } from '../tenant';
import { bearer } from './auth';
import type { Deps } from './context';
import { nowOf } from './context';
import { HttpError } from './errors';
import { screenOf } from '../board-layout';

export type BoardScope = 'BOARD_COUNTER' | 'BOARD_TV';

export const newDeviceToken = () => `dev_${randomBytes(32).toString('base64url')}`;
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const newPairingCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0');

export interface BoardAuth {
  shopId: string;
  db: TenantDb;
  scope: BoardScope;
  /** Cihaz belirteciyle gelindiyse cihaz; panel oturumuyla gelindiyse null */
  deviceId: string | null;
  /** Panel oturumuyla gelindiyse kullanıcı (denetim kaydı için); cihazda null */
  userId: string | null;
  role: 'OWNER' | 'STAFF' | null;
}

const SEEN_EVERY_MS = 60_000;

/** Cihaz belirteci ya da panel oturumu. TV yalnızca okur; buton uç noktaları BOARD_COUNTER ister. */
export async function requireBoard(d: Deps, req: FastifyRequest, scopes: BoardScope[] = ['BOARD_COUNTER', 'BOARD_TV']): Promise<BoardAuth> {
  const token = bearer(req.headers.authorization);
  if (!token) throw new HttpError(401, 'UNAUTHORIZED');

  if (token.startsWith('dev_')) {
    const device = await d.system.device.findUnique({ where: { tokenHash: sha256(token) } });
    if (!device || device.revokedAt) throw new HttpError(401, 'DEVICE_NOT_PAIRED');
    if (!scopes.includes(device.scope)) throw new HttpError(403, 'FORBIDDEN');
    const now = nowOf(d);
    // Ekran boyutu (x-screen: 1920x1080): Süper Admin hangi görünüm profilinin uygulandığını görür
    const screen = screenOf(req.headers['x-screen']);
    if (!device.lastSeenAt || +now - +device.lastSeenAt > SEEN_EVERY_MS || (screen && screen !== device.screen)) {
      await d.system.device.update({ where: { id: device.id }, data: { lastSeenAt: now, ...(screen ? { screen } : {}) } });
    }
    return { shopId: device.shopId, db: forShop(d.app, device.shopId), scope: device.scope, deviceId: device.id, userId: null, role: null };
  }

  const claims = await d.tokens.verify(token);
  if (!claims || claims.typ !== 'staff' || claims.role === 'SUPER_ADMIN') throw new HttpError(401, 'UNAUTHORIZED');
  if (!scopes.includes('BOARD_COUNTER')) throw new HttpError(403, 'FORBIDDEN');
  // Panel oturumu: girişi kapatılan çalışan sıra ekranını da kullanamaz
  const user = await d.system.user.findUnique({ where: { id: claims.sub }, select: { isActive: true, shopId: true } });
  if (!user || !user.isActive || user.shopId !== claims.shopId) throw new HttpError(401, 'UNAUTHORIZED');
  return { shopId: claims.shopId, db: forShop(d.app, claims.shopId), scope: 'BOARD_COUNTER', deviceId: null, userId: claims.sub, role: claims.role };
}
