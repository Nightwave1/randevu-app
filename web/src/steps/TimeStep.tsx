import { useEffect, useRef, useState } from 'react';
import { errorText, getDays, getSlots } from '../api';
import type { DayInfo, Service, Shop, StaffMember } from '../api';
import { addDays, dayLong, dayOfMonth, hourOf, localDateOf, timeOf, weekdayShort } from '../format';
import { Loading, Notice } from '../ui';
import { ServiceSummary } from './StaffStep';

// Berber bir saati kapatır ya da başka biri o saati alırsa sunucu anlık akışla (SSE) haber verir ve liste
// hemen yenilenir; seçili saat kaybolduysa müşteri uyarılır. Akış kurulamazsa boş saatler 15 saniyede bir,
// gün şeridi dakikada bir yoklanır; sekmeye dönülünce hemen. Son karar yine sunucuda: onayda dolu çıkarsa 409.
const SLOTS_EVERY_MS = 15_000;
const DAYS_EVERY_MS = 60_000;

export function TimeStep(p: {
  shop: Shop;
  service: Service;
  staff: StaffMember[];
  staffId: string | null;
  setStaffId: (id: string | null) => void;
  day: string | null;
  setDay: (d: string | null) => void;
  time: string | null;
  setTime: (t: string | null) => void;
  notice: string | null;
  setNotice: (n: string | null) => void;
  onChangeService: () => void;
  onNext: () => void;
}) {
  const { shop, service, staffId, day, time } = p;
  const tz = shop.timezone;
  const count = Math.min(14, shop.bookingHorizonDays + 1);
  const [days, setDays] = useState<DayInfo[] | null>(null);
  const [slots, setSlots] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Anlık akıştan gelen "değişti" haberinde çağrılacak yükleyiciler
  const loaders = useRef({ days: () => {}, slots: () => {} });
  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    const es = new EventSource(`/public/shops/${encodeURIComponent(shop.slug)}/stream`);
    let t: ReturnType<typeof setTimeout> | undefined;
    es.addEventListener('change', () => {
      clearTimeout(t);
      t = setTimeout(() => {
        loaders.current.slots();
        loaders.current.days();
      }, 150);
    });
    return () => {
      clearTimeout(t);
      es.close();
    };
  }, [shop.slug]);

  // Zamanlayıcıların içinden güncel değerleri okumak için
  const live = useRef({ day, time, setDay: p.setDay, setTime: p.setTime, setNotice: p.setNotice });
  live.current = { day, time, setDay: p.setDay, setTime: p.setTime, setNotice: p.setNotice };

  // ── gün şeridi
  useEffect(() => {
    let alive = true;
    const load = async (first: boolean) => {
      try {
        const r = await getDays(shop.slug, { from: shop.today, count, serviceId: service.id, staffId });
        if (!alive) return;
        setDays(r.days);
        const cur = r.days.find((d) => d.date === live.current.day);
        if (first && (!cur || cur.status !== 'OPEN')) live.current.setDay(r.days.find((d) => d.status === 'OPEN')?.date ?? null);
      } catch (e) {
        if (alive && first) setError(errorText(e));
      }
    };
    setDays(null);
    void load(true);
    loaders.current.days = () => void load(false);
    const id = setInterval(() => void load(false), DAYS_EVERY_MS);
    return () => {
      alive = false;
      clearInterval(id);
      loaders.current.days = () => {};
    };
  }, [shop.slug, shop.today, count, service.id, staffId]);

  // ── seçili günün boş saatleri
  useEffect(() => {
    if (!day) {
      setSlots(null);
      return;
    }
    let alive = true;
    const load = async () => {
      try {
        const r = await getSlots(shop.slug, { date: day, serviceId: service.id, staffId });
        if (!alive) return;
        setSlots(r.slots);
        setError(null);
        const t = live.current.time;
        if (t && !r.slots.includes(t)) {
          live.current.setTime(null);
          live.current.setNotice(`Seçtiğin ${timeOf(t, tz)} az önce doldu. Lütfen başka bir saat seç.`);
        }
      } catch (e) {
        if (alive) setError(errorText(e));
      }
    };
    setSlots(null);
    void load();
    loaders.current.slots = () => void load();
    const id = setInterval(() => void load(), SLOTS_EVERY_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      alive = false;
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
      loaders.current.slots = () => {};
    };
  }, [shop.slug, day, service.id, staffId, tz]);

  // Seçili gün şeritte görünsün
  const stripRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    stripRef.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
  }, [day, days]);

  const pickStaff = (id: string | null) => {
    p.setStaffId(id);
    p.setTime(null);
    p.setNotice(null);
  };
  const pickDay = (d: string) => {
    p.setDay(d);
    p.setTime(null);
    p.setNotice(null);
  };

  // Dükkân gece yarısından sonra da açıksa o saatler bu günün sonunda, ayrı başlıkla (ertesi günün tarihindedir)
  const night = (s: string) => day !== null && localDateOf(s, tz) !== day;
  const groups = slots
    ? [
        { title: 'Öğleden önce', items: slots.filter((s) => !night(s) && hourOf(s, tz) < 12) },
        { title: 'Öğleden sonra', items: slots.filter((s) => !night(s) && hourOf(s, tz) >= 12 && hourOf(s, tz) < 17) },
        { title: 'Akşam', items: slots.filter((s) => !night(s) && hourOf(s, tz) >= 17) },
        { title: 'Gece yarısından sonra', items: slots.filter(night) },
      ].filter((g) => g.items.length > 0)
    : [];
  const staffName = staffId ? p.staff.find((m) => m.id === staffId)?.name : null;
  const noOpenDay = days !== null && !days.some((d) => d.status === 'OPEN');

  return (
    <>
      <div className="body">
        <ServiceSummary shop={shop} service={service} onChange={p.onChangeService} />

        {p.staff.length > 1 && (
          <div role="group" aria-label="Berber" className="chips">
            <button type="button" className="chip" aria-pressed={staffId === null} onClick={() => pickStaff(null)}>
              Fark etmez
            </button>
            {p.staff.map((m) => (
              <button key={m.id} type="button" className="chip" aria-pressed={staffId === m.id} onClick={() => pickStaff(m.id)}>
                {m.name}
              </button>
            ))}
          </div>
        )}

        <div role="group" aria-label="Gün" className="days" ref={stripRef}>
          {(days ?? placeholderDays(shop.today, count)).map((d) => {
            const off = d.status !== 'OPEN';
            const top = d.date === shop.today ? 'Bugün' : d.date === addDays(shop.today, 1) ? 'Yarın' : weekdayShort(d.date);
            return (
              <button
                key={d.date}
                type="button"
                className={`day${off ? ' off' : ''}`}
                aria-pressed={d.date === day}
                aria-label={`${dayLong(d.date)}${d.status === 'CLOSED' ? ', kapalı' : d.status === 'FULL' ? ', dolu' : ''}`}
                disabled={off || days === null}
                onClick={() => pickDay(d.date)}
              >
                <span className="day-wd">{top}</span>
                <span className="day-num">{dayOfMonth(d.date)}</span>
                <span className="day-note">{d.status === 'CLOSED' ? 'Kapalı' : d.status === 'FULL' ? 'Dolu' : ''}</span>
              </button>
            );
          })}
        </div>

        {p.notice && (
          <Notice onClose={() => p.setNotice(null)}>{p.notice}</Notice>
        )}
        {error && <Notice tone="error">{error}</Notice>}

        <div className="slots-area">
          {noOpenDay && <p className="muted">Önümüzdeki günlerde boş saat yok. Dükkânı arayarak sorabilirsin.</p>}
          {day && slots === null && !error && <Loading label="Boş saatler yükleniyor…" />}
          {day && slots !== null && slots.length === 0 && <p className="muted">Bu gün için boş saat kalmadı. Başka bir gün seç.</p>}
          {groups.map((g) => (
            <section key={g.title} className="slot-group">
              <h2 className="section-title">{g.title}</h2>
              <div className="slot-grid">
                {g.items.map((s) => (
                  <button
                    key={s}
                    type="button"
                    className="slot"
                    aria-pressed={s === time}
                    onClick={() => {
                      p.setTime(s);
                      p.setNotice(null);
                    }}
                  >
                    {timeOf(s, tz)}
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>

      <footer className="bottom">
        <span className="bottom-summary">
          {time && day ? `${dayLong(day)} · ${timeOf(time, tz)} · ${staffName ?? 'İlk müsait berber'}` : 'Bir saat seç'}
        </span>
        <button type="button" className="btn" disabled={!time} onClick={p.onNext}>
          Devam et
        </button>
      </footer>
    </>
  );
}

function placeholderDays(today: string, count: number): DayInfo[] {
  return Array.from({ length: count }, (_, i) => ({ date: addDays(today, i), status: 'OPEN' as const, slots: 0 }));
}
