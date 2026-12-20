// Süper Admin ekranlarının biçimleri: para, tarih, durum etiketleri. Tarihler platform saatiyle (İstanbul).
import { ApiError, errorText as baseErrorText } from '../api';
import type { EndKind, Method, PaymentStatus, Status } from './api';

export const TZ = 'Europe/Istanbul';

export function tl(minor: number, opts: { cents?: boolean } = {}): string {
  const cents = opts.cents ?? minor % 100 !== 0;
  return new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY', minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 }).format(minor / 100);
}

/** Kısa tutar (grafik ekseni): ₺12,5 bin, ₺1,2 mn */
export function tlShort(minor: number): string {
  const v = minor / 100;
  const n = (x: number) => x.toLocaleString('tr-TR', { maximumFractionDigits: 1 });
  if (Math.abs(v) >= 1_000_000) return `₺${n(v / 1_000_000)} mn`;
  if (Math.abs(v) >= 1_000) return `₺${n(v / 1_000)} bin`;
  return `₺${n(v)}`;
}

/** "499,90" / "1.250" / "1250.5" → kuruş; geçersizse null. */
export function parseTl(input: string): number | null {
  let s = input.replace(/[₺\s]/g, '');
  if (!s) return null;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  return Math.round(Number(s) * 100);
}

/** Kuruşu düzenleme kutusu için: 49900 → "499", 49990 → "499,90" */
export const tlInput = (minor: number) => (minor % 100 === 0 ? String(minor / 100) : (minor / 100).toFixed(2).replace('.', ','));

const fmt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('tr-TR', { timeZone: TZ, ...o });
const dShort = fmt({ day: 'numeric', month: 'short' });
const dLong = fmt({ day: 'numeric', month: 'long', year: 'numeric' });
const dTime = fmt({ day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const thisYear = () => fmt({ year: 'numeric' }).format(new Date());

/** "4 Ara" (bu yıl) ya da "4 Ara 2025" */
export function day(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return fmt({ year: 'numeric' }).format(d) === thisYear() ? dShort.format(d) : `${dShort.format(d)} ${fmt({ year: 'numeric' }).format(d)}`;
}
export const dayLong = (iso: string | null | undefined) => (iso ? dLong.format(new Date(iso)) : '—');
export const dateTime = (iso: string | null | undefined) => (iso ? dTime.format(new Date(iso)) : '—');

/** "3 gün sonra", "bugün", "2 gün önce" */
export function relative(iso: string | null, now = Date.now()): string {
  if (!iso) return '';
  const local = (t: number) => fmt({ year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
  const a = Date.parse(local(now).split('.').reverse().join('-'));
  const b = Date.parse(local(Date.parse(iso)).split('.').reverse().join('-'));
  const n = Math.round((b - a) / 86_400_000);
  if (n === 0) return 'bugün';
  if (n === 1) return 'yarın';
  if (n === -1) return 'dün';
  return n > 0 ? `${n} gün sonra` : `${-n} gün önce`;
}

/** "2026-12" → "Ara 2026" / "Aralık" */
export function monthLabel(ym: string, long = false): string {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1, 15));
  return new Intl.DateTimeFormat('tr-TR', { month: long ? 'long' : 'short', year: long ? 'numeric' : undefined, timeZone: 'UTC' }).format(d);
}

export const STATUS_LABEL: Record<Status, string> = { ACTIVE: 'Aktif', TRIAL: 'Deneme', PAST_DUE: 'Ödeme gecikti', PASSIVE: 'Pasif' };
export const STATUS_ORDER: Status[] = ['ACTIVE', 'TRIAL', 'PAST_DUE', 'PASSIVE'];

export function endLabel(e: { kind: EndKind; at: string | null }): string {
  switch (e.kind) {
    case 'TRIAL_END':
      return `Deneme bitişi ${day(e.at)}`;
    case 'PERIOD_END':
      return `Dönem sonu ${day(e.at)}`;
    case 'GRACE_END':
      return `Ek süre ${day(e.at)}`;
    case 'ENDED':
      return e.at ? `Bitti, ${day(e.at)}` : 'Bitti';
    case 'SUSPENDED':
      return 'Askıya alındı';
    default:
      return '—';
  }
}

export const PAYMENT_LABEL: Record<PaymentStatus, string> = { PAID: 'Ödendi', FAILED: 'Başarısız', REFUNDED: 'İade edildi', PENDING: 'Bekliyor' };
export const METHOD_LABEL: Record<Method, string> = { HAVALE: 'Havale / EFT', NAKIT: 'Nakit', KART: 'Kart (elle)', DIGER: 'Diğer' };

export function providerLabel(p: { provider: string; method: Method | null }): string {
  if (p.provider === 'manual') return p.method ? `Elle · ${METHOD_LABEL[p.method]}` : 'Elle girildi';
  return p.provider === 'pos' ? 'Kart (sanal POS)' : p.provider;
}

const ACTION_LABEL: Record<string, string> = {
  'admin.shop.sms_quota': 'Aylık SMS hakkı değişti',
  'admin.platform.phone_verification': 'Müşteri doğrulama kodu',
  'admin.platform.board_layout': 'Sıra ekranı görünümü değişti',
  'admin.shop.create': 'Dükkân açıldı',
  'admin.shop.publish': 'Yayına alındı',
  'admin.shop.unpublish': 'Yayından kaldırıldı',
  'admin.owner.reset_password': 'Sahibe geçici şifre verildi',
  'admin.subscription.extend_trial': 'Deneme süresi uzatıldı',
  'admin.subscription.extend_grace': 'Ek süre uzatıldı',
  'admin.subscription.suspend': 'Askıya alındı',
  'admin.subscription.resume': 'Askıdan alındı',
  'admin.subscription.change_plan': 'Plan değişti',
  'admin.payment.record': 'Ödeme kaydedildi',
  'admin.payment.refund': 'Ödeme iade edildi',
  'admin.plan.create': 'Plan eklendi',
  'admin.plan.update': 'Plan güncellendi',
  'admin.login': 'Yönetici girişi',
  'admin.totp.enroll': 'Doğrulama uygulaması bağlandı',
  'admin.account.create': 'Yönetici hesabı açıldı',
  'admin.account.update': 'Yönetici hesabı güncellendi',
  'timeblock.create': 'Takvim kapatıldı',
  'timeblock.delete': 'Kapatma kaldırıldı',
  'weekday.close': 'Haftalık gün kapatıldı',
  'weekday.open': 'Haftalık gün açıldı',
};

export function actionText(e: { action: string; data: Record<string, unknown> | null }): string {
  const base = ACTION_LABEL[e.action] ?? e.action;
  const d = e.data ?? {};
  if (e.action === 'admin.platform.phone_verification') {
    return `Müşteri doğrulama kodu ${d.to ? 'açıldı' : 'kapatıldı'}`;
  }
  if (e.action === 'admin.shop.sms_quota') {
    const q = (v: unknown) => (typeof v === 'number' ? `${v.toLocaleString('tr-TR')} SMS` : 'planın kotası');
    return `${base}: ${q(d.from)} → ${q(d.to)}`;
  }
  if (e.action === 'admin.payment.record' && typeof d.amountMinor === 'number') return `${base}: ${tl(d.amountMinor)}, ${d.months} ay`;
  if (e.action === 'admin.payment.refund' && typeof d.amountMinor === 'number') return `${base}: ${tl(d.amountMinor)} (${String(d.reason ?? '')})`;
  if ((e.action === 'admin.subscription.extend_trial' || e.action === 'admin.subscription.extend_grace') && typeof d.days === 'number') return `${base}: ${d.days} gün`;
  if (e.action === 'admin.subscription.suspend' && d.reason) return `${base}: ${String(d.reason)}`;
  return base;
}

export function errorText(e: unknown): string {
  if (!(e instanceof ApiError)) return baseErrorText(e);
  const msg = (e.body as { message?: string } | null)?.message;
  switch (e.code) {
    case 'INVALID_CREDENTIALS':
      return 'E-posta ya da şifre hatalı.';
    case 'INVALID_CODE':
      return 'Kod hatalı. Uygulamadaki güncel 6 haneli kodu gir.';
    case 'CODE_USED':
      return 'Bu kod az önce kullanıldı. Uygulamada yeni kod çıkmasını bekle (en fazla 30 saniye).';
    case 'TICKET_EXPIRED':
      return 'Giriş süresi doldu; e-posta ve şifreyle yeniden başla.';
    case 'ALREADY_ENROLLED':
      return 'Doğrulama uygulaması zaten bağlanmış; yeniden giriş yap.';
    case 'TOO_MANY_ATTEMPTS': {
      const sec = Number((e.body as { retryAfterSec?: number } | null)?.retryAfterSec ?? 0);
      return `Çok fazla hatalı deneme. ${sec > 60 ? `${Math.ceil(sec / 60)} dakika` : `${sec} saniye`} sonra tekrar dene.`;
    }
    case 'SLUG_TAKEN':
      return 'Bu adres başka bir dükkânda kullanılıyor.';
    case 'EMAIL_TAKEN':
      return 'Bu e-posta ile açılmış bir hesap var.';
    case 'INVALID_SLUG':
      return msg ? `Adres uygun değil: ${msg}.` : 'Adres uygun değil.';
    case 'PLAN_NOT_FOUND':
      return 'Plan bulunamadı ya da satışta değil.';
    case 'HAS_PAID_PERIOD':
      return 'Ücretli dönemi süren dükkâna deneme süresi verilmez.';
    case 'NO_PAID_PERIOD':
      return 'Bu dükkânın ücretli dönemi yok; ek süre yerine deneme süresi verin.';
    case 'ALREADY_SUSPENDED':
      return 'Dükkân zaten askıda.';
    case 'NOTHING_TO_RESUME':
      return 'Dönülecek süre yok: önce ödeme kaydedin ya da deneme süresi verin.';
    case 'NOT_LATEST_PAYMENT':
      return 'Dönemi geri almak yalnızca en son ödeme için yapılabilir; önce sonraki ödemeleri iade edin ya da "dönemi geri al" seçmeden iade edin.';
    case 'NOT_REFUNDABLE':
      return 'Bu ödeme iade edilemez (ödenmemiş ya da zaten iade edilmiş).';
    case 'CONFLICT':
      return 'Bu kayıt zaten var (aynı kod ya da adres).';
    case 'VALIDATION':
      return msg ?? (e.body as { issues?: { message: string }[] } | null)?.issues?.[0]?.message ?? 'Girilen bilgileri kontrol et.';
    default:
      return baseErrorText(e);
  }
}

/**
 * "kotanın %93'ü", "%37'si", "%60'ı": yüzdenin iyelik eki, sayının okunuşunun son kelimesine göre
 * (üç → üçü, yedi → yedisi, altmış → altmışı, yüz → yüzü).
 */
export function percentOf(n: number): string {
  const v = Math.round(n);
  const ONES = ['', 'i', 'si', 'ü', 'ü', 'i', 'sı', 'si', 'i', 'u']; // bir, iki, üç, dört, beş, altı, yedi, sekiz, dokuz
  const TENS = ['ı', 'u', 'si', 'u', 'ı', 'si', 'ı', 'i', 'i', 'ı']; // sıfır, on, yirmi, otuz, kırk, elli, altmış, yetmiş, seksen, doksan
  const suffix = v % 10 !== 0 ? ONES[v % 10] : v === 0 ? 'ı' : v % 100 === 0 ? 'ü' : TENS[(v % 100) / 10];
  return `%${v}'${suffix}`;
}
