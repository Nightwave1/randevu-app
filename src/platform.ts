/**
 * Platform geneli ayarlar (Süper Admin → Sistem). Tek satır: PlatformSetting(id = 1). Satır yoksa (eski kurulum,
 * yalnızca şeması kopyalanmış test veritabanı) varsayılanlar geçerlidir. Her istekte okunur: Süper Admin
 * değiştirince hemen geçerli olur, API'yi yeniden başlatmak gerekmez.
 */
import type { PrismaClient } from '../generated/prisma/client';

export interface PlatformSettings {
  /** Müşteriden telefon doğrulama kodu istensin mi. Kapalıyken randevu için ad ve telefon yeter. */
  phoneVerification: boolean;
}

export const PLATFORM_DEFAULTS: PlatformSettings = { phoneVerification: false };

export async function platformSettings(system: PrismaClient): Promise<PlatformSettings> {
  const row = await system.platformSetting.findUnique({ where: { id: 1 }, select: { phoneVerification: true } });
  return row ?? PLATFORM_DEFAULTS;
}

/** Doğrulama kodunu aç / kapat; işlem geçmişine yazılır. */
export async function setPhoneVerification(system: PrismaClient, on: boolean, actorId: string): Promise<PlatformSettings> {
  return system.$transaction(async (tx) => {
    const before = (await tx.platformSetting.findUnique({ where: { id: 1 } }))?.phoneVerification ?? PLATFORM_DEFAULTS.phoneVerification;
    const row = await tx.platformSetting.upsert({ where: { id: 1 }, update: { phoneVerification: on }, create: { id: 1, phoneVerification: on } });
    if (before !== on) {
      await tx.auditLog.create({ data: { actorId, action: 'admin.platform.phone_verification', entity: 'PlatformSetting', entityId: '1', data: { from: before, to: on } } });
    }
    return { phoneVerification: row.phoneVerification };
  });
}
