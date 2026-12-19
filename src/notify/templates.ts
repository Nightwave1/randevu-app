/**
 * Bildirim metinleri. SMS kısa tutulur (her 155 karakter bir SMS parçası, Türkçe karakterle).
 * WhatsApp'ta işletmenin başlattığı mesaj yalnızca Meta'nın onayladığı şablonla gönderilebilir:
 * aşağıdaki üç şablon WhatsApp Manager'da "Utility" kategorisinde, Türkçe (tr) ve adlandırılmış
 * değişkenlerle tanımlanır (README'de metinleriyle birlikte).
 */
import { addDays, localDateOf } from '../availability';

export type NotifyKind = 'CONFIRMATION' | 'REMINDER_24H' | 'REMINDER_1H' | 'CANCELED_BY_SHOP';

export interface MessageContext {
  kind: NotifyKind;
  shopName: string;
  timezone: string;
  startsAt: Date;
  serviceName: string;
  staffName: string;
  manageUrl: string; // randevuyu gör / iptal et
  bookUrl: string; // dükkânın randevu sayfası
  now: Date;
}

export interface RenderedMessage {
  text: string;
  whatsapp: { template: 'randevu_onay' | 'randevu_hatirlatma' | 'randevu_iptal'; params: Record<string, string> };
}

const timeFmt = (tz: string) => new Intl.DateTimeFormat('tr-TR', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dayFmt = (tz: string) => new Intl.DateTimeFormat('tr-TR', { timeZone: tz, day: 'numeric', month: 'short', weekday: 'long' });

/** "bugün 14:30", "yarın 09:00" ya da "23 Ara Çarşamba 10:15" (dükkânın saatiyle, gönderildiği güne göre) */
export function whenText(startsAt: Date, now: Date, tz: string): string {
  const day = localDateOf(+startsAt, tz);
  const today = localDateOf(+now, tz);
  const t = timeFmt(tz).format(startsAt);
  if (day === today) return `bugün ${t}`;
  if (day === addDays(today, 1)) return `yarın ${t}`;
  return `${dayFmt(tz).format(startsAt)} ${t}`;
}

export function render(c: MessageContext): RenderedMessage {
  const zaman = whenText(c.startsAt, c.now, c.timezone);
  const params = { dukkan: c.shopName, zaman, hizmet: c.serviceName, berber: c.staffName };
  switch (c.kind) {
    case 'CONFIRMATION':
      return {
        text: `${c.shopName}: Randevun alındı, ${zaman}. ${c.serviceName} (${c.staffName}). Görmek ya da iptal etmek için: ${c.manageUrl}`,
        whatsapp: { template: 'randevu_onay', params: { ...params, baglanti: c.manageUrl } },
      };
    case 'REMINDER_24H':
    case 'REMINDER_1H':
      return {
        text: `${c.shopName}: Hatırlatma, randevun ${zaman}. ${c.serviceName} (${c.staffName}). Gelemeyeceksen iptal et: ${c.manageUrl}`,
        whatsapp: { template: 'randevu_hatirlatma', params: { ...params, baglanti: c.manageUrl } },
      };
    case 'CANCELED_BY_SHOP':
      return {
        text: `${c.shopName}: ${zaman} randevun dükkân tarafından iptal edildi, kusura bakma. Yeni randevu için: ${c.bookUrl}`,
        // Şablondaki parametrelerle birebir aynı olmalı: fazlası gönderilirse WhatsApp mesajı reddeder.
        whatsapp: { template: 'randevu_iptal', params: { dukkan: c.shopName, zaman, baglanti: c.bookUrl } },
      };
  }
}

/** SMS parça sayısı (Türkçe karakterli kodlama: tek parça 155, çok parçada her parça 149 karakter; yaklaşık). */
export function smsParts(text: string): number {
  const n = [...text].length;
  return n <= 155 ? 1 : Math.ceil(n / 149);
}

/**
 * Web Push bildirimi (kilit ekranında görünür): başlık dükkân adı, metin kısa; bağlantı metinde değil,
 * bildirime dokununca açılır. Onay mesajı push ile gitmez (müşteri o anda sayfadadır).
 */
export function renderPush(c: MessageContext): { title: string; body: string; url: string } {
  const zaman = whenText(c.startsAt, c.now, c.timezone);
  switch (c.kind) {
    case 'REMINDER_24H':
    case 'REMINDER_1H':
      return {
        title: c.shopName,
        body: `Randevun ${zaman}. ${c.serviceName} (${c.staffName}). Gelemeyeceksen dokun, iptal et.`,
        url: c.manageUrl,
      };
    case 'CANCELED_BY_SHOP':
      return {
        title: c.shopName,
        body: `${zaman.charAt(0).toLocaleUpperCase('tr-TR')}${zaman.slice(1)} randevun dükkân tarafından iptal edildi. Yeni randevu için dokun.`,
        url: c.bookUrl,
      };
    case 'CONFIRMATION':
      return { title: c.shopName, body: `Randevun alındı, ${zaman}. ${c.serviceName} (${c.staffName}).`, url: c.manageUrl };
  }
}
