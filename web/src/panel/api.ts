// Berber paneli API istemcisi. Panel oturumu (12 saat) bu tarayıcıda saklanır.
import { ApiError } from '../api';

export type Role = 'OWNER' | 'STAFF';
export type Kind = 'HOLIDAY' | 'SICK_LEAVE' | 'EMERGENCY' | 'BREAK' | 'OTHER';
export type Policy = 'REJECT' | 'KEEP' | 'CANCEL_AND_NOTIFY';
export type WeekdayState = 'OPEN' | 'CLOSED' | 'INHERIT';

export interface Session {
  token: string;
  user: { id: string; name: string; role: Role; shopId: string };
}

export interface Me {
  user: { id: string; name: string; email: string; role: Role; staffId: string | null; mustChangePassword: boolean };
  shop: { id: string; name: string; slug: string; shortCode: string; timezone: string };
  subscription: { status: 'TRIAL' | 'ACTIVE' | 'PAST_DUE' | 'PASSIVE'; endKind: string; endsAt: string | null; plan: string | null };
  /** Kurulum: müşterinin seçebileceği hizmet sayısı (satışta ve yapan aktif çalışanı olan) */
  setup: { services: number; bookableServices: number; staff: number };
  /** Bu ayki SMS hakkı (Süper Admin'in verdiği ya da planın); quota null ise sınır yok */
  sms: { quota: number | null; used: number; remaining: number | null; level: 'ok' | 'warn' | 'over' | null };
}

export interface CatalogService {
  id: string;
  name: string;
  durationMin: number;
  priceMinor: number;
  isActive: boolean;
  staffIds: string[] | null; // null = herkes
  bookable: boolean;
  appointments: number;
}

export interface CatalogStaff {
  id: string;
  name: string;
  color: string | null;
  isActive: boolean;
  isOwner: boolean;
  account: { email: string; isActive: boolean; lastLoginAt: string | null; temporary: boolean } | null;
  serviceIds: string[];
  appointments: number;
  upcoming: number;
}

export interface Catalog {
  shop: { name: string; slug: string; currency: string };
  plan: { name: string; maxStaff: number } | null;
  activeStaff: number;
  colors: string[];
  services: CatalogService[];
  staff: CatalogStaff[];
}

export interface ServiceInput {
  name: string;
  durationMin: number;
  priceMinor: number;
  isActive: boolean;
  staffIds: string[] | null;
}

export interface StaffInput {
  name: string;
  color: string | null;
  isActive: boolean;
  serviceIds: string[];
  policy?: 'REJECT' | 'CANCEL_AND_NOTIFY';
}

export interface WeekRow {
  weekday: number;
  state: WeekdayState;
  intervals: { startMin: number; endMin: number }[];
}

export interface Block {
  id: string;
  staffId: string | null;
  startsAt: string;
  endsAt: string;
  allDay: boolean;
  kind: Kind;
  reason: string | null;
}

export interface CalAppointment {
  id: string;
  staffId: string;
  startsAt: string;
  endsAt: string;
  status: string;
  serviceName: string;
  customerName: string;
}

export interface CalendarData {
  shop: { name: string; slug: string; timezone: string; today: string };
  now: string;
  days: { date: string; weekday: number; start: string; end: string }[];
  staff: { id: string; name: string; color: string | null }[];
  week: { shop: WeekRow[]; staff: Record<string, WeekRow[]> };
  blocks: Block[];
  upcoming: Block[];
  appointments: CalAppointment[];
}

export interface Conflict {
  id: string;
  startsAt: string;
  endsAt: string;
  staffId: string;
  staffName: string;
  serviceName: string;
  customerName: string;
}

// ───────────────────────── oturum ─────────────────────────

const KEY = 'randevu:panel';

export function savedSession(): Session | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Session;
    const exp = (JSON.parse(atob(s.token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))) as { exp?: number }).exp;
    return exp && exp * 1000 > Date.now() + 60_000 ? s : null;
  } catch {
    return null;
  }
}

export function saveSession(s: Session | null) {
  try {
    if (s) localStorage.setItem(KEY, JSON.stringify(s));
    else localStorage.removeItem(KEY);
  } catch {
    /* depolama kapalı: oturum bu sayfa açıkken sürer */
  }
}

// ───────────────────────── istekler ─────────────────────────

async function call<T>(method: string, path: string, token: string | null, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  // Resim (logo) olduğu gibi gönderilir; geri kalan her şey JSON
  const blob = body instanceof Blob ? body : null;
  if (blob) headers['content-type'] = blob.type;
  else if (body !== undefined) headers['content-type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(path, { method, headers, body: blob ?? (body === undefined ? undefined : JSON.stringify(body)), cache: 'no-store' });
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

export const login = (email: string, password: string) => call<Session>('POST', '/auth/login', null, { email, password });
export const getMe = (token: string) => call<Me>('GET', '/panel/me', token);
export const getCalendar = (token: string, from?: string) => call<CalendarData>('GET', `/panel/calendar?days=7${from ? `&from=${from}` : ''}`, token);

export interface CloseInput {
  date: string;
  endDate?: string;
  startMin?: number;
  endMin?: number;
  staffId: string | null;
  kind: Kind;
  reason?: string;
  policy: Policy;
}
export const closeTime = (token: string, p: CloseInput) => call<{ id: string; canceled: number; kept: number }>('POST', '/panel/time-blocks', token, p);
export const reopenBlock = (token: string, id: string) => call<null>('DELETE', `/panel/time-blocks/${id}`, token);
export const setWeekday = (token: string, weekday: number, p: { isOpen: boolean; staffId: string | null; policy: Policy }) =>
  call<{ weekday: number; isOpen: boolean; canceled: number; kept: number }>('PUT', `/panel/weekdays/${weekday}`, token, p);

/** Dükkânın haftalık açılış / kapanış saatleri (tüm hafta birden); yalnızca dükkân sahibi */
export const saveHours = (token: string, days: { weekday: number; isOpen: boolean; intervals: { startMin: number; endMin: number }[] }[], policy: Policy) =>
  call<{ changed: number; canceled: number; kept: number }>('PUT', '/panel/hours', token, { days, policy });

/** 409 HAS_APPOINTMENTS yanıtındaki çakışan randevular; başka hata ise null */
export function conflictsOf(e: unknown): Conflict[] | null {
  if (e instanceof ApiError && e.code === 'HAS_APPOINTMENTS') return (e.body as { conflicts: Conflict[] }).conflicts;
  return null;
}

export const KIND_LABEL: Record<Kind, string> = {
  BREAK: 'Mola',
  SICK_LEAVE: 'Hastalık',
  HOLIDAY: 'Tatil / izin',
  EMERGENCY: 'Acil durum',
  OTHER: 'Diğer',
};

export const WEEKDAY_NAME = ['Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi', 'Pazar'];

// ───────────────────────── hizmetler, çalışanlar, şifre ─────────────────────────

export const getCatalog = (token: string) => call<Catalog>('GET', '/panel/catalog', token);
export const saveService = (token: string, id: string | null, body: ServiceInput) =>
  id ? call<{ id: string }>('PATCH', `/panel/services/${id}`, token, body) : call<{ id: string }>('POST', '/panel/services', token, body);
export const deleteService = (token: string, id: string) => call<null>('DELETE', `/panel/services/${id}`, token);
export const orderServices = (token: string, ids: string[]) => call<null>('PUT', '/panel/services/order', token, { ids });
export const saveStaff = (token: string, id: string | null, body: StaffInput) =>
  id ? call<{ id: string; canceled: number }>('PATCH', `/panel/staff/${id}`, token, body) : call<{ id: string }>('POST', '/panel/staff', token, body);
export const deleteStaff = (token: string, id: string) => call<null>('DELETE', `/panel/staff/${id}`, token);
export const orderStaff = (token: string, ids: string[]) => call<null>('PUT', '/panel/staff/order', token, { ids });
export const setStaffAccount = (token: string, id: string, email: string) => call<{ email: string; password: string }>('PUT', `/panel/staff/${id}/account`, token, { email });
export const disableStaffAccount = (token: string, id: string) => call<null>('DELETE', `/panel/staff/${id}/account`, token);
export const changePassword = (token: string, currentPassword: string, newPassword: string) =>
  call<null>('POST', '/panel/me/password', token, { currentPassword, newPassword });

/** Panel hataları için metin (müşteri sayfasındakilere ek). */
export function panelErrorText(e: unknown, fallback: (e: unknown) => string): string {
  if (!(e instanceof ApiError)) return fallback(e);
  const b = (e.body ?? {}) as { service?: string; maxStaff?: number; plan?: string };
  switch (e.code) {
    case 'PASSWORD_CHANGE_REQUIRED':
      return 'Devam etmeden önce kendi şifreni belirlemelisin. Sayfayı yenile.';
    case 'WRONG_PASSWORD':
      return 'Şu anki şifren hatalı.';
    case 'WEAK_PASSWORD':
      return 'Yeni şifre en az 8 karakter olmalı.';
    case 'SAME_PASSWORD':
      return 'Yeni şifre eskisiyle aynı olamaz.';
    case 'SERVICE_NAME_TAKEN':
      return 'Bu adda bir hizmet zaten var.';
    case 'SERVICE_IN_USE':
      return 'Bu hizmetle randevu alınmış; silinemez. Satıştan kaldırabilirsin.';
    case 'SERVICE_NEEDS_STAFF':
      return b.service
        ? `"${b.service}" hizmetini yapan başka kimse kalmıyor. Önce hizmeti başka birine ver ya da satıştan kaldır.`
        : 'En az bir çalışan seç ya da "Herkes" yap.';
    case 'STAFF_LIMIT':
      return `${b.plan ?? 'Planın'} en fazla ${b.maxStaff ?? ''} aktif çalışana izin veriyor. Daha fazlası için planını yükselt ya da birini pasife al.`;
    case 'STAFF_IN_USE':
      return 'Bu çalışanın geçmiş randevuları var; silinemez. "Çalışıyor" anahtarını kapatarak pasife alabilirsin.';
    case 'EMAIL_TAKEN':
      return 'Bu e-posta başka bir hesapta kullanılıyor.';
    case 'OWNER_ACCOUNT':
      return 'Dükkân sahibinin girişi buradan değiştirilmez.';
    case 'STAFF_INACTIVE':
      return 'Pasif çalışana panel girişi açılmaz.';
    case 'INVALID_PHONE':
      return 'Telefon numarası geçersiz. Ör. 0532 123 45 67 ya da 0212 555 66 77.';
    case 'INVALID_RULES':
      return 'En erken randevu süresi, en geç süreden kısa olmalı.';
    case 'INVALID_CHANNELS':
      return 'En az bir bildirim kanalı seç.';
    case 'SLUG_TAKEN':
      return 'Bu adres başka bir dükkânda kullanılıyor.';
    case 'INVALID_SLUG':
      return `Adres uygun değil${(e.body as { message?: string } | null)?.message ? `: ${(e.body as { message: string }).message}` : ''}.`;
    case 'ORDER_MISMATCH':
      return 'Liste bu arada değişti; sayfayı yenileyip tekrar dene.';
    case 'UNKNOWN_STAFF':
    case 'UNKNOWN_SERVICE':
      return 'Seçilenlerden biri artık yok; sayfayı yenileyip tekrar dene.';
    case 'FORBIDDEN':
      return 'Bunu yalnızca dükkân sahibi yapabilir.';
    case 'NOT_FOUND':
      return 'Kayıt bulunamadı; sayfayı yenile.';
    case 'LOGO_UNSUPPORTED':
    case 'FST_ERR_CTP_INVALID_MEDIA_TYPE':
      return 'Bu dosya kullanılamıyor. PNG, JPG ya da WebP bir resim seç.';
    case 'LOGO_TOO_LARGE':
    case 'FST_ERR_CTP_BODY_TOO_LARGE':
      return 'Resim çok büyük. Daha küçük bir resim seç.';
    case 'LOGO_DIMENSIONS':
      return 'Resim çok küçük ya da çok büyük (16 ile 2048 piksel arası olmalı).';
    case 'MAPS_LINK_INVALID':
      return 'Bu bir Google Haritalar bağlantısı değil. Google Haritalar\'da dükkânını aç, Paylaş > Bağlantıyı kopyala ile aldığın bağlantıyı yapıştır.';
    case 'LOCATION_NOT_FOUND':
      return 'Bu bağlantıda konum bulunamadı. Google Haritalar\'da dükkânın üzerine basılı tut (bilgisayarda sağ tıkla), çıkan koordinatları (ör. 41.0082, 28.9784) kopyalayıp yapıştır.';
    case 'MAPS_LINK_UNREACHABLE':
      return 'Kısa bağlantı açılamadı. Bağlantıyı tarayıcıda açıp adres çubuğundaki uzun bağlantıyı ya da koordinatları yapıştır.';
    case 'INVALID_LOCATION':
      return 'Konum geçersiz.';
    case 'TOO_MANY_REQUESTS':
      return 'Çok sık denendi. Bir dakika sonra tekrar dene.';
    default:
      return fallback(e);
  }
}

// ───────────────────────── dükkân ayarları ─────────────────────────

export type NotifyChannel = 'SMS' | 'WHATSAPP';

export interface Settings {
  shop: {
    id: string;
    name: string;
    slug: string;
    shortCode: string;
    phone: string | null;
    address: string | null;
    logoUrl: string | null;
    latitude: number | null;
    longitude: number | null;
    mapsUrl: string | null;
    timezone: string;
    currency: string;
    isPublished: boolean;
    bookingLeadMin: number;
    bookingHorizonDays: number;
    slotStepMin: number;
    notifyChannels: NotifyChannel[];
    pushOnlyReminder1h: boolean;
  };
  aliases: string[];
  publicUrl: string | null;
  channels: Record<NotifyChannel | 'WEB_PUSH', { available: boolean; live: boolean }>;
  preview: { kind: 'CONFIRMATION' | 'REMINDER_24H'; text: string; smsParts: number }[];
  /** Ücretsiz bildirim (Web Push): açan müşteri sayısı ve 1 saat önceki bildirimin örneği */
  push: { customers: number; smsSavedLast30: number; preview: { title: string; body: string } };
  /** Mesajlarını WhatsApp'tan / SMS'ten almayı seçen müşteri sayısı */
  choices: { whatsapp: number; sms: number };
}

export interface SettingsPatch {
  name?: string;
  phone?: string | null;
  address?: string | null;
  bookingLeadMin?: number;
  bookingHorizonDays?: number;
  slotStepMin?: number;
  notifyChannels?: NotifyChannel[];
  pushOnlyReminder1h?: boolean;
  location?: { latitude: number; longitude: number; mapsUrl: string | null } | null;
}

export interface ResolvedLocation {
  latitude: number;
  longitude: number;
  mapsUrl: string | null;
  name: string | null;
}

export const uploadLogo = (token: string, image: Blob) => call<Settings>('PUT', '/panel/settings/logo', token, image);
export const deleteLogo = (token: string) => call<Settings>('DELETE', '/panel/settings/logo', token);
export const resolveLocation = (token: string, input: string) => call<ResolvedLocation>('POST', '/panel/settings/location/resolve', token, { input });

export const getSettings = (token: string) => call<Settings>('GET', '/panel/settings', token);
export const updateSettings = (token: string, patch: SettingsPatch) => call<Settings>('PATCH', '/panel/settings', token, patch);
export const checkSlug = (token: string, slug: string) =>
  call<{ slug: string; ok: boolean; problem?: string; suggestion?: string; current?: boolean; ownAlias?: boolean }>('GET', `/panel/settings/slug-check?slug=${encodeURIComponent(slug)}`, token);
export const changeSlug = (token: string, slug: string) => call<Settings>('PUT', '/panel/settings/slug', token, { slug });
