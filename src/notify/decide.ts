/**
 * Gönderim anında karar: bir iş kuyruğa girdiğinden beri randevu iptal edilmiş, müşteri gelmiş ya da
 * işçi saatlerce kapalı kalmış olabilir. Karar yalnızca randevunun bugünkü durumuna ve saate bakar.
 *
 *   SEND   gönder
 *   SKIP   gönderme (neden kaydedilir)
 *   DEFER  daha sonra gönder (24 saatlik hatırlatma gece 22:00–08:00 arasına düşerse sabah 08:00'e)
 */
import { addDays, localDateOf, localToUtc } from '../availability';
import type { NotifyKind } from './templates';

export type Decision = { action: 'SEND' } | { action: 'SKIP'; reason: string } | { action: 'DEFER'; runAt: Date; reason: string };

export interface ApptState {
  status: 'BOOKED' | 'CHECKED_IN' | 'IN_PROGRESS' | 'COMPLETED' | 'NO_SHOW' | 'CANCELED';
  startsAt: Date;
  cancelReason: 'CUSTOMER' | 'SHOP_CLOSED' | 'SHOP_MANUAL' | null;
}

const MIN = 60_000;
export const QUIET_FROM_MIN = 22 * 60; // 22:00
export const QUIET_TO_MIN = 8 * 60; // 08:00
const REMINDER_24H_LATEST_MIN = 120; // randevuya 2 saatten az kaldıysa 24 saatlik yerine 1 saatlik yeter
const REMINDER_1H_LATEST_MIN = 5;

function localMinutes(at: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return get('hour') * 60 + get('minute');
}

export function decide(kind: NotifyKind, a: ApptState, tz: string, now: Date): Decision {
  const left = (+a.startsAt - +now) / MIN; // randevuya kalan dakika
  const active = a.status === 'BOOKED' || a.status === 'CHECKED_IN';

  switch (kind) {
    case 'CANCELED_BY_SHOP':
      if (a.status !== 'CANCELED' || a.cancelReason === 'CUSTOMER') return { action: 'SKIP', reason: 'NOT_CANCELED_BY_SHOP' };
      if (left <= 0) return { action: 'SKIP', reason: 'TOO_LATE' };
      return { action: 'SEND' };

    case 'CONFIRMATION':
      if (!active) return { action: 'SKIP', reason: `APPOINTMENT_${a.status}` };
      if (left <= 0) return { action: 'SKIP', reason: 'TOO_LATE' };
      return { action: 'SEND' };

    case 'REMINDER_24H': {
      if (!active) return { action: 'SKIP', reason: `APPOINTMENT_${a.status}` };
      if (left < REMINDER_24H_LATEST_MIN) return { action: 'SKIP', reason: 'TOO_LATE' };
      const m = localMinutes(now, tz);
      if (m >= QUIET_FROM_MIN || m < QUIET_TO_MIN) {
        const today = localDateOf(+now, tz);
        const morning = new Date(localToUtc(m >= QUIET_FROM_MIN ? addDays(today, 1) : today, QUIET_TO_MIN, tz));
        if ((+a.startsAt - +morning) / MIN < REMINDER_24H_LATEST_MIN) return { action: 'SKIP', reason: 'QUIET_HOURS' };
        return { action: 'DEFER', runAt: morning, reason: 'QUIET_HOURS' };
      }
      return { action: 'SEND' };
    }

    case 'REMINDER_1H':
      // Müşteri geldiyse (CHECKED_IN) hatırlatmaya gerek yok
      if (a.status !== 'BOOKED') return { action: 'SKIP', reason: `APPOINTMENT_${a.status}` };
      if (left < REMINDER_1H_LATEST_MIN) return { action: 'SKIP', reason: 'TOO_LATE' };
      return { action: 'SEND' };
  }
}
