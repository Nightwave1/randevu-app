/**
 * Mesaj sağlayıcıları. İşçi yalnızca bu arayüzü bilir; sağlayıcı .env'den seçilir:
 *
 *   SMS_PROVIDER=console   geliştirme: mesaj işçinin penceresine yazılır (varsayılan)
 *   SMS_PROVIDER=netgsm    Netgsm REST v2  (NETGSM_USERCODE, NETGSM_PASSWORD, NETGSM_HEADER)
 *   WHATSAPP_PROVIDER=none | console | cloud   WhatsApp Cloud API (WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID)
 *   WHATSAPP_CODE_TEMPLATE=randevu_kod         WhatsApp'tan giden doğrulama kodunun şablonu (Meta: Kimlik doğrulama)
 *
 * Hata sınıfları: kalıcı (bu numaraya bu kanaldan gönderilemez → sıradaki kanala geçilir ya da vazgeçilir)
 * ve geçici (ağ, sağlayıcı sistem hatası, hız sınırı → artan aralıklarla yeniden denenir).
 */
import { HttpError } from '../api/errors';
import type { SmsSender } from '../api/otp';

export type ChannelName = 'SMS' | 'WHATSAPP';

export interface Outgoing {
  /** E.164: +905XXXXXXXXX */
  to: string;
  text: string;
  whatsapp: { template: string; params: Record<string, string> };
}

export interface Provider {
  readonly channel: ChannelName;
  readonly name: string;
  send(m: Outgoing): Promise<{ providerRef: string | null }>;
}

/** Müşteri "Kod WhatsApp'tan gelsin" dediyse doğrulama kodu bununla gider (API süreci). */
export interface WhatsAppCodeSender {
  readonly name: string;
  sendCode(to: string, code: string): Promise<{ providerRef: string | null }>;
}

export class SendError extends Error {
  readonly code: string;
  readonly permanent: boolean;
  constructor(code: string, message: string, permanent: boolean) {
    super(message);
    this.code = code;
    this.permanent = permanent;
  }
}

type FetchFn = typeof fetch;
const TIMEOUT_MS = 15_000;

async function post(fetchFn: FetchFn, url: string, headers: Record<string, string>, body: unknown): Promise<{ status: number; json: unknown }> {
  let res: Response;
  try {
    res = await fetchFn(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw new SendError('NETWORK', `Sağlayıcıya ulaşılamadı: ${(e as Error).message}`, false);
  }
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text.slice(0, 200) };
  }
  return { status: res.status, json };
}

// ───────────────────────── geliştirme: pencereye yaz ─────────────────────────

export class ConsoleSms implements Provider {
  readonly channel = 'SMS' as const;
  readonly name = 'konsol';
  private readonly log: (s: string) => void;
  constructor(log: (s: string) => void = console.log) {
    this.log = log;
  }
  async send(m: Outgoing) {
    this.log(`[SMS → ${m.to}] ${m.text}`);
    return { providerRef: null };
  }
}

export class ConsoleWhatsApp implements Provider, WhatsAppCodeSender {
  readonly channel = 'WHATSAPP' as const;
  readonly name = 'konsol';
  private readonly log: (s: string) => void;
  constructor(log: (s: string) => void = console.log) {
    this.log = log;
  }
  async send(m: Outgoing) {
    this.log(`[WhatsApp → ${m.to}] ${m.whatsapp.template} ${JSON.stringify(m.whatsapp.params)}`);
    return { providerRef: null };
  }
  async sendCode(to: string, code: string) {
    this.log(`[WhatsApp → ${to}] doğrulama kodu: ${code}`);
    return { providerRef: null };
  }
}

// ───────────────────────── Netgsm (SMS) ─────────────────────────

/** Netgsm sonuç kodları. "00" başarılı. Kalıcı: mesaj metni (20), İYS engeli (50, 51), parametre (70). */
const NETGSM_PERMANENT = new Set(['20', '50', '51', '70']);
const NETGSM_TEXT: Record<string, string> = {
  '20': 'mesaj metni hatalı ya da çok uzun',
  '30': 'kullanıcı adı / şifre hatalı ya da API erişimi kapalı (IP kısıtı?)',
  '40': 'SMS başlığı (msgheader) tanımlı değil',
  '41': 'SMS başlığı tanımlı değil',
  '50': 'İYS kontrollü gönderim yapılamadı',
  '51': 'İYS kontrollü gönderim yapılamadı',
  '70': 'eksik ya da hatalı parametre',
  '80': 'gönderim sınırı aşıldı',
  '85': 'aynı numaraya kısa sürede tekrar gönderim sınırı',
  '100': 'Netgsm sistem hatası',
};

export class NetgsmSms implements Provider {
  readonly channel = 'SMS' as const;
  readonly name = 'netgsm';
  private readonly cfg: { usercode: string; password: string; header: string; url: string; appname?: string; fetch: FetchFn };
  constructor(cfg: { usercode: string; password: string; header: string; url?: string; appname?: string; fetch?: FetchFn }) {
    this.cfg = { url: 'https://api.netgsm.com.tr/sms/rest/v2/send', fetch: globalThis.fetch, ...cfg };
  }
  async send(m: Outgoing) {
    const no = m.to.replace(/^\+90/, ''); // yurt içi: 5XXXXXXXXX
    const auth = Buffer.from(`${this.cfg.usercode}:${this.cfg.password}`).toString('base64');
    const { status, json } = await post(this.cfg.fetch, this.cfg.url, { authorization: `Basic ${auth}` }, {
      msgheader: this.cfg.header,
      messages: [{ msg: m.text, no }],
      encoding: 'TR', // Türkçe karakterler
      iysfilter: '0', // bilgilendirme (randevu) mesajı: ticari değil, İYS onayı gerekmez
      ...(this.cfg.appname ? { appname: this.cfg.appname } : {}),
    });
    const body = (json ?? {}) as { code?: string | number; jobid?: string | number; description?: string };
    const code = body.code === undefined ? '' : String(body.code).padStart(2, '0');
    if (status < 300 && code === '00') return { providerRef: body.jobid === undefined ? null : String(body.jobid) };
    if (status >= 500) throw new SendError(`HTTP_${status}`, `Netgsm ${status}`, false);
    if (!code) throw new SendError(`HTTP_${status}`, `Netgsm beklenmeyen yanıt (${status})`, false);
    throw new SendError(`NETGSM_${code}`, `Netgsm ${code}: ${NETGSM_TEXT[code] ?? body.description ?? 'bilinmeyen hata'}`, NETGSM_PERMANENT.has(code));
  }
}

// ───────────────────────── WhatsApp Cloud API ─────────────────────────

/** Geçici (yeniden denenir): hız sınırları ve Meta tarafındaki genel hatalar. Gerisi kalıcı → SMS'e geçilir. */
const WA_TRANSIENT = new Set([1, 2, 4, 17, 341, 80007, 130429, 131000, 131016, 131048, 131056, 133004]);

export class WhatsAppCloud implements Provider, WhatsAppCodeSender {
  readonly channel = 'WHATSAPP' as const;
  readonly name = 'whatsapp-cloud';
  private readonly cfg: { token: string; phoneNumberId: string; version: string; language: string; codeTemplate: string; fetch: FetchFn };
  constructor(cfg: { token: string; phoneNumberId: string; version?: string; language?: string; codeTemplate?: string; fetch?: FetchFn }) {
    this.cfg = { version: 'v23.0', language: 'tr', codeTemplate: 'randevu_kod', fetch: globalThis.fetch, ...cfg };
  }
  async send(m: Outgoing) {
    return this.template(m.to, {
      name: m.whatsapp.template,
      components: [
        {
          type: 'body',
          parameters: Object.entries(m.whatsapp.params).map(([name, text]) => ({ type: 'text', parameter_name: name, text })),
        },
      ],
    });
  }
  /**
   * Doğrulama kodu: Meta'nın "Kimlik doğrulama" şablonu ("Kodu kopyala" düğmeli). Metni Meta belirler
   * ("123456 doğrulama kodunuzdur."); kod hem gövdeye hem düğmeye (sıralı parametre) verilir.
   */
  async sendCode(to: string, code: string) {
    return this.template(to, {
      name: this.cfg.codeTemplate,
      components: [
        { type: 'body', parameters: [{ type: 'text', text: code }] },
        { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] },
      ],
    });
  }
  private async template(to: string, t: { name: string; components: unknown[] }) {
    const url = `https://graph.facebook.com/${this.cfg.version}/${this.cfg.phoneNumberId}/messages`;
    const { status, json } = await post(this.cfg.fetch, url, { authorization: `Bearer ${this.cfg.token}` }, {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: to.replace(/^\+/, ''),
      type: 'template',
      template: { name: t.name, language: { code: this.cfg.language }, components: t.components },
    });
    const body = (json ?? {}) as { messages?: { id?: string }[]; error?: { code?: number; message?: string; error_subcode?: number } };
    if (status < 300 && body.messages?.[0]?.id) return { providerRef: body.messages[0].id };
    const code = body.error?.code;
    if (status >= 500 || (code !== undefined && WA_TRANSIENT.has(code))) {
      throw new SendError(`WA_${code ?? status}`, `WhatsApp ${code ?? status}: ${body.error?.message ?? 'geçici hata'}`, false);
    }
    throw new SendError(`WA_${code ?? status}`, `WhatsApp ${code ?? status}: ${body.error?.message ?? 'gönderilemedi'}`, true);
  }
}

// ───────────────────────── .env'den kurulum ─────────────────────────

type Env = Record<string, string | undefined>;

function required(env: Env, names: string[], forWhat: string) {
  const missing = names.filter((n) => !env[n]);
  if (missing.length) throw new Error(`${forWhat} için .env'de eksik: ${missing.join(', ')}`);
}

export function providersFromEnv(env: Env, log: (s: string) => void = console.log): Partial<Record<ChannelName, Provider>> {
  const out: Partial<Record<ChannelName, Provider>> = {};
  const sms = (env.SMS_PROVIDER ?? 'console').toLowerCase();
  if (sms === 'netgsm') {
    required(env, ['NETGSM_USERCODE', 'NETGSM_PASSWORD', 'NETGSM_HEADER'], 'Netgsm');
    out.SMS = new NetgsmSms({ usercode: env.NETGSM_USERCODE!, password: env.NETGSM_PASSWORD!, header: env.NETGSM_HEADER!, url: env.NETGSM_URL || undefined, appname: env.NETGSM_APPNAME || undefined });
  } else if (sms === 'console') {
    out.SMS = new ConsoleSms(log);
  } else if (sms !== 'none') {
    throw new Error(`SMS_PROVIDER tanınmadı: ${sms} (console | netgsm | none)`);
  }
  const wa = (env.WHATSAPP_PROVIDER ?? 'none').toLowerCase();
  if (wa === 'cloud') {
    required(env, ['WHATSAPP_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID'], 'WhatsApp');
    out.WHATSAPP = new WhatsAppCloud({
      token: env.WHATSAPP_TOKEN!,
      phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID!,
      version: env.WHATSAPP_API_VERSION || undefined,
      codeTemplate: env.WHATSAPP_CODE_TEMPLATE || undefined,
    });
  } else if (wa === 'console') {
    out.WHATSAPP = new ConsoleWhatsApp(log);
  } else if (wa !== 'none') {
    throw new Error(`WHATSAPP_PROVIDER tanınmadı: ${wa} (none | console | cloud)`);
  }
  return out;
}

/** Müşteri doğrulama kodu (API) aynı SMS sağlayıcısından gider. */
export function smsSenderFromEnv(env: Env, log: (s: string) => void = console.log): SmsSender {
  const p = providersFromEnv({ ...env, WHATSAPP_PROVIDER: 'none' }, log).SMS;
  // SMS_PROVIDER=none: API yine açılır (müşteri doğrulama kodu varsayılan olarak kapalıdır). Süper Admin kodu açarsa
  // ve SMS bağlı değilse müşteri 503 SMS_UNAVAILABLE görür; WhatsApp bağlıysa kod oradan gitmeyi dener.
  if (!p) {
    return {
      async send() {
        log('[doğrulama] kod gönderilemedi: SMS bağlı değil (SMS_PROVIDER=none). Süper Admin → Sistem → müşteri doğrulama kodunu kapatın ya da Netgsm bilgilerini girin.');
        throw new HttpError(503, 'SMS_UNAVAILABLE');
      },
    };
  }
  return {
    async send(to, text) {
      await p.send({ to, text, whatsapp: { template: '', params: {} } });
    },
  };
}

/** Doğrulama kodunu WhatsApp'tan gönderen (API). Platformda WhatsApp bağlı değilse null: müşteriye seçenek gösterilmez. */
export function whatsappCodeSenderFromEnv(env: Env, log: (s: string) => void = console.log): WhatsAppCodeSender | null {
  const p = providersFromEnv({ ...env, SMS_PROVIDER: 'none' }, log).WHATSAPP;
  return p && 'sendCode' in p ? (p as Provider & WhatsAppCodeSender) : null;
}
