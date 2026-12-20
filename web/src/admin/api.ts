// Süper Admin API istemcisi. Oturum (8 saat) yalnızca bu sekmede tutulur: sekme kapanınca yeniden giriş gerekir.
import { ApiError } from '../api';
import type { BoardProfile } from '../board/layout';

export type Status = 'TRIAL' | 'ACTIVE' | 'PAST_DUE' | 'PASSIVE';
export type EndKind = 'TRIAL_END' | 'PERIOD_END' | 'GRACE_END' | 'ENDED' | 'SUSPENDED' | 'NONE';
export type PaymentStatus = 'PENDING' | 'PAID' | 'FAILED' | 'REFUNDED';
export type Method = 'HAVALE' | 'NAKIT' | 'KART' | 'DIGER';

export interface AdminSession {
  token: string;
  user: { id: string; name: string; email: string };
}

export type LoginStep =
  | { step: 'TOTP'; ticket: string }
  | { step: 'TOTP_SETUP'; ticket: string; secret: string; otpauthUrl: string };

export interface ShopRow {
  id: string;
  name: string;
  slug: string;
  isPublished: boolean;
  createdAt: string;
  staffCount: number;
  owner: { name: string; email: string; lastLoginAt: string | null } | null;
  plan: { id: string; name: string } | null;
  status: Status;
  suspended: boolean;
  end: { kind: EndKind; at: string | null };
  lastPayment: { at: string; status: PaymentStatus; amountMinor: number } | null;
  appointmentsThisMonth: number;
  /** Bu ayki SMS: kotaya sayılan, plan kotası (planı yoksa null), kotaya göre durum */
  sms: { used: number; quota: number | null; level: SmsLevel | null; custom: boolean };
}

/** Hakka göre: %80'e kadar rahat, sonra dolmak üzere, hak dolunca bitti (sunucu hesaplar; liste, dükkân sayfası ve işçi aynı kural) */
export type SmsLevel = 'ok' | 'warn' | 'over';
export type SmsFilter = '' | 'warn' | 'over' | 'attention';

export interface Overview {
  shops: number;
  counts: Record<Status, number>;
  trialEndingSoon: number;
  newPaidThisMonth: number;
  mrrMinor: number;
  revenueThisMonthMinor: number;
  paymentsThisMonth: number;
  revenueLastMonthMinor: number;
}

export interface Plan {
  id: string;
  code: string;
  name: string;
  priceMinor: number;
  currency: string;
  intervalMonths: number;
  maxStaff: number;
  smsQuotaMonthly: number;
  isActive: boolean;
  shops?: number;
}

export interface Payment {
  id: string;
  shopId: string;
  amountMinor: number;
  currency: string;
  status: PaymentStatus;
  provider: string;
  method: Method | null;
  note: string | null;
  invoiceNo: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  paidAt: string | null;
  failureReason: string | null;
  createdAt: string;
  shop?: { id: string; name: string; slug: string };
}

export interface AuditEntry {
  id: string;
  at: string;
  action: string;
  entity: string;
  data: Record<string, unknown> | null;
  actor: { name: string; role: string } | null;
  shop: { id: string; name: string; slug: string } | null;
}

export interface ShopDetail {
  shop: {
    id: string;
    name: string;
    slug: string;
    shortCode: string;
    phone: string | null;
    address: string | null;
    timezone: string;
    isPublished: boolean;
    notifyChannels: string[];
    createdAt: string;
  };
  subscription: {
    id: string | null;
    rawStatus: Status | null;
    status: Status;
    suspended: boolean;
    suspendedAt: string | null;
    end: { kind: EndKind; at: string | null };
    trialEndsAt: string | null;
    currentPeriodStart: string | null;
    currentPeriodEnd: string | null;
    graceEndsAt: string | null;
    plan: Plan | null;
  };
  users: { id: string; name: string; email: string; role: 'OWNER' | 'STAFF'; isActive: boolean; lastLoginAt: string | null }[];
  staff: { id: string; name: string; isActive: boolean }[];
  usage: {
    services: number;
    customers: number;
    appointmentsThisMonth: number;
    appointmentsAll: number;
    upcoming: number;
    last30: { completed: number; noShow: number; canceled: number; total: number };
    sms: SmsUsage;
  };
  payments: Payment[];
  audit: AuditEntry[];
}

export interface SystemStats {
  totals: { shops: number; staff: number; customers: number };
  appointments: {
    last30: number;
    byStatus: Record<string, number>;
    bySource: Record<string, number>;
    noShowRate: number | null;
    daily: { day: string; count: number }[];
  };
  notifications: {
    last30: { status: string; channel: string; count: number }[];
    dueNow: number;
    oldestDueMinutes: number;
    stuck: number;
    failedLast7: number;
    lastSentAt: string | null;
    workerHealthy: boolean;
  };
  audit: AuditEntry[];
}

// ───────────────────────── oturum ─────────────────────────

const KEY = 'randevu:admin';

export function savedSession(): AdminSession | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as AdminSession) : null;
  } catch {
    return null;
  }
}

export function saveSession(s: AdminSession | null) {
  try {
    if (s) sessionStorage.setItem(KEY, JSON.stringify(s));
    else sessionStorage.removeItem(KEY);
  } catch {
    /* gizli sekme vb.: oturum yalnızca bellekte kalır */
  }
}

// ───────────────────────── istekler ─────────────────────────

async function call<T>(method: string, path: string, token: string | null, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store' });
  } catch {
    throw new ApiError(0, 'NETWORK', null);
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const code = data && typeof data === 'object' && 'error' in data ? String((data as { error: unknown }).error) : `HTTP_${res.status}`;
    throw new ApiError(res.status, code, data);
  }
  return data as T;
}

const qs = (o: Record<string, string | number | undefined | null>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

export const adminLogin = (email: string, password: string) => call<LoginStep>('POST', '/admin/auth/login', null, { email, password });
export const adminTotp = (ticket: string, code: string) => call<AdminSession>('POST', '/admin/auth/totp', null, { ticket, code });

/** Oturumlu istekler: belirteç bir kez bağlanır. */
export function adminApi(token: string) {
  const get = <T>(path: string) => call<T>('GET', path, token);
  const send = <T>(method: 'POST' | 'PATCH' | 'PUT', path: string, body?: unknown) => call<T>(method, path, token, body ?? {});
  return {
    me: () => get<{ user: AdminSession['user'] }>('/admin/me'),
    overview: () => get<Overview>('/admin/overview'),
    shops: (p: { q?: string; status?: Status | ''; sms?: SmsFilter } = {}) => get<{ shops: ShopRow[]; smsCounts: { warn: number; over: number } }>(`/admin/shops${qs(p)}`),
    shop: (id: string) => get<ShopDetail>(`/admin/shops/${id}`),
    slugCheck: (p: { slug?: string; name?: string }) => get<{ slug: string; ok: boolean; problem?: string; suggestion?: string }>(`/admin/slug-check${qs(p)}`),
    createShop: (body: {
      name: string;
      slug: string;
      phone?: string | null;
      address?: string | null;
      ownerName: string;
      ownerEmail: string;
      planId?: string | null;
      trialDays: number;
    }) => send<{ shop: { id: string; slug: string; shortCode: string; name: string }; owner: { email: string }; password: string }>('POST', '/admin/shops', body),
    setPublished: (id: string, isPublished: boolean) => send<{ isPublished: boolean }>('PATCH', `/admin/shops/${id}`, { isPublished }),
    /** Aylık SMS hakkı: sayı = bu dükkâna özel, null = planın kotası */
    setSmsQuota: (id: string, quota: number | null) => send<ShopDetail>('PUT', `/admin/shops/${id}/sms-quota`, { quota }),
    subscription: (
      id: string,
      body:
        | { action: 'EXTEND_TRIAL' | 'EXTEND_GRACE'; days: number }
        | { action: 'SUSPEND'; reason: string }
        | { action: 'RESUME' }
        | { action: 'CHANGE_PLAN'; planId: string | null },
    ) => send<ShopDetail>('POST', `/admin/shops/${id}/subscription`, body),
    recordPayment: (
      id: string,
      body: { months: number; amountMinor: number; method: Method; planId?: string | null; paidAt?: string | null; invoiceNo?: string | null; note?: string | null },
    ) => send<{ payment: Payment; detail: ShopDetail }>('POST', `/admin/shops/${id}/payments`, body),
    resetOwnerPassword: (id: string) => send<{ email: string; password: string }>('POST', `/admin/shops/${id}/reset-owner-password`),
    payments: (p: { status?: PaymentStatus | ''; q?: string; from?: string; to?: string }) =>
      get<{ payments: Payment[]; totals: Partial<Record<PaymentStatus, { amountMinor: number; count: number }>> }>(`/admin/payments${qs(p)}`),
    refund: (id: string, reason: string, rollback: boolean) => send<{ payment: Payment; detail: ShopDetail }>('POST', `/admin/payments/${id}/refund`, { reason, rollback }),
    revenue: (months = 12) => get<{ months: { month: string; amountMinor: number; count: number }[] }>(`/admin/revenue?months=${months}`),
    plans: () => get<{ plans: Plan[] }>('/admin/plans'),
    savePlan: (id: string | null, body: Omit<Plan, 'id' | 'currency' | 'shops'>) => (id ? send<Plan>('PATCH', `/admin/plans/${id}`, body) : send<Plan>('POST', '/admin/plans', body)),
    system: () => get<SystemStats>('/admin/system'),
    /** Platform ayarları: müşteriden telefon doğrulama kodu istensin mi */
    settings: () => get<PlatformSettings>('/admin/settings'),
    saveSettings: (body: PlatformSettings) => send<PlatformSettings>('PUT', '/admin/settings', body),
    /** Salon ekranı (TV) görünümü: çözünürlüğe göre profiller ve bağlı TV'lerin bildirdiği boyutlar */
    boardLayout: () => get<BoardLayoutData>('/admin/board-layout'),
    saveBoardLayout: (profiles: BoardProfile[]) => send<{ profiles: BoardProfile[] }>('PUT', '/admin/board-layout', { profiles }),
  };
}

export type AdminApi = ReturnType<typeof adminApi>;

export interface BoardLayoutData {
  profiles: BoardProfile[];
  defaults: BoardProfile[];
  screens: { id: string; name: string; screen: string | null; lastSeenAt: string | null; shopId: string; shopName: string }[];
}

export interface PlatformSettings {
  phoneVerification: boolean;
}

/** Dükkânın bu ayki SMS kullanımı (kotaya sayılan: bildirim SMS'lerinin parçaları + doğrulama kodları). */
export interface SmsUsage {
  month: string;
  quota: number | null;
  /** Hak nereden: 'shop' Süper Admin'in verdiği, 'plan' planın kotası */
  source: 'shop' | 'plan' | null;
  planQuota: number | null;
  /** Bu hızla hakkın biteceği an (bu ay içindeyse) */
  exhaustsAt: string | null;
  used: number;
  level: SmsLevel | null;
  remaining: number | null;
  over: number;
  projected: number | null;
  breakdown: {
    reminders: number;
    confirmations: number;
    cancellations: number;
    notificationParts: number;
    otp: number;
    whatsapp: number;
    push: number;
    savedByPush: number;
    blockedByQuota: number;
  };
  history: { month: string; used: number }[];
}
