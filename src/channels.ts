/**
 * Müşteriye giden mesajın (onay, hatırlatma, iptal bilgisi, doğrulama kodu) kanalı.
 *
 *   Dükkân "Yalnızca SMS"             → herkese SMS.
 *   Dükkân "WhatsApp ve SMS" (müşteri seçer) → müşterinin seçtiği kanal (Customer.notifyChannel); müşteri hiç
 *                                       seçmediyse (panelden eklenen, eski müşteri) dükkânın ilk tercihi.
 *
 * WhatsApp'tan gidemeyen mesaj işçide SMS'e düşer (src/notify/worker.ts). Bildirim (WEB_PUSH) bu kurala girmez:
 * müşteri açtıysa her zaman yanında gider.
 */
import type { Tx } from './tenant';

export type MsgChannel = 'SMS' | 'WHATSAPP';

export const isMsgChannel = (c: unknown): c is MsgChannel => c === 'SMS' || c === 'WHATSAPP';

/** Dükkân müşterilere WhatsApp'ı sunuyor mu (ayar). Platformda WhatsApp bağlı mı, ayrıca bakılır. */
export const whatsappOn = (shopChannels: readonly string[]) => shopChannels.includes('WHATSAPP');

export function channelFor(shopChannels: readonly string[], pref: string | null | undefined): MsgChannel {
  if (!whatsappOn(shopChannels)) return 'SMS';
  if (isMsgChannel(pref)) return pref;
  return shopChannels[0] === 'WHATSAPP' ? 'WHATSAPP' : 'SMS';
}

/**
 * Bekleyen SMS / WhatsApp işlerini müşterilerin güncel kanalına taşır: dükkân ayarı ya da müşterinin seçimi
 * değişince. customerIds verilmezse dükkânın bütün müşterileri. Gönderilmiş ya da gönderilmekte olan işe dokunmaz.
 */
export async function rerouteJobs(tx: Tx, shopChannels: readonly string[], customerIds?: string[]) {
  const base = { status: 'PENDING' as const, channel: { not: 'WEB_PUSH' as const }, ...(customerIds ? { customerId: { in: customerIds } } : {}) };
  if (!whatsappOn(shopChannels)) {
    await tx.notificationJob.updateMany({ where: base, data: { channel: 'SMS' } });
    return;
  }
  await tx.notificationJob.updateMany({ where: { ...base, customer: { notifyChannel: 'SMS' } }, data: { channel: 'SMS' } });
  await tx.notificationJob.updateMany({ where: { ...base, customer: { notifyChannel: 'WHATSAPP' } }, data: { channel: 'WHATSAPP' } });
  await tx.notificationJob.updateMany({ where: { ...base, customer: { notifyChannel: null } }, data: { channel: channelFor(shopChannels, null) } });
}
