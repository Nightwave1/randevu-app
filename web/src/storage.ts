// Bu cihazda saklananlar: dükkân başına müşteri oturumu, son kullanılan ad ve telefon,
// alınan randevuların yönetim bağlantıları. Tarayıcı depolaması kapalı ya da doluysa sessizce vazgeçilir.

export interface CustomerSession {
  token: string;
  name: string;
  phone: string;
  /** Mesajların geldiği kanal (doğrularken seçilen; eski oturumlarda yok) */
  channel?: 'SMS' | 'WHATSAPP';
}

export interface SavedAppointment {
  manageToken: string;
  slug: string;
  startsAt: string;
}

const PREFIX = 'randevu:';

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown) {
  try {
    if (value === null) localStorage.removeItem(PREFIX + key);
    else localStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    /* depolama kapalı: oturum bu sayfa açıkken bellekte kalır */
  }
}

/** JWT'nin bitiş zamanı geçmiş mi? (İmza sunucuda doğrulanır; burada yalnızca gereksiz istekten kaçınılır.) */
function expired(token: string): boolean {
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))) as { exp?: number };
    return typeof payload.exp === 'number' && payload.exp * 1000 < Date.now() + 60_000;
  } catch {
    return true;
  }
}

export function getSession(shopId: string): CustomerSession | null {
  const s = read<CustomerSession>(`oturum:${shopId}`);
  if (!s || expired(s.token)) return null;
  return s;
}

export function setSession(shopId: string, s: CustomerSession) {
  write(`oturum:${shopId}`, s);
  write('kisi', { name: s.name, phone: s.phone, ...(s.channel ? { channel: s.channel } : {}) });
}

export function clearSession(shopId: string) {
  write(`oturum:${shopId}`, null);
}

/** Başka bir dükkânda da kullanılan son ad, telefon ve mesaj kanalı (formu doldurmak için). */
export function lastPerson(): { name: string; phone: string; channel?: 'SMS' | 'WHATSAPP' } | null {
  return read<{ name: string; phone: string; channel?: 'SMS' | 'WHATSAPP' }>('kisi');
}

export function savedAppointments(slug?: string): SavedAppointment[] {
  const all = read<SavedAppointment[]>('randevular') ?? [];
  return slug ? all.filter((a) => a.slug === slug) : all;
}

export function saveAppointment(a: SavedAppointment) {
  const all = savedAppointments().filter((x) => x.manageToken !== a.manageToken);
  all.push(a);
  all.sort((x, y) => x.startsAt.localeCompare(y.startsAt));
  write('randevular', all.slice(-20));
}

/** SMS'teki kısa bağlantının 22 karakterlik kodu da kabul edilir (aynı UUID'nin base64url hâli). */
function sameToken(saved: string, token: string): boolean {
  if (saved.toLowerCase() === token.toLowerCase()) return true;
  if (!/^[A-Za-z0-9_-]{22}$/.test(token)) return false;
  try {
    const bin = atob(token.replace(/-/g, '+').replace(/_/g, '/') + '==');
    const hex = Array.from(bin, (ch) => ch.charCodeAt(0).toString(16).padStart(2, '0')).join('');
    return saved.replace(/-/g, '').toLowerCase() === hex;
  } catch {
    return false;
  }
}

export function forgetAppointment(manageToken: string) {
  write('randevular', savedAppointments().filter((x) => !sameToken(x.manageToken, manageToken)));
}

export function setLastShop(slug: string, name: string) {
  write('son-dukkan', { slug, name });
}

export function lastShop(): { slug: string; name: string } | null {
  return read<{ slug: string; name: string }>('son-dukkan');
}

export function getFlag(key: string): string | null {
  return read<string>(`bayrak:${key}`);
}

export function setFlag(key: string, value: string | null) {
  write(`bayrak:${key}`, value);
}
