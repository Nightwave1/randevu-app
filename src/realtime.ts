/**
 * Anlık güncellemeler: servisler değişikliği transaction içinde pg_notify('realtime', …) ile duyurur;
 * PostgreSQL bildirimi yalnızca transaction başarıyla biterse (COMMIT) iletir. Bu dağıtıcı tek bir
 * bağlantıyla LISTEN eder ve olayı o dükkânın açık ekranlarına (SSE bağlantılarına) iletir.
 *
 * Bağlantı koparsa artan aralıklarla yeniden bağlanır ve herkese "resync" gönderir: kopukken kaçan
 * olaylar olabilir, ekranlar listeyi baştan çeker.
 */
import pg from 'pg';

export interface RealtimeEvent {
  shopId: string;
  type: string;
  [key: string]: unknown;
}

export interface Realtime {
  subscribe(shopId: string, fn: (e: RealtimeEvent) => void): () => void;
}

export class RealtimeHub implements Realtime {
  private client: pg.Client | null = null;
  private readonly subs = new Map<string, Set<(e: RealtimeEvent) => void>>();
  private readonly everyone = new Set<(e: RealtimeEvent) => void>();
  private stopped = false;
  private retryMs = 500;
  private readonly url: string;
  private readonly log: (msg: string) => void;

  constructor(url: string, log: (msg: string) => void = () => {}) {
    this.url = url;
    this.log = log;
  }

  async start(): Promise<void> {
    this.stopped = false;
    await this.connect();
  }

  private async connect(): Promise<void> {
    const client = new pg.Client({ connectionString: this.url });
    client.on('notification', (m) => {
      if (m.channel !== 'realtime' || !m.payload) return;
      let e: RealtimeEvent;
      try {
        e = JSON.parse(m.payload) as RealtimeEvent;
      } catch {
        return;
      }
      this.emit(e.shopId, e);
    });
    const lost = (why: string) => {
      if (this.client !== client) return;
      this.client = null;
      client.removeAllListeners();
      client.end().catch(() => undefined);
      if (this.stopped) return;
      this.log(`anlık güncelleme bağlantısı koptu (${why}); ${this.retryMs} ms sonra yeniden denenecek`);
      setTimeout(() => void this.reconnect(), this.retryMs);
      this.retryMs = Math.min(this.retryMs * 2, 15_000);
    };
    client.on('error', (err) => lost(err.message));
    client.on('end', () => lost('bağlantı kapandı'));
    await client.connect();
    await client.query('LISTEN realtime');
    this.client = client;
    this.retryMs = 500;
  }

  private async reconnect(): Promise<void> {
    if (this.stopped) return;
    try {
      await this.connect();
      this.log('anlık güncelleme bağlantısı yeniden kuruldu');
      for (const shopId of this.subs.keys()) this.emit(shopId, { shopId, type: 'resync' });
    } catch (err) {
      this.log(`anlık güncelleme bağlantısı kurulamadı: ${(err as Error).message}`);
      setTimeout(() => void this.reconnect(), this.retryMs);
      this.retryMs = Math.min(this.retryMs * 2, 15_000);
    }
  }

  private emit(shopId: string, e: RealtimeEvent) {
    for (const fn of [...(this.subs.get(shopId) ?? []), ...this.everyone]) {
      try {
        fn(e);
      } catch {
        /* bir ekranın hatası diğerlerini etkilemesin */
      }
    }
  }

  subscribe(shopId: string, fn: (e: RealtimeEvent) => void): () => void {
    let set = this.subs.get(shopId);
    if (!set) this.subs.set(shopId, (set = new Set()));
    set.add(fn);
    return () => {
      set.delete(fn);
      if (set.size === 0) this.subs.delete(shopId);
    };
  }

  /** Bütün dükkânların olayları (bildirim işçisi: yeni randevu gelince beklemeden çalışsın). */
  subscribeAll(fn: (e: RealtimeEvent) => void): () => void {
    this.everyone.add(fn);
    return () => void this.everyone.delete(fn);
  }

  get connected(): boolean {
    return this.client !== null;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    const c = this.client;
    this.client = null;
    if (c) {
      c.removeAllListeners();
      await c.end().catch(() => undefined);
    }
  }
}
