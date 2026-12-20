/**
 * Salon ekranı (TV) görünümü. Süper Admin çözünürlüğe göre profiller tanımlar; TV kendi genişliğine (tarayıcının
 * bildirdiği CSS pikseli) uyan ilk profili kullanır: genişlik ≤ maxWidth, son profil "ve üstü" (maxWidth null).
 * Bir profil: koltuklar alt alta (liste) ya da 2 / 3 sütun, yazı boyutu (%), sıradakiler sütununun genişliği (%),
 * gösterilen sıradaki sayısı, QR kodu. Platform geneli; PlatformSetting.boardLayout'ta durur, boşsa varsayılanlar.
 * TV listeyi en geç 30 saniyede bir yeniden çektiği için değişiklik o sürede ekrana gelir.
 */
import { z } from 'zod';
import type { Prisma, PrismaClient } from '../generated/prisma/client';

export const CHAIR_LAYOUTS = ['list', 'grid2', 'grid3'] as const;

export const BoardProfileSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,24}$/),
  name: z.string().trim().min(1).max(40),
  /** Bu profilin geçerli olduğu en büyük genişlik (CSS piksel); null = son profil, "ve üstü" */
  maxWidth: z.number().int().min(320).max(8000).nullable(),
  /** Koltuk kartları: alt alta liste, 2 ya da 3 sütun */
  chairs: z.enum(CHAIR_LAYOUTS),
  /** Yazı ve kart boyutu, yüzde */
  scale: z.number().int().min(60).max(160),
  /** Sağdaki "Sıradakiler" sütununun genişliği, yüzde (dikey ekranda alta geçer) */
  queueWidth: z.number().int().min(25).max(60),
  /** Gösterilen sıradaki sayısı (fazlası "+N kişi daha") */
  queueRows: z.number().int().min(3).max(12),
  showQr: z.boolean(),
});
export type BoardProfile = z.infer<typeof BoardProfileSchema>;

export const BoardLayoutSchema = z
  .array(BoardProfileSchema)
  .min(1)
  .max(6)
  .superRefine((list, ctx) => {
    const ids = new Set<string>();
    list.forEach((p, i) => {
      if (ids.has(p.id)) ctx.addIssue({ code: 'custom', message: 'Profil kimlikleri tekil olmalı', path: [i, 'id'] });
      ids.add(p.id);
      const last = i === list.length - 1;
      if (last && p.maxWidth !== null) ctx.addIssue({ code: 'custom', message: 'Son profil "ve üstü" olmalı', path: [i, 'maxWidth'] });
      if (!last && p.maxWidth === null) ctx.addIssue({ code: 'custom', message: 'Yalnızca son profil "ve üstü" olabilir', path: [i, 'maxWidth'] });
      const prev = list[i - 1]?.maxWidth;
      if (i > 0 && p.maxWidth !== null && prev !== null && prev !== undefined && p.maxWidth <= prev) {
        ctx.addIssue({ code: 'custom', message: 'Genişlikler küçükten büyüğe sıralanmalı', path: [i, 'maxWidth'] });
      }
    });
  });

/** Varsayılan: her çözünürlükte koltuklar alt alta */
export const DEFAULT_BOARD_LAYOUT: BoardProfile[] = [
  { id: 'kucuk', name: 'Küçük ekran', maxWidth: 1280, chairs: 'list', scale: 100, queueWidth: 40, queueRows: 5, showQr: true },
  { id: 'hd', name: 'HD', maxWidth: 1600, chairs: 'list', scale: 100, queueWidth: 42, queueRows: 6, showQr: true },
  { id: 'full-hd', name: 'Full HD', maxWidth: 2200, chairs: 'list', scale: 100, queueWidth: 42, queueRows: 8, showQr: true },
  { id: '4k', name: '2K / 4K', maxWidth: null, chairs: 'list', scale: 100, queueWidth: 42, queueRows: 10, showQr: true },
];

export async function boardLayout(system: PrismaClient): Promise<BoardProfile[]> {
  const row = await system.platformSetting.findUnique({ where: { id: 1 }, select: { boardLayout: true } });
  const parsed = BoardLayoutSchema.safeParse(row?.boardLayout);
  return parsed.success ? parsed.data : DEFAULT_BOARD_LAYOUT;
}

export async function setBoardLayout(system: PrismaClient, profiles: BoardProfile[], actorId: string): Promise<BoardProfile[]> {
  const data = BoardLayoutSchema.parse(profiles);
  return system.$transaction(async (tx) => {
    const before = (await tx.platformSetting.findUnique({ where: { id: 1 }, select: { boardLayout: true } }))?.boardLayout ?? null;
    const json = data as unknown as Prisma.InputJsonValue;
    await tx.platformSetting.upsert({ where: { id: 1 }, update: { boardLayout: json }, create: { id: 1, boardLayout: json } });
    if (JSON.stringify(before) !== JSON.stringify(data)) {
      await tx.auditLog.create({
        data: { actorId, action: 'admin.platform.board_layout', entity: 'PlatformSetting', entityId: '1', data: { profiles: data.map((p) => `${p.name}: ${p.chairs}, %${p.scale}`) } },
      });
    }
    return data;
  });
}

/** "1920x1080" gibi ekran boyutu (TV'nin bildirdiği); geçersizse null */
export function screenOf(header: unknown): string | null {
  const v = typeof header === 'string' ? header.trim() : '';
  const m = /^(\d{2,5})x(\d{2,5})$/.exec(v);
  return m && +m[1] <= 10000 && +m[2] <= 10000 ? `${+m[1]}x${+m[2]}` : null;
}
