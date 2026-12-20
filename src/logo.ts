/**
 * Dükkân logosu. Panel resmi tarayıcıda en çok 512 piksele küçültüp gönderir (WebP, olmazsa PNG / JPEG); sunucu yine de
 * dosyanın gerçekten PNG / JPEG / WebP olduğunu ilk baytlarından denetler ve ölçüsünü okur. SVG kabul edilmez.
 * Logo veritabanında durur (ShopLogo); Shop.logoUrl = /public/logos/<id>. Her yüklemede id değişir.
 */
import { HttpError } from './api/errors';
import { bump, publish } from './calendar.service';
import type { TenantDb } from './tenant';

export const LOGO_MAX_BYTES = 512 * 1024;
export const LOGO_MIME = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type LogoMime = (typeof LOGO_MIME)[number];

/** Dosyanın türü ve ölçüsü (ilk baytlardan). Tanınmazsa null. */
export function imageInfo(b: Uint8Array): { mime: LogoMime; width: number; height: number } | null {
  const u16be = (i: number) => (b[i] << 8) | b[i + 1];
  const u32be = (i: number) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
  const ascii = (i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n));
  // PNG: imza + IHDR
  if (b.length >= 24 && b[0] === 0x89 && ascii(1, 3) === 'PNG' && ascii(12, 4) === 'IHDR') {
    return { mime: 'image/png', width: u32be(16), height: u32be(20) };
  }
  // JPEG: SOFn işaretine kadar bölümleri atla
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const marker = b[i + 1];
      if (marker === 0xff) {
        i++;
        continue;
      }
      const len = u16be(i + 2);
      const sof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (sof) return { mime: 'image/jpeg', height: u16be(i + 5), width: u16be(i + 7) };
      if (len < 2) return null;
      i += 2 + len;
    }
    return null;
  }
  // WebP: RIFF....WEBP + VP8 / VP8L / VP8X
  if (b.length >= 30 && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') {
    const kind = ascii(12, 4);
    if (kind === 'VP8X') return { mime: 'image/webp', width: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), height: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
    if (kind === 'VP8L' && b[20] === 0x2f) {
      const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
      return { mime: 'image/webp', width: 1 + (bits & 0x3fff), height: 1 + ((bits >>> 14) & 0x3fff) };
    }
    if (kind === 'VP8 ' && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) {
      return { mime: 'image/webp', width: (b[26] | (b[27] << 8)) & 0x3fff, height: (b[28] | (b[29] << 8)) & 0x3fff };
    }
  }
  return null;
}

async function announce(tx: Parameters<Parameters<TenantDb['run']>[0]>[0], shopId: string) {
  const { scheduleVersion } = await bump(tx, shopId);
  await publish(tx, shopId, { type: 'availability.changed', settings: ['logoUrl'], version: scheduleVersion });
}

export async function saveLogo(db: TenantDb, p: { bytes: Uint8Array; declaredType: string; actorId: string }) {
  if (p.bytes.length === 0) throw new HttpError(400, 'LOGO_EMPTY');
  if (p.bytes.length > LOGO_MAX_BYTES) throw new HttpError(413, 'LOGO_TOO_LARGE', { maxBytes: LOGO_MAX_BYTES });
  const info = imageInfo(p.bytes);
  // Bildirilen tür ile dosyanın içi aynı olmalı (ör. .png adıyla gönderilen başka bir dosya reddedilir)
  if (!info || info.mime !== p.declaredType) throw new HttpError(415, 'LOGO_UNSUPPORTED');
  if (info.width < 16 || info.height < 16 || info.width > 2048 || info.height > 2048) throw new HttpError(400, 'LOGO_DIMENSIONS', { width: info.width, height: info.height });
  const shopId = db.shopId;
  return db.run(async (tx) => {
    await tx.shopLogo.deleteMany({ where: { shopId } });
    const logo = await tx.shopLogo.create({ data: { shopId, mime: info.mime, bytes: p.bytes as Uint8Array<ArrayBuffer>, width: info.width, height: info.height }, select: { id: true } });
    const logoUrl = `/public/logos/${logo.id}`;
    await tx.shop.update({ where: { id: shopId }, data: { logoUrl } });
    await tx.auditLog.create({
      data: { shopId, actorId: p.actorId, action: 'shop.logo', entity: 'Shop', entityId: shopId, data: { mime: info.mime, width: info.width, height: info.height, bytes: p.bytes.length } },
    });
    await announce(tx, shopId);
    return { logoUrl, width: info.width, height: info.height };
  });
}

export async function removeLogo(db: TenantDb, actorId: string) {
  const shopId = db.shopId;
  return db.run(async (tx) => {
    const { count } = await tx.shopLogo.deleteMany({ where: { shopId } });
    const before = await tx.shop.findUniqueOrThrow({ where: { id: shopId }, select: { logoUrl: true } });
    if (count === 0 && !before.logoUrl) return;
    await tx.shop.update({ where: { id: shopId }, data: { logoUrl: null } });
    await tx.auditLog.create({ data: { shopId, actorId, action: 'shop.logo_removed', entity: 'Shop', entityId: shopId } });
    await announce(tx, shopId);
  });
}
