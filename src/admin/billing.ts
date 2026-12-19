/**
 * Abonelik tarih hesapları (veritabanından bağımsız, saf fonksiyonlar).
 *
 *  - Ödeme kaydedilince yeni dönem, mevcut kapsamın bittiği yerden başlar: aktif dönem sürüyorsa ya da ödeme
 *    gecikmiş ama ek süre bitmemişse dönem sonundan, denemedeyse deneme bitiminden, yoksa şimdiden.
 *    Böylece erken ödeyen gün kaybetmez, geç ödeyen de araya giren günleri bedava kullanmış olmaz.
 *  - Dönem bitince GRACE_DAYS gün "ödeme gecikti" ek süresi vardır; bu sürede online randevu açık kalır.
 */
export const GRACE_DAYS = 7;
const DAY = 86_400_000;

export interface SubDates {
  status: 'TRIAL' | 'ACTIVE' | 'PAST_DUE' | 'PASSIVE';
  trialEndsAt: Date | null;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  graceEndsAt: Date | null;
}

/** Ay ekler; ayın son gününü aşarsa o ayın son gününe çeker (31 Ocak + 1 ay = 28/29 Şubat). */
export function addMonths(d: Date, n: number): Date {
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + n;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(d.getUTCDate(), last), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds()));
}

export const addDaysMs = (d: Date, days: number) => new Date(d.getTime() + days * DAY);

const after = (d: Date | null, now: Date): d is Date => d !== null && d.getTime() > now.getTime();

/** Yeni ödenen dönemin başlangıcı. */
export function coverageStart(sub: SubDates | null, now: Date): Date {
  if (!sub) return now;
  if (sub.currentPeriodEnd && (after(sub.currentPeriodEnd, now) || after(sub.graceEndsAt, now))) return sub.currentPeriodEnd;
  if (sub.status === 'TRIAL' && after(sub.trialEndsAt, now)) return sub.trialEndsAt;
  return now;
}

/** Ödeme kaydından sonra aboneliğin yeni tarihleri. */
export function applyPayment(sub: SubDates | null, now: Date, months: number) {
  if (!Number.isInteger(months) || months < 1 || months > 36) throw new RangeError('Ay sayısı 1 ile 36 arasında olmalı');
  const start = coverageStart(sub, now);
  const end = addMonths(start, months);
  const continuing = sub?.currentPeriodStart && sub.currentPeriodEnd && start.getTime() === sub.currentPeriodEnd.getTime();
  return {
    periodStart: start,
    periodEnd: end,
    subscription: {
      status: 'ACTIVE' as const,
      currentPeriodStart: continuing ? sub!.currentPeriodStart! : start,
      currentPeriodEnd: end,
      graceEndsAt: addDaysMs(end, GRACE_DAYS),
      canceledAt: null,
    },
  };
}

/** Askıdan alınınca dönülecek durum; dönülecek bir kapsam yoksa null (önce ödeme ya da deneme süresi gerekir). */
export function resumeStatus(sub: SubDates, now: Date): 'ACTIVE' | 'TRIAL' | null {
  if (sub.currentPeriodEnd && (after(sub.currentPeriodEnd, now) || after(sub.graceEndsAt, now))) return 'ACTIVE';
  if (after(sub.trialEndsAt, now)) return 'TRIAL';
  return null;
}

/** Deneme süresi verilebilir mi: ücretli dönem ya da ödeme ek süresi sürerken anlamsızdır (o durumda "ek süre"). */
export function canExtendTrial(sub: SubDates | null, now: Date): boolean {
  return !sub || (!after(sub.currentPeriodEnd, now) && !after(sub.graceEndsAt, now));
}

export type EndKind = 'TRIAL_END' | 'PERIOD_END' | 'GRACE_END' | 'ENDED' | 'SUSPENDED' | 'NONE';

/** Listede "Bitiş" sütunu: hangi tarih, ne anlamda. */
export function endOf(sub: SubDates | null, effective: 'TRIAL' | 'ACTIVE' | 'PAST_DUE' | 'PASSIVE'): { kind: EndKind; at: Date | null } {
  if (!sub) return { kind: 'NONE', at: null };
  if (sub.status === 'PASSIVE') return { kind: 'SUSPENDED', at: null };
  if (effective === 'TRIAL') return { kind: 'TRIAL_END', at: sub.trialEndsAt };
  if (effective === 'ACTIVE') return { kind: 'PERIOD_END', at: sub.currentPeriodEnd };
  if (effective === 'PAST_DUE') return { kind: 'GRACE_END', at: sub.graceEndsAt };
  const ends = [sub.currentPeriodEnd, sub.trialEndsAt].filter((d): d is Date => d !== null);
  return { kind: 'ENDED', at: ends.length ? new Date(Math.max(...ends.map((d) => d.getTime()))) : null };
}
