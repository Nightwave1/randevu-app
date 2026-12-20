// API istemcisi. Bütün istekler aynı adrese gider (/public/...); geliştirmede Vite, canlıda ters vekil API'ye aktarır.

export interface Service {
  id: string;
  name: string;
  durationMin: number;
  priceMinor: number;
}

export interface StaffMember {
  id: string;
  name: string;
  color: string | null;
  serviceIds: string[];
}

export interface ShopLocation {
  latitude: number;
  longitude: number;
  /** Berberin verdiği Google Haritalar bağlantısı (dükkânın Google'daki sayfası) */
  mapsUrl: string | null;
}

export interface Shop {
  id: string;
  slug: string;
  name: string;
  phone: string | null;
  address: string | null;
  logoUrl: string | null;
  /** Haritadaki yer (Google Haritalar); yoksa adresle aranır */
  location: ShopLocation | null;
  timezone: string;
  currency: string;
  today: string;
  slotStepMin: number;
  bookingHorizonDays: number;
  bookingOpen: boolean;
  /** Bildirim (Web Push) için sunucunun açık anahtarı; null ise "Bildirimleri aç" gösterilmez */
  pushKey: string | null;
  /** Dükkân, bildirimi açık müşteriye 1 saat önceki hatırlatmayı yalnızca bildirimle gönderiyor */
  pushOnly1h: boolean;
  /** Müşteri kodu ve mesajları WhatsApp'tan almayı seçebilir (dükkân açtı, platformda bağlı) */
  whatsapp: boolean;
  /** Telefon doğrulama kodu isteniyor mu (Süper Admin); kapalıyken ad ve telefon yeter */
  verification: boolean;
  services: Service[];
  staff: StaffMember[];
}

export type DayStatus = 'OPEN' | 'FULL' | 'CLOSED';

export interface DayInfo {
  date: string;
  status: DayStatus;
  slots: number;
}

export interface Booked {
  id: string;
  status: string;
  startsAt: string;
  endsAt: string;
  staffId: string;
  serviceName: string;
  priceMinor: number;
  manageToken: string;
  /** Onay ve hatırlatmalar nereden gelecek */
  notifyChannel: MsgChannel;
}

/** Müşteriye giden mesajın kanalı */
export type MsgChannel = 'SMS' | 'WHATSAPP';

export type AppointmentStatus = 'BOOKED' | 'CHECKED_IN' | 'IN_PROGRESS' | 'COMPLETED' | 'NO_SHOW' | 'CANCELED';

export interface ManagedAppointment {
  id: string;
  status: AppointmentStatus;
  startsAt: string;
  endsAt: string;
  serviceName: string;
  priceMinor: number;
  staffName: string;
  shop: { name: string; slug: string; timezone: string; currency: string; phone: string | null; address: string | null; logoUrl: string | null; location: ShopLocation | null };
  cancellable: boolean;
  pushKey: string | null;
  pushOnly1h: boolean;
  /** Mesajlar şu an nereden geliyor; whatsapp: müşteri WhatsApp / SMS arasında değiştirebilir */
  messages: { channel: MsgChannel; whatsapp: boolean };
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly body: unknown;
  constructor(status: number, code: string, body: unknown) {
    super(code);
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

async function call<T>(method: 'GET' | 'POST', path: string, opts: { body?: unknown; token?: string | null } = {}): Promise<{ data: T; url: string }> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  let res: Response;
  try {
    res = await fetch(path, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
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
  return { data: data as T, url: res.url };
}

const q = (params: Record<string, string | number | null | undefined>) => {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== '') s.set(k, String(v));
  return s.toString();
};
const enc = encodeURIComponent;

/** Dükkân bilgisi. Eski bir adresle gelindiyse API yönlendirir; güncel slug da döner. */
export async function getShop(slug: string): Promise<Shop> {
  const { data } = await call<Shop>('GET', `/public/shops/${enc(slug)}`);
  return data;
}

export async function getDays(slug: string, p: { from: string; count: number; serviceId: string; staffId: string | null }) {
  const { data } = await call<{ bookingOpen: boolean; days: DayInfo[] }>('GET', `/public/shops/${enc(slug)}/days?${q(p)}`);
  return data;
}

export async function getSlots(slug: string, p: { date: string; serviceId: string; staffId: string | null }) {
  const { data } = await call<{ bookingOpen: boolean; scheduleVersion: number; slots: string[] }>('GET', `/public/shops/${enc(slug)}/slots?${q(p)}`);
  return data;
}

/** Doğrulama kodu kapalıyken: ad ve telefonla müşteri oturumu (kod gönderilmez). */
export async function startSession(slug: string, p: { name: string; phone: string; channel?: MsgChannel }) {
  const { data } = await call<{ token: string; customer: { id: string; name: string; phone: string; notifyChannel: MsgChannel } }>(
    'POST',
    `/public/shops/${enc(slug)}/customer`,
    { body: p },
  );
  return data;
}

/** Kod gönder. channel: müşterinin seçimi; WhatsApp'a gidemezse sunucu SMS'le gönderir (fallback: true). */
export async function requestCode(slug: string, phone: string, channel: MsgChannel = 'SMS') {
  const { data } = await call<{ sent: boolean; phone: string; channel: MsgChannel; fallback: boolean; expiresInSec: number }>(
    'POST',
    `/public/shops/${enc(slug)}/otp`,
    { body: { phone, channel } },
  );
  return data;
}

export async function verifyCode(slug: string, p: { phone: string; code: string; name?: string }) {
  const { data } = await call<{ token: string; customer: { id: string; name: string; phone: string; notifyChannel: MsgChannel } }>(
    'POST',
    `/public/shops/${enc(slug)}/otp/verify`,
    { body: p },
  );
  return data;
}

export async function book(
  slug: string,
  token: string,
  p: { serviceId: string; staffId: string | null; startsAt: string; note?: string; notifyChannel?: MsgChannel },
) {
  const body: Record<string, string> = { serviceId: p.serviceId, startsAt: p.startsAt };
  if (p.staffId) body.staffId = p.staffId;
  if (p.note) body.note = p.note;
  if (p.notifyChannel) body.notifyChannel = p.notifyChannel;
  const { data } = await call<Booked>('POST', `/public/shops/${enc(slug)}/appointments`, { body, token });
  return data;
}

export async function getAppointment(manageToken: string) {
  const { data } = await call<ManagedAppointment>('GET', `/public/appointments/${enc(manageToken)}`);
  return data;
}

/** Mesajlar WhatsApp'tan mı SMS'ten mi gelsin (müşterinin bu dükkândaki bütün randevuları) */
export async function setMessageChannel(manageToken: string, channel: MsgChannel) {
  const { data } = await call<{ channel: MsgChannel }>('POST', `/public/appointments/${enc(manageToken)}/channel`, { body: { channel } });
  return data;
}

export async function cancelAppointment(manageToken: string) {
  const { data } = await call<{ status: AppointmentStatus }>('POST', `/public/appointments/${enc(manageToken)}/cancel`);
  return data;
}

export async function resolveQr(code: string) {
  const { data } = await call<{ slug: string }>('GET', `/public/q/${enc(code)}`);
  return data.slug;
}

/** Kullanıcıya gösterilecek Türkçe hata metni. */
export function errorText(e: unknown): string {
  if (!(e instanceof ApiError)) return 'Beklenmeyen bir hata oldu. Sayfayı yenileyip tekrar dene.';
  switch (e.code) {
    case 'NETWORK':
      return 'Bağlantı kurulamadı. İnternetini kontrol edip tekrar dene.';
    case 'SHOP_NOT_FOUND':
      return 'Bu bağlantıda bir berber bulunamadı.';
    case 'TOO_MANY_CODES':
      return 'Bu numaraya kısa sürede çok fazla kod gönderildi. Birkaç dakika sonra tekrar dene.';
    case 'INVALID_CODE':
      return 'Kod hatalı ya da süresi dolmuş.';
    case 'SMS_UNAVAILABLE':
      return 'Doğrulama kodu şu anda gönderilemiyor. Lütfen dükkânı arayarak randevu al.';
    case 'NAME_REQUIRED':
      return 'Adını yazman gerekiyor.';
    case 'SLOT_UNAVAILABLE':
      return 'Bu saat az önce doldu. Lütfen başka bir saat seç.';
    case 'BOOKING_CLOSED':
      return 'Bu dükkân şu anda online randevu almıyor.';
    case 'NOT_CANCELLABLE':
      return 'Bu randevu artık iptal edilemiyor.';
    case 'NOT_FOUND':
      return 'Randevu bulunamadı.';
    case 'TOO_MANY_BOOKINGS':
      return 'Bu numarayla aynı anda en fazla 3 bekleyen randevu alınabilir. Birini iptal edip yeniden dene.';
    case 'TOO_MANY_ATTEMPTS':
      return 'Çok fazla deneme yapıldı. Biraz sonra yeniden dene.';
    case 'WHATSAPP_OFF':
      return 'Bu dükkân şu anda mesajları yalnızca SMS ile gönderiyor.';
    case 'PUSH_DISABLED':
      return 'Bildirimler şu anda kullanılamıyor; hatırlatma SMS ile gelecek.';
    case 'PUSH_HOST_NOT_ALLOWED':
    case 'INVALID_SUBSCRIPTION':
      return 'Bu tarayıcının bildirim servisi desteklenmiyor; hatırlatma SMS ile gelecek.';
    case 'VALIDATION':
      return 'Girdiğin bilgileri kontrol et.';
    default:
      return e.status >= 500 ? 'Sunucuda bir sorun oldu. Biraz sonra tekrar dene.' : 'İşlem tamamlanamadı. Tekrar dene.';
  }
}

// ───────────────────────── bildirim (Web Push) ─────────────────────────
// Müşteri randevusunun bağlantısıyla (manageToken) tanınır; bu cihaz o müşterinin bütün randevularında bildirim alır.

export async function pushStatus(manageToken: string, endpoint: string) {
  const { data } = await call<{ available: boolean; enabled: boolean }>('GET', `/public/appointments/${enc(manageToken)}/push?${q({ endpoint })}`);
  return data;
}

export async function pushOn(manageToken: string, sub: { endpoint: string; keys: { p256dh: string; auth: string } }) {
  const { data } = await call<{ enabled: true; reminders: number }>('POST', `/public/appointments/${enc(manageToken)}/push`, { body: sub });
  return data;
}

export async function pushOff(manageToken: string, endpoint: string) {
  const { data } = await call<{ enabled: false }>('POST', `/public/appointments/${enc(manageToken)}/push/off`, { body: { endpoint } });
  return data;
}
