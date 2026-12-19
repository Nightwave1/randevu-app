/**
 * Telefon doğrulama kodu. Kodun kendisi saklanmaz, yalnızca özeti (sha256) saklanır.
 * 6 hane, 5 dakika geçerli, her kod için en fazla 5 deneme; aynı numaraya 10 dakikada en fazla 3 kod (SMS ve
 * WhatsApp birlikte sayılır).
 *
 * Kanal: müşteri "WhatsApp" seçtiyse kod WhatsApp'tan gider (Meta'nın kimlik doğrulama şablonu). WhatsApp'a
 * gönderilemezse aynı istekte SMS'le gönderilir. WhatsApp ile giden kod SMS hakkına sayılmaz. Müşteri
 * "Kod gelmedi, SMS ile gönder" derse yeni bir SMS kodu istenir; o ana kadar gönderilen ve süresi dolmamış
 * kodların hepsi geçerlidir (WhatsApp'taki kod geç gelse de işe yarar).
 */
import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import type { MsgChannel } from '../channels';
import type { WhatsAppCodeSender } from '../notify/providers';
import type { TenantDb } from '../tenant';
import { HttpError } from './errors';

const MIN = 60_000;
export const OTP_TTL_MS = 5 * MIN;
const WINDOW_MS = 10 * MIN;
const MAX_PER_WINDOW = 3;
const MAX_ATTEMPTS = 5;

/** SMS sağlayıcısı bu arayüzün arkasına takılır. Geliştirmede kod konsola yazılır. */
export interface SmsSender {
  send(to: string, text: string): Promise<void>;
}

export const consoleSms: SmsSender = {
  async send(to, text) {
    console.log(`[SMS → ${to}] ${text}`);
  },
};

const digest = (shopId: string, phone: string, code: string) => createHash('sha256').update(`${shopId}:${phone}:${code}`).digest();

export async function requestOtp(
  db: TenantDb,
  p: {
    phone: string;
    shopName: string;
    sms: SmsSender;
    /** Kod WhatsApp'tan gitsin (müşterinin seçimi; dükkân WhatsApp'ı açtıysa ve platformda bağlıysa). */
    whatsapp?: WhatsAppCodeSender | null;
    now?: Date;
    log?: (s: string) => void;
  },
): Promise<{ channel: MsgChannel; fallback: boolean }> {
  const now = p.now ?? new Date();
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const wanted: MsgChannel = p.whatsapp ? 'WHATSAPP' : 'SMS';
  const row = await db.run(async (tx) => {
    const recent = await tx.otpCode.count({ where: { phone: p.phone, createdAt: { gt: new Date(+now - WINDOW_MS) } } });
    if (recent >= MAX_PER_WINDOW) throw new HttpError(429, 'TOO_MANY_CODES', { retryAfterSec: WINDOW_MS / 1000 });
    return tx.otpCode.create({
      data: { shopId: db.shopId, phone: p.phone, channel: wanted, codeHash: digest(db.shopId, p.phone, code).toString('hex'), expiresAt: new Date(+now + OTP_TTL_MS) },
      select: { id: true },
    });
  });
  if (p.whatsapp) {
    try {
      await p.whatsapp.sendCode(p.phone, code);
      return { channel: 'WHATSAPP', fallback: false };
    } catch (e) {
      // Numarada WhatsApp yok, şablon onaysız, Meta'ya ulaşılamadı…: müşteri beklemesin, aynı kod SMS'le gitsin.
      // Kod artık SMS'le gittiği için SMS hakkına sayılır.
      (p.log ?? console.warn)(`[doğrulama] WhatsApp'a gönderilemedi (${(e as Error).message}); kod SMS ile gidiyor`);
      await db.run((tx) => tx.otpCode.update({ where: { id: row.id }, data: { channel: 'SMS' } }));
    }
  }
  await p.sms.send(p.phone, `${p.shopName} doğrulama kodun: ${code}. 5 dakika geçerli.`);
  return { channel: 'SMS', fallback: wanted === 'WHATSAPP' };
}

/**
 * Doğruysa kodu (ve bu numaranın bekleyen öteki kodlarını) kullanılmış sayar ve kodun hangi kanaldan gittiğini
 * döner; yanlışsa bekleyen kodların deneme sayısını artırır ve null döner.
 */
export async function verifyOtp(db: TenantDb, p: { phone: string; code: string; now?: Date }): Promise<{ channel: MsgChannel } | null> {
  const now = p.now ?? new Date();
  if (!/^\d{6}$/.test(p.code)) return null;
  return db.run(async (tx) => {
    const active = await tx.otpCode.findMany({
      where: { phone: p.phone, consumedAt: null, expiresAt: { gt: now }, attempts: { lt: MAX_ATTEMPTS } },
      orderBy: { createdAt: 'desc' },
      take: MAX_PER_WINDOW,
    });
    if (active.length === 0) return null;
    const given = digest(db.shopId, p.phone, p.code);
    const hit = active.find((o) => timingSafeEqual(Buffer.from(o.codeHash, 'hex'), given));
    const ids = active.map((o) => o.id);
    if (!hit) {
      await tx.otpCode.updateMany({ where: { id: { in: ids } }, data: { attempts: { increment: 1 } } });
      return null;
    }
    await tx.otpCode.updateMany({ where: { id: { in: ids } }, data: { consumedAt: now } });
    return { channel: hit.channel === 'WHATSAPP' ? 'WHATSAPP' : 'SMS' };
  });
}
