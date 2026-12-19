/**
 * Bildirim işçisi: kuyruktaki (NotificationJob) zamanı gelmiş işleri alır, randevunun bugünkü durumuna
 * göre gönderir ya da atlar.
 *
 * Güvenlik ve dayanıklılık:
 *  - İş alma tek SQL'de: FOR UPDATE SKIP LOCKED + status='SENDING'. Birden çok işçi aynı işi alamaz.
 *  - İşçi gönderim ortasında çökerse iş SENDING'de kalır; 5 dakika sonra yeniden kuyruğa döner.
 *    (Sağlayıcı mesajı kabul ettiyse ama işçi kayıt edemeden çöktüyse müşteri aynı mesajı iki kez
 *    alabilir: "en az bir kez" teslim. "Hiç gitmedi"den iyidir.)
 *  - Geçici hatalarda 1, 5, 15, 60 dakika arayla yeniden denenir; 5 denemeden sonra FAILED.
 *  - Kalıcı hatada (ör. numara WhatsApp'ta yok) dükkânın sıradaki kanalına (SMS) geçilir.
 *  - WEB_PUSH işleri SMS'in yanında ayrıca gelir: müşterinin bildirimi açtığı her cihaza şifreli gönderilir.
 *  - Dükkânın aylık SMS hakkı varsa (src/sms-quota.ts) SMS göndermeden önce haktan düşülür; hak yetmiyorsa
 *    SMS gitmez (SKIPPED, SMS_QUOTA). Düşüm dükkân başına kilitle yapılır: aynı anda giden mesajlar hakkı aşamaz.
 *  - Dükkân "1 saat önceki hatırlatma yalnızca bildirimle" dediyse (pushOnlyReminder1h): o hatırlatmanın SMS'i,
 *    aynı randevunun bildirimi gönderildiyse atlanır (PUSH_SENT). Bildirim hâlâ sıradaysa SMS kısa süre bekler;
 *    bildirim gidemediyse ya da hatırlatma saatinden 10 dakika geçtiyse SMS yine gider.
 *    Push sunucusu "abonelik bitti" derse (404/410) cihaz silinir; push başka kanala düşmez (SMS zaten gidiyor).
 *  - Bütün dükkânlar için çalıştığından sistem istemcisini (RLS'i atlayan) kullanır.
 */
import type { PrismaClient } from '../../generated/prisma/client';
import { decide } from './decide';
import type { ApptState } from './decide';
import type { ChannelName, Provider } from './providers';
import { SendError } from './providers';
import { shortToken } from './shortlink';
import { render, renderPush, smsParts } from './templates';
import type { PushOptions, PushSender } from './push';
import { shopSmsQuota, smsUsedForShop } from '../sms-quota';
import type { NotifyKind } from './templates';

const MIN = 60_000;
export const BACKOFF_MIN = [1, 5, 15, 60];
export const MAX_ATTEMPTS = 5;
export const STALE_AFTER_MS = 5 * MIN;
/** 1 saat önceki SMS, bildirim işi sonuçlanana kadar bu aralıkla bekler; en çok hatırlatma saatinden bu kadar dakika sonra gider */
export const PUSH_WAIT_MS = 30_000;
export const PUSH_WAIT_MAX_MIN = 10;

export interface WorkerOptions {
  db: PrismaClient;
  providers: Partial<Record<ChannelName, Provider>>;
  /** Web Push (VAPID anahtarları varsa). Yoksa WEB_PUSH işleri atlanır. */
  push?: PushSender | null;
  /** Mesajdaki bağlantıların kökü: https://oleumsrandevu.app */
  publicUrl: string;
  now?: () => Date;
  log?: (s: string) => void;
  batchSize?: number;
  concurrency?: number;
  intervalMs?: number;
}

export interface TickResult {
  claimed: number;
  sent: number;
  skipped: number;
  deferred: number;
  retried: number;
  failed: number;
  recovered: number;
}

const maskPhone = (p: string) => p.replace(/^(\+\d{2}\d{3})\d+(\d{2})$/, '$1*****$2');

export class NotificationWorker {
  private readonly o: Required<Omit<WorkerOptions, 'now' | 'log' | 'push'>> & { now: () => Date; log: (s: string) => void; push: PushSender | null };
  private running = false;
  private wake: (() => void) | null = null;
  private loop: Promise<void> | null = null;

  constructor(o: WorkerOptions) {
    this.o = {
      batchSize: 50,
      concurrency: 4,
      intervalMs: 5_000,
      now: () => new Date(),
      log: (s) => console.log(s),
      ...o,
      push: o.push ?? null,
      publicUrl: o.publicUrl.replace(/\/+$/, ''),
    };
  }

  /** Bir tur: takılı işleri kurtar, zamanı gelenleri al ve işle. */
  async tick(): Promise<TickResult> {
    const r: TickResult = { claimed: 0, sent: 0, skipped: 0, deferred: 0, retried: 0, failed: 0, recovered: 0 };
    const now = this.o.now();
    r.recovered = await this.o.db.$executeRaw`
      UPDATE "NotificationJob" SET status = 'PENDING', "lockedAt" = NULL, "lastError" = 'WORKER_TIMEOUT'
      WHERE status = 'SENDING' AND "lockedAt" < ${new Date(+now - STALE_AFTER_MS)}`;
    const claimed = await this.o.db.$queryRaw<{ id: string; channel: string }[]>`
      UPDATE "NotificationJob" SET status = 'SENDING', "lockedAt" = ${now}, attempts = attempts + 1
      WHERE id IN (
        SELECT id FROM "NotificationJob"
        WHERE status = 'PENDING' AND "runAt" <= ${now}
        ORDER BY "runAt"
        LIMIT ${this.o.batchSize}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id, channel::text AS channel`;
    r.claimed = claimed.length;
    // Önce bildirimler (WEB_PUSH), sonra SMS / WhatsApp: "1 saat önceki SMS'i gönderme" ayarında SMS, aynı turdaki
    // bildirimin sonucunu hazır bulur ve beklemez.
    const groups = [claimed.filter((c) => c.channel === 'WEB_PUSH'), claimed.filter((c) => c.channel !== 'WEB_PUSH')];
    for (const group of groups) {
      for (let i = 0; i < group.length; i += this.o.concurrency) {
        const outcomes = await Promise.all(group.slice(i, i + this.o.concurrency).map((c) => this.process(c.id, now)));
        for (const k of outcomes) r[k]++;
      }
    }
    return r;
  }

  private async process(id: string, now: Date): Promise<'sent' | 'skipped' | 'deferred' | 'retried' | 'failed'> {
    const job = await this.o.db.notificationJob.findUnique({
      where: { id },
      include: {
        appointment: { include: { staff: { select: { name: true } } } },
        customer: { select: { phone: true } },
        shop: { select: { name: true, slug: true, timezone: true, notifyChannels: true, pushOnlyReminder1h: true } },
      },
    });
    if (!job) return 'skipped';
    // Yalnızca hâlâ bizde (SENDING) olan işi güncelle: kurtarma ile yarışırsak üstüne yazmayız.
    const finish = (data: Parameters<PrismaClient['notificationJob']['updateMany']>[0]['data']) =>
      this.o.db.notificationJob.updateMany({ where: { id, status: 'SENDING' }, data: { lockedAt: null, ...data } });
    const kind = job.kind as NotifyKind;
    const a = job.appointment;

    const d = decide(kind, { status: a.status, startsAt: a.startsAt, cancelReason: a.cancelReason } as ApptState, job.shop.timezone, now);
    if (d.action === 'SKIP') {
      await finish({ status: 'SKIPPED', lastError: d.reason });
      return 'skipped';
    }
    if (d.action === 'DEFER') {
      await finish({ status: 'PENDING', runAt: d.runAt, lastError: d.reason, attempts: { decrement: 1 } });
      return 'deferred';
    }

    if (job.channel === 'WEB_PUSH') return this.sendPush(job, now, finish);

    // Tezgâhtan telefonsuz eklenen (kapıdan gelen) müşteri: SMS / WhatsApp gidecek numara yok
    const phone = job.customer.phone;
    if (!phone) {
      await finish({ status: 'SKIPPED', lastError: 'NO_PHONE' });
      return 'skipped';
    }

    // Dükkân ayarı: bildirimi gittiyse 1 saat önceki hatırlatmanın SMS'i gönderilmez (masraf)
    if (kind === 'REMINDER_1H' && job.shop.pushOnlyReminder1h) {
      const gate = await this.pushGate(a.id, a.startsAt, now);
      if (gate === 'skip') {
        await finish({ status: 'SKIPPED', lastError: 'PUSH_SENT' });
        this.o.log(`[bildirim] ${kind} → ${maskPhone(phone)}: bildirim gitti, ${job.channel === 'WHATSAPP' ? 'WhatsApp' : 'SMS'} gönderilmedi (dükkân ayarı)`);
        return 'skipped';
      }
      if (gate === 'wait') {
        await finish({ status: 'PENDING', runAt: new Date(+now + PUSH_WAIT_MS), lastError: 'WAITING_PUSH', attempts: { decrement: 1 } });
        return 'deferred';
      }
    }

    // Kanal: işin kanalı; sağlayıcısı yoksa dükkânın tercih sırasındaki sonraki kanal
    const order = this.channelOrder(job.shop.notifyChannels, job.channel);
    const channel = order.find((c) => this.o.providers[c]);
    if (!channel) {
      await finish({ status: 'FAILED', lastError: `NO_PROVIDER: ${order.join(', ') || job.channel}` });
      this.o.log(`[bildirim] ${kind}: kullanılabilir kanal yok (${job.channel}); .env'de SMS_PROVIDER / WHATSAPP_PROVIDER ayarlı mı?`);
      return 'failed';
    }
    const provider = this.o.providers[channel]!;
    const msg = render({
      kind,
      shopName: job.shop.name,
      timezone: job.shop.timezone,
      startsAt: a.startsAt,
      serviceName: a.serviceName,
      staffName: a.staff.name,
      manageUrl: `${this.o.publicUrl}/r/${shortToken(a.manageToken)}`,
      bookUrl: `${this.o.publicUrl}/${job.shop.slug}`,
      now,
    });

    // Aylık SMS hakkı: göndermeden önce haktan düş; yetmiyorsa gönderme
    if (channel === 'SMS') {
      const r = await this.reserveSms(job.id, job.shopId, smsParts(msg.text), now);
      if (r.state === 'blocked') {
        await finish({ status: 'SKIPPED', lastError: 'SMS_QUOTA' });
        this.o.log(`[bildirim] ${kind} → ${maskPhone(phone)}: dükkânın bu ayki SMS hakkı bitti (${r.used} / ${r.quota}), SMS gönderilmedi`);
        return 'skipped';
      }
    }

    try {
      const res = await provider.send({ to: phone, text: msg.text, whatsapp: msg.whatsapp });
      // SMS kotası ve faturası için: uzun mesaj birden çok SMS sayılır (Süper Admin → dükkân → SMS kullanımı)
      await finish({ status: 'SENT', sentAt: now, channel, providerRef: res.providerRef, lastError: null, smsParts: channel === 'SMS' ? smsParts(msg.text) : null });
      this.o.log(`[bildirim] ${kind} → ${maskPhone(phone)} ${channel} ile gönderildi (${provider.name})`);
      return 'sent';
    } catch (e) {
      const err = e instanceof SendError ? e : new SendError('UNKNOWN', (e as Error).message, false);
      const next = order.slice(order.indexOf(channel) + 1).find((c) => this.o.providers[c]);
      if (err.permanent && next) {
        await finish({ status: 'PENDING', runAt: now, channel: next, lastError: `${channel}: ${err.message}`, attempts: { decrement: 1 }, smsParts: null });
        this.o.log(`[bildirim] ${kind} → ${maskPhone(phone)} ${channel} olmadı (${err.code}); ${next} ile denenecek`);
        return 'retried';
      }
      if (err.permanent || job.attempts >= MAX_ATTEMPTS) {
        await finish({ status: 'FAILED', lastError: `${channel}: ${err.message}`, smsParts: null });
        this.o.log(`[bildirim] ${kind} → ${maskPhone(phone)} gönderilemedi: ${err.message}`);
        return 'failed';
      }
      const wait = BACKOFF_MIN[Math.min(job.attempts, BACKOFF_MIN.length) - 1];
      await finish({ status: 'PENDING', runAt: new Date(+now + wait * MIN), lastError: `${channel}: ${err.message}`, smsParts: null });
      this.o.log(`[bildirim] ${kind} → ${maskPhone(phone)} geçici hata (${err.code}); ${wait} dk sonra yeniden denenecek`);
      return 'retried';
    }
  }

  /**
   * SMS'i dükkânın aylık hakkından düş. Hak yoksa (sınırsız) 'free'; yetmiyorsa 'blocked'. Dükkân başına kilit
   * (pg_advisory_xact_lock) altında sayılır; gönderilmekte olan (SENDING, smsParts dolu) mesajlar da sayılır.
   */
  private async reserveSms(jobId: string, shopId: string, parts: number, now: Date): Promise<{ state: 'free' | 'reserved' | 'blocked'; used?: number; quota?: number }> {
    return this.o.db.$transaction(async (tx) => {
      const { quota } = await shopSmsQuota(tx, shopId);
      if (quota === null) return { state: 'free' as const };
      await tx.$queryRaw`SELECT 1 AS ok FROM (SELECT pg_advisory_xact_lock(hashtext(${`sms:${shopId}`}))) t`;
      const used = await smsUsedForShop(tx, shopId, now, true);
      if (used + parts > quota) return { state: 'blocked' as const, used, quota };
      await tx.notificationJob.update({ where: { id: jobId }, data: { smsParts: parts, channel: 'SMS' } });
      return { state: 'reserved' as const, used: used + parts, quota };
    });
  }

  /**
   * 1 saat önceki SMS gitsin mi? Aynı randevunun bildirim işine bakar:
   *   gönderildi → 'skip'; sırada ya da gönderiliyor (ve hatırlatma saatinden 10 dk geçmedi) → 'wait';
   *   yok, atlandı, başarısız ya da beklemek için geç → 'send'.
   */
  private async pushGate(appointmentId: string, startsAt: Date, now: Date): Promise<'skip' | 'wait' | 'send'> {
    const p = await this.o.db.notificationJob.findUnique({ where: { dedupeKey: `${appointmentId}:REMINDER_1H:WEB_PUSH` }, select: { status: true } });
    if (!p) return 'send';
    if (p.status === 'SENT') return 'skip';
    const deadline = +startsAt - (60 - PUSH_WAIT_MAX_MIN) * MIN;
    if ((p.status === 'PENDING' || p.status === 'SENDING') && +now < deadline) return 'wait';
    return 'send';
  }

  /** Müşterinin bildirimi açtığı bütün cihazlarına. En az biri aldıysa gönderildi sayılır. */
  private async sendPush(
    job: { id: string; kind: string; attempts: number; customerId: string; customer: { phone: string | null }; shop: { name: string; slug: string; timezone: string }; appointment: { id: string; startsAt: Date; serviceName: string; manageToken: string; staff: { name: string } } },
    now: Date,
    finish: (data: Parameters<PrismaClient['notificationJob']['updateMany']>[0]['data']) => Promise<unknown>,
  ): Promise<'sent' | 'skipped' | 'retried' | 'failed'> {
    const kind = job.kind as NotifyKind;
    const who = (job.customer.phone ? maskPhone(job.customer.phone) : 'telefonsuz müşteri');
    if (!this.o.push) {
      await finish({ status: 'SKIPPED', lastError: 'PUSH_NOT_CONFIGURED' });
      return 'skipped';
    }
    const db = this.o.db;
    const subs = await db.pushSubscription.findMany({ where: { customerId: job.customerId }, select: { id: true, endpoint: true, p256dh: true, auth: true } });
    if (subs.length === 0) {
      await finish({ status: 'SKIPPED', lastError: 'NO_SUBSCRIPTION' });
      return 'skipped';
    }
    const a = job.appointment;
    const msg = renderPush({
      kind,
      shopName: job.shop.name,
      timezone: job.shop.timezone,
      startsAt: a.startsAt,
      serviceName: a.serviceName,
      staffName: a.staff.name,
      manageUrl: `${this.o.publicUrl}/r/${shortToken(a.manageToken)}`,
      bookUrl: `${this.o.publicUrl}/${job.shop.slug}`,
      now,
    });
    const opts: PushOptions = {
      // Randevu saatinden sonra gelen hatırlatma anlamsız: push sunucusu en geç o ana kadar saklar
      ttlSec: Math.min(28 * 24 * 3600, Math.max(60, (+a.startsAt - +now) / 1000)),
      urgency: kind === 'REMINDER_24H' ? 'normal' : 'high',
      // Teslim edilmemiş 24 saatlik hatırlatmanın yerine 1 saatlik geçer
      topic: Buffer.from(a.id.replace(/-/g, ''), 'hex').toString('base64url'),
    };
    const payload = { ...msg, tag: `randevu-${a.id}`, ts: +now };
    const results = await Promise.all(subs.map((s) => this.o.push!.send(s, payload, opts)));

    const okIds = subs.filter((_, i) => results[i].ok).map((s) => s.id);
    const goneIds = subs.filter((_, i) => { const r = results[i]; return !r.ok && r.gone; }).map((s) => s.id);
    if (okIds.length) await db.pushSubscription.updateMany({ where: { id: { in: okIds } }, data: { lastSentAt: now } });
    if (goneIds.length) {
      await db.pushSubscription.deleteMany({ where: { id: { in: goneIds } } });
      // Son cihaz da gittiyse bu müşterinin bekleyen push işleri boşuna beklemesin
      if (goneIds.length === subs.length) {
        await db.notificationJob.updateMany({ where: { customerId: job.customerId, channel: 'WEB_PUSH', status: 'PENDING' }, data: { status: 'SKIPPED', lastError: 'UNSUBSCRIBED' } });
      }
    }

    if (okIds.length) {
      await finish({ status: 'SENT', sentAt: now, providerRef: `${okIds.length}/${subs.length} cihaz`, lastError: null });
      this.o.log(`[bildirim] ${kind} → ${who} bildirim olarak gönderildi (${okIds.length}/${subs.length} cihaz${goneIds.length ? `, ${goneIds.length} eski cihaz silindi` : ''})`);
      return 'sent';
    }
    if (goneIds.length === subs.length) {
      await finish({ status: 'SKIPPED', lastError: 'SUBSCRIPTION_GONE' });
      this.o.log(`[bildirim] ${kind} → ${who}: bildirim aboneliği bitmiş (cihazda izin kaldırılmış olabilir), silindi`);
      return 'skipped';
    }
    const errors = results.filter((r): r is Extract<typeof r, { ok: false }> => !r.ok && !r.gone);
    const transient = errors.find((r) => !r.permanent);
    const first = transient ?? errors[0];
    if (first.code === 'VAPID') this.o.log(`[bildirim] Push sunucusu VAPID imzasını kabul etmedi: .env'deki VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY çifti ve VAPID_SUBJECT doğru mu?`);
    if (!transient || job.attempts >= MAX_ATTEMPTS) {
      await finish({ status: 'FAILED', lastError: `WEB_PUSH: ${first.message}` });
      this.o.log(`[bildirim] ${kind} → ${who} bildirim gönderilemedi: ${first.message}`);
      return 'failed';
    }
    const wait = BACKOFF_MIN[Math.min(job.attempts, BACKOFF_MIN.length) - 1];
    await finish({ status: 'PENDING', runAt: new Date(+now + wait * MIN), lastError: `WEB_PUSH: ${first.message}` });
    this.o.log(`[bildirim] ${kind} → ${who} bildirimde geçici hata (${first.code}); ${wait} dk sonra yeniden denenecek`);
    return 'retried';
  }

  /**
   * Denenecek kanallar: işin kanalından başlayarak dükkânın tercih sırasında İLERİ doğru (yalnızca SMS ve
   * WhatsApp; SMS her zaman son çare). Geri dönülmez: WhatsApp'ta olmayan numara için SMS de kalıcı hata
   * verirse yeniden WhatsApp denenmez.
   */
  private channelOrder(prefsRaw: string[], current: string): ChannelName[] {
    const known = (c: string): c is ChannelName => c === 'SMS' || c === 'WHATSAPP';
    const prefs = [...new Set(prefsRaw.filter(known))];
    if (!prefs.includes('SMS')) prefs.push('SMS');
    const i = known(current) ? prefs.indexOf(current) : -1;
    if (i >= 0) return prefs.slice(i);
    return known(current) ? [current, ...prefs.filter((c) => c !== current)] : prefs;
  }

  /** Sürekli çalış: her turdan sonra (kuyruk boşsa) intervalMs bekle. */
  start(): Promise<void> {
    if (this.loop) return this.loop;
    this.running = true;
    this.loop = (async () => {
      while (this.running) {
        let full = false;
        try {
          const r = await this.tick();
          full = r.claimed === this.o.batchSize;
          if (r.recovered) this.o.log(`[bildirim] ${r.recovered} takılı iş yeniden kuyruğa alındı`);
        } catch (e) {
          this.o.log(`[bildirim] tur hatası: ${(e as Error).message}`);
        }
        if (full || !this.running) continue;
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, this.o.intervalMs);
          this.wake = () => {
            clearTimeout(t);
            resolve();
          };
        });
        this.wake = null;
      }
    })();
    return this.loop;
  }

  /** Bekleyen tur bitince durur (gönderim yarıda kesilmez). */
  async stop(): Promise<void> {
    this.running = false;
    this.wake?.();
    await this.loop;
    this.loop = null;
  }

  /** Yeni iş geldiğinde beklemeden tur at (ör. randevu alındı olayı). */
  poke() {
    this.wake?.();
  }
}
