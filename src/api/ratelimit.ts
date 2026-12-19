/**
 * Basit bellek içi deneme sınırı (giriş ve doğrulama kodu için). Tek API sürecinde yeterli; birden çok sunucuya
 * geçildiğinde aynı arayüzle PostgreSQL ya da Redis'e taşınabilir.
 *
 *  hit(key)   başarısız denemeyi sayar
 *  check(key) sınır aşıldıysa kalan bekleme süresini (sn) döner, aşılmadıysa 0
 *  reset(key) başarılı girişten sonra sayacı siler
 */
export class Limiter {
  private readonly hits = new Map<string, number[]>();
  private readonly max: number;
  private readonly windowMs: number;
  private readonly now: () => number;

  constructor(max: number, windowMs: number, now: () => number = Date.now) {
    this.max = max;
    this.windowMs = windowMs;
    this.now = now;
  }

  private recent(key: string): number[] {
    const since = this.now() - this.windowMs;
    const list = (this.hits.get(key) ?? []).filter((t) => t > since);
    if (list.length) this.hits.set(key, list);
    else this.hits.delete(key);
    return list;
  }

  check(key: string): number {
    const list = this.recent(key);
    if (list.length < this.max) return 0;
    return Math.max(1, Math.ceil((list[0] + this.windowMs - this.now()) / 1000));
  }

  hit(key: string) {
    const list = this.recent(key);
    list.push(this.now());
    this.hits.set(key, list);
    if (this.hits.size > 10_000) this.sweep();
  }

  reset(key: string) {
    this.hits.delete(key);
  }

  private sweep() {
    for (const key of [...this.hits.keys()]) this.recent(key);
  }
}
