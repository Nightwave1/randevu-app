/**
 * Kimlik doğrulama: şifre özeti (scrypt, Node'un kendi kriptosu) ve oturum belirteçleri (JWT, HS256).
 *
 *  - Berber paneli: { typ: 'staff', sub: userId, shopId, role }, 12 saat
 *  - Müşteri (PWA): { typ: 'customer', sub: customerId, shopId, nv? }, 30 gün. nv: telefon doğrulanmadan
 *    (doğrulama kodu kapalıyken, yalnızca ad ve telefonla) açıldı; kod açılınca bu oturum geçersiz sayılır.
 *  - Süper Admin: { typ: 'admin', sub: userId }, 8 saat; aud = 'admin' (diğer belirteçlerle karışmaz)
 *    Giriş iki adımlıdır: şifreden sonra 10 dakikalık bir "bilet" ({ typ: 'admin-ticket' }) verilir, doğrulama
 *    uygulamasının kodu bu biletle gönderilir. İlk girişte bilet, bağlanacak gizli anahtarı da taşır.
 */
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';

// ───────────────────────── şifre ─────────────────────────

const N = 16384;
const R = 8;
const P = 1;
const KEYLEN = 64;

function scrypt(password: string, salt: Buffer, n: number, r: number, p: number): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scryptCb(password.normalize('NFKC'), salt, KEYLEN, { N: n, r, p, maxmem: 64 * 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

/** "scrypt$N$r$p$tuz$özet" biçiminde saklanır. */
export async function hashPassword(password: string): Promise<string> {
  if (password.length < 8) throw new RangeError('Şifre en az 8 karakter olmalı');
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, N, R, P);
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [n, r, p] = parts.slice(1, 4).map(Number);
  const expected = Buffer.from(parts[5], 'base64');
  const actual = await scrypt(password, Buffer.from(parts[4], 'base64'), n, r, p);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Kullanıcı bulunamadığında da aynı süreyi harcamak için (e-posta var/yok tahminini zorlaştırır). */
export const DUMMY_HASH = 'scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$' + Buffer.alloc(KEYLEN).toString('base64');

// ───────────────────────── belirteç ─────────────────────────

export type Role = 'SUPER_ADMIN' | 'OWNER' | 'STAFF';
export interface StaffClaims {
  typ: 'staff';
  sub: string;
  shopId: string;
  role: Role;
}
export interface CustomerClaims {
  typ: 'customer';
  sub: string;
  shopId: string;
  /** Telefon doğrulanmadan açılan oturum */
  nv?: true;
}
export type Claims = StaffClaims | CustomerClaims;

const ISSUER = 'oleumsrandevu';

export class Tokens {
  private readonly key: Uint8Array;
  /** Yalnızca bu modüldeki Süper Admin belirteçleri için. */
  get secretKey(): Uint8Array {
    return this.key;
  }

  constructor(secret: string) {
    if (secret.length < 32) throw new Error('JWT_SECRET en az 32 karakter olmalı');
    this.key = new TextEncoder().encode(secret);
  }

  sign(claims: Claims, expiresIn: string): Promise<string> {
    const { sub, ...rest } = claims;
    return new SignJWT({ ...rest })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(sub)
      .setIssuer(ISSUER)
      .setIssuedAt()
      .setExpirationTime(expiresIn)
      .sign(this.key);
  }

  /** Geçersiz, süresi dolmuş ya da beklenmeyen biçimdeki belirteç için null döner. */
  async verify(token: string): Promise<Claims | null> {
    try {
      const { payload: p } = await jwtVerify(token, this.key, { issuer: ISSUER, algorithms: ['HS256'] });
      if (p.aud !== undefined || typeof p.sub !== 'string' || typeof p.shopId !== 'string') return null;
      if (p.typ === 'customer') return { typ: 'customer', sub: p.sub, shopId: p.shopId, ...(p.nv === true ? { nv: true as const } : {}) };
      if (p.typ === 'staff' && (p.role === 'OWNER' || p.role === 'STAFF' || p.role === 'SUPER_ADMIN')) {
        return { typ: 'staff', sub: p.sub, shopId: p.shopId, role: p.role };
      }
      return null;
    } catch {
      return null;
    }
  }
}

// ───────────────────────── Süper Admin belirteçleri ─────────────────────────

export type AdminToken = { typ: 'admin'; sub: string } | { typ: 'admin-ticket'; sub: string; enroll?: string };
const ADMIN_AUD = 'admin';

export async function signAdmin(tokens: Tokens, t: AdminToken, expiresIn: string): Promise<string> {
  const { sub, ...rest } = t;
  return new SignJWT({ ...rest })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(sub)
    .setIssuer(ISSUER)
    .setAudience(ADMIN_AUD)
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(tokens.secretKey);
}

export async function verifyAdmin<T extends AdminToken['typ']>(tokens: Tokens, token: string, typ: T): Promise<Extract<AdminToken, { typ: T }> | null> {
  try {
    const { payload: p } = await jwtVerify(token, tokens.secretKey, { issuer: ISSUER, audience: ADMIN_AUD, algorithms: ['HS256'] });
    if (typeof p.sub !== 'string' || p.typ !== typ) return null;
    if (typ === 'admin') return { typ: 'admin', sub: p.sub } as Extract<AdminToken, { typ: T }>;
    const enroll = typeof p.enroll === 'string' ? p.enroll : undefined;
    return { typ: 'admin-ticket', sub: p.sub, ...(enroll ? { enroll } : {}) } as Extract<AdminToken, { typ: T }>;
  } catch {
    return null;
  }
}

export function bearer(header: string | undefined): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1] : null;
}
