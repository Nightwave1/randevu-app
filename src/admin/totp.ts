/**
 * Süper Admin girişinin ikinci adımı: doğrulama uygulaması kodu (TOTP, RFC 6238; HMAC-SHA1, 30 saniye, 6 hane).
 * Google Authenticator, Microsoft Authenticator, 1Password vb. ile çalışır. Dış paket kullanılmaz.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const STEP_SECONDS = 30;
const DIGITS = 6;

export function base32Encode(buf: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) throw new RangeError('Geçersiz base32 karakteri');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** 160 bit rastgele gizli anahtar (base32). */
export function generateSecret(): string {
  return base32Encode(randomBytes(20));
}

export function stepOf(nowMs: number): number {
  return Math.floor(nowMs / 1000 / STEP_SECONDS);
}

/** Bir 30 saniyelik dilimin kodu. digits RFC test vektörleri için değiştirilebilir. */
export function codeAt(secret: string | Buffer, step: number, digits = DIGITS): string {
  const key = typeof secret === 'string' ? base32Decode(secret) : secret;
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', key).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 10 ** digits).padStart(digits, '0');
}

/**
 * Kodu doğrular; telefonun saati biraz kaymış olabileceği için bir önceki ve bir sonraki dilim de kabul edilir.
 * Eşleşen dilimi döner (aynı kodun ikinci kez kullanılmasını engellemek için saklanır), eşleşmezse null.
 */
export function verifyCode(secret: string, code: string, nowMs: number, window = 1): number | null {
  const c = code.replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const now = stepOf(nowMs);
  for (let d = -window; d <= window; d++) {
    const expected = codeAt(secret, now + d);
    if (timingSafeEqual(Buffer.from(expected), Buffer.from(c))) return now + d;
  }
  return null;
}

/** Doğrulama uygulamasının QR kodundan okuduğu adres. */
export function otpauthUrl(secret: string, account: string, issuer = 'oleumsrandevu'): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const q = new URLSearchParams({ secret, issuer, algorithm: 'SHA1', digits: String(DIGITS), period: String(STEP_SECONDS) });
  return `otpauth://totp/${label}?${q.toString()}`;
}
