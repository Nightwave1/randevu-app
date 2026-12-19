/**
 * SMS'teki "randevunu gör / iptal et" bağlantısı kısa olsun: randevunun manageToken'ı (UUID, 36 karakter)
 * aynı 16 baytın base64url hâliyle 22 karaktere iner. Her SMS parçası para; bağlantı 14 karakter kısalır.
 *   https://oleumsrandevu.app/r/3q2-7wEJTEuQ1u9xQkF1Bw
 * API iki biçimi de kabul eder.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function shortToken(uuid: string): string {
  if (!UUID.test(uuid)) throw new RangeError('UUID bekleniyordu');
  return Buffer.from(uuid.replace(/-/g, ''), 'hex').toString('base64url');
}

/** Kısa ya da uzun biçimden UUID; tanınmazsa null. */
export function expandToken(token: string): string | null {
  if (UUID.test(token)) return token.toLowerCase();
  if (!/^[A-Za-z0-9_-]{22}$/.test(token)) return null;
  const hex = Buffer.from(token, 'base64url').toString('hex');
  if (hex.length !== 32) return null;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
