/**
 * Abonelik kapısı: durum her istekte tarihlerden hesaplanır (zamanlanmış görevi beklemez).
 * Online randevu yalnızca deneme, aktif ya da ödeme gecikmesinin ek süresi içinde açıktır.
 * Pasif dükkânda daha önce alınmış randevular ve hatırlatmaları sürer; yalnızca yeni randevu kapanır.
 * status = PASSIVE yalnızca Süper Admin'in askıya almasıdır; süresi dolan abonelik tarihlerden pasif sayılır.
 */
export type EffectiveStatus = 'TRIAL' | 'ACTIVE' | 'PAST_DUE' | 'PASSIVE';

export interface SubscriptionDates {
  status: 'TRIAL' | 'ACTIVE' | 'PAST_DUE' | 'PASSIVE';
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
  graceEndsAt: Date | null;
}

export function effectiveStatus(sub: SubscriptionDates | null, now: Date): EffectiveStatus {
  if (!sub) return 'PASSIVE';
  if (sub.status === 'PASSIVE') return 'PASSIVE'; // Süper Admin askıya aldı: dönem sürse de kapalı
  const after = (d: Date | null) => d !== null && d.getTime() > now.getTime();
  if (sub.status === 'TRIAL') return after(sub.trialEndsAt) ? 'TRIAL' : 'PASSIVE';
  if (after(sub.currentPeriodEnd)) return 'ACTIVE';
  if ((sub.status === 'ACTIVE' || sub.status === 'PAST_DUE') && after(sub.graceEndsAt)) return 'PAST_DUE';
  return 'PASSIVE';
}

export const bookingOpen = (s: EffectiveStatus) => s !== 'PASSIVE';
