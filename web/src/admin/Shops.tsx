import { useEffect, useMemo, useState } from 'react';
import type { AdminApi, Plan, ShopRow, SmsFilter, Status } from './api';
import type { Go } from './AdminApp';
import { day, endLabel, errorText, providerLabel, relative, tl } from './format';
import { CopyButton, Field, Loading, Modal, PageHead, PaymentBadge, Segmented, StatCard, StatusBadge, useLoad } from './ui';

type Filter = Status | '';
const FILTERS: { value: Filter; label: string }[] = [
  { value: '', label: 'Tümü' },
  { value: 'ACTIVE', label: 'Aktif' },
  { value: 'TRIAL', label: 'Deneme' },
  { value: 'PAST_DUE', label: 'Ödeme gecikti' },
  { value: 'PASSIVE', label: 'Pasif' },
];

export function ShopsScreen({ api, go }: { api: AdminApi; go: Go }) {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [filter, setFilter] = useState<Filter>('');
  const [sms, setSms] = useState<SmsFilter>('');
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);

  const ov = useLoad(() => api.overview(), [api]);
  const list = useLoad(() => api.shops({ q: debounced, status: filter, sms }), [api, debounced, filter, sms]);
  // Sayılar son yanıttan (arama ve durum süzgecine göre); yüklenirken eskisi kalır, düğmeler zıplamaz
  const [counts, setCounts] = useState({ warn: 0, over: 0 });
  useEffect(() => {
    if (list.data) setCounts(list.data.smsCounts);
  }, [list.data]);
  const smsOptions: { value: SmsFilter; label: string }[] = [
    { value: '', label: 'Tümü' },
    { value: 'warn', label: `Dolmak üzere (${counts.warn})` },
    { value: 'over', label: `Bitti (${counts.over})` },
  ];
  const recent = useLoad(() => api.payments({}), [api]);
  const o = ov.data;

  return (
    <>
      <PageHead title="Dükkânlar">
        <button type="button" className="a-btn a-btn-dark" onClick={() => setCreating(true)}>
          Yeni dükkân aç
        </button>
      </PageHead>

      <div className="a-stats">
        <StatCard label="Aktif" value={o?.counts.ACTIVE ?? '–'} note={o ? `Bu ay ${o.newPaidThisMonth} yeni abonelik` : ' '} tone="good" />
        <StatCard label="Deneme" value={o?.counts.TRIAL ?? '–'} note={o ? `${o.trialEndingSoon} deneme 7 gün içinde bitiyor` : ' '} tone="info" />
        <StatCard label="Ödeme gecikti" value={o?.counts.PAST_DUE ?? '–'} note="Ek süre içinde, randevu açık" tone="warn" />
        <StatCard label="Pasif" value={o?.counts.PASSIVE ?? '–'} note="Online randevu kapalı" tone="muted" />
      </div>
      {ov.error && <p className="a-error">{ov.error}</p>}

      <div className="a-filters">
        <Field label="Ara">
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Dükkân adı, adres (slug), telefon ya da sahibin e-postası" />
        </Field>
        <div className="a-seg-field">
          <span aria-hidden="true">Durum</span>
          <Segmented label="Durum" value={filter} options={FILTERS} onChange={setFilter} />
        </div>
        <div className="a-seg-field">
          <span aria-hidden="true">Bu ay SMS hakkı</span>
          <Segmented label="Bu ay SMS hakkı" value={sms} options={smsOptions} onChange={setSms} />
        </div>
      </div>
      {sms === '' && counts.warn + counts.over > 0 && (
        <p className="a-warn a-sms-banner" role="status">
          <span>
            Bu ay {counts.over > 0 && `${counts.over} dükkânın SMS hakkı bitti (SMS gitmiyor)`}
            {counts.over > 0 && counts.warn > 0 && ', '}
            {counts.warn > 0 && `${counts.warn} dükkânın hakkı dolmak üzere`}.
          </span>
          <button type="button" className="a-link-btn" onClick={() => setSms('attention')}>
            Bu dükkânları göster
          </button>
        </p>
      )}
      {sms === 'attention' && (
        <p className="a-muted a-sms-banner">
          <span>SMS hakkı biten ve dolmak üzere olan dükkânlar, en sıkışığı üstte.</span>
          <button type="button" className="a-link-btn" onClick={() => setSms('')}>
            Süzgeci kaldır
          </button>
        </p>
      )}

      {list.data ? (
        <ShopTable
          rows={list.data.shops}
          go={go}
          empty={
            sms
              ? 'Bu ay SMS hakkı biten ya da dolmak üzere olan dükkân yok.'
              : debounced || filter
                ? 'Bu aramaya uyan dükkân yok.'
                : 'Henüz dükkân yok. "Yeni dükkân aç" ile başla.'
          }
        />
      ) : (
        <Loading error={list.error} onRetry={list.reload} />
      )}

      <h2 className="a-h2">Son ödemeler</h2>
      {recent.data ? (
        <div className="a-card a-scroll">
          <table className="a-table">
            <thead>
              <tr>
                <th scope="col">Tarih</th>
                <th scope="col">Dükkân</th>
                <th scope="col" className="num">
                  Tutar
                </th>
                <th scope="col">Sağlayıcı</th>
                <th scope="col">Durum</th>
              </tr>
            </thead>
            <tbody>
              {recent.data.payments.slice(0, 6).map((p) => (
                <tr key={p.id} className="a-row-link" onClick={() => go({ shopId: p.shopId })}>
                  <td>{day(p.paidAt ?? p.createdAt)}</td>
                  <td>{p.shop?.name}</td>
                  <td className="num">{tl(p.amountMinor)}</td>
                  <td>{providerLabel(p)}</td>
                  <td>
                    <PaymentBadge status={p.status} reason={p.failureReason} />
                  </td>
                </tr>
              ))}
              {recent.data.payments.length === 0 && (
                <tr>
                  <td colSpan={5} className="a-muted-cell">
                    Henüz ödeme yok.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      ) : (
        <Loading error={recent.error} />
      )}

      {creating && (
        <NewShopModal
          api={api}
          onClose={() => setCreating(false)}
          onOpen={(id) => {
            setCreating(false);
            go({ shopId: id });
          }}
          onCreated={() => {
            void list.reload();
            void ov.reload();
          }}
        />
      )}
    </>
  );
}

function ShopTable({ rows, go, empty, showDays }: { rows: ShopRow[]; go: Go; empty: string; showDays?: boolean }) {
  return (
    <div className="a-card a-scroll">
      <table className="a-table a-table-shops">
        <thead>
          <tr>
            <th scope="col" style={{ width: '25%' }}>
              Dükkân
            </th>
            <th scope="col">Plan</th>
            <th scope="col">Durum</th>
            <th scope="col">Bitiş</th>
            <th scope="col">Son ödeme</th>
            <th scope="col" className="num">
              Bu ay randevu
            </th>
            <th scope="col">Bu ay SMS</th>
            <th scope="col" className="num">
              <span className="a-sr">İşlem</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => (
            <tr key={s.id}>
              <th scope="row">
                <div className="a-shopcell">
                  <span className="a-shopname">
                    {s.name}
                    {!s.isPublished && <span className="a-tag">Yayında değil</span>}
                  </span>
                  <span className="a-sub">
                    /{s.slug} · {s.staffCount} çalışan
                  </span>
                </div>
              </th>
              <td>{s.plan?.name ?? '—'}</td>
              <td>
                <StatusBadge status={s.status} suspended={s.suspended} />
              </td>
              <td>
                {endLabel(s.end)}
                {showDays && s.end.at && <span className="a-sub block">{relative(s.end.at)}</span>}
              </td>
              <td>{s.lastPayment ? (s.lastPayment.status === 'FAILED' ? `Başarısız, ${day(s.lastPayment.at)}` : s.lastPayment.status === 'REFUNDED' ? `İade, ${day(s.lastPayment.at)}` : day(s.lastPayment.at)) : '—'}</td>
              <td className="num">{s.appointmentsThisMonth}</td>
              <td>
                <SmsCell sms={s.sms} />
              </td>
              <td className="num">
                <a
                  href={`/admin?d=${s.id}`}
                  className="a-open"
                  onClick={(e) => {
                    e.preventDefault();
                    go({ shopId: s.id });
                  }}
                  aria-label={`${s.name} ayrıntısını aç`}
                >
                  Aç
                </a>
              </td>
            </tr>
          ))}
          {rows.length === 0 && (
            <tr>
              <td colSpan={8} className="a-muted-cell">
                {empty}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

const nf = new Intl.NumberFormat('tr-TR');

/** Kullanılan / aylık hak ("özel": Süper Admin'in verdiği), ince doluluk çizgisi ve gerekirse işaret (renk + simge + yazı). */
function SmsCell({ sms }: { sms: ShopRow['sms'] }) {
  const { used, quota, level, custom } = sms;
  return (
    <div className="a-smscell">
      <span className="a-smscell-num">
        {nf.format(used)}
        {quota !== null && <span className="a-sub"> / {nf.format(quota)}</span>}
        {custom && <span className="a-custom"> özel</span>}
      </span>
      {quota !== null && quota > 0 && (
        <span className={`a-meter a-meter-thin ${level}`} aria-hidden="true">
          <span style={{ width: `${Math.min(100, (used / quota) * 100)}%` }} />
        </span>
      )}
      {level === 'over' && (
        <span className="a-smsflag over">
          <span aria-hidden="true">!</span> {quota === 0 ? 'SMS yok' : used > (quota ?? 0) ? `Bitti: +${nf.format(used - (quota ?? 0))}` : 'Bitti'}
        </span>
      )}
      {level === 'warn' && (
        <span className="a-smsflag warn">
          <span aria-hidden="true">!</span> Dolmak üzere
        </span>
      )}
      {quota === null && <span className="a-sub">hak yok (sınırsız)</span>}
    </div>
  );
}

// ───────────────────────── abonelikler: ilgilenilmesi gerekenler ─────────────────────────

export function SubscriptionsScreen({ api, go }: { api: AdminApi; go: Go }) {
  const list = useLoad(() => api.shops({}), [api]);
  const groups = useMemo(() => {
    if (!list.data) return null;
    const soon = Date.now() + 14 * 86_400_000;
    const byEnd = (a: ShopRow, b: ShopRow) => (a.end.at ? Date.parse(a.end.at) : Infinity) - (b.end.at ? Date.parse(b.end.at) : Infinity);
    const rows = list.data.shops;
    return {
      pastDue: rows.filter((s) => s.status === 'PAST_DUE').sort(byEnd),
      ending: rows.filter((s) => (s.status === 'TRIAL' || s.status === 'ACTIVE') && s.end.at && Date.parse(s.end.at) <= soon).sort(byEnd),
      passive: rows.filter((s) => s.status === 'PASSIVE').sort((a, b) => byEnd(b, a)),
      ok: rows.filter((s) => (s.status === 'TRIAL' || s.status === 'ACTIVE') && (!s.end.at || Date.parse(s.end.at) > soon)).sort(byEnd),
    };
  }, [list.data]);
  if (!groups) return <Loading error={list.error} onRetry={list.reload} />;
  return (
    <>
      <PageHead title="Abonelikler" />
      <p className="a-lead">Ödeme bekleyen, süresi yaklaşan ve pasife düşen dükkânlar. Bir satırı açıp ödeme kaydedin ya da süre verin.</p>
      <h2 className="a-h2">Ödeme gecikti ({groups.pastDue.length})</h2>
      <p className="a-muted">Dönem bitti; ek süre bitene kadar online randevu açık, sonra pasife düşer.</p>
      <ShopTable rows={groups.pastDue} go={go} empty="Ödemesi geciken dükkân yok." showDays />
      <h2 className="a-h2">14 gün içinde bitiyor ({groups.ending.length})</h2>
      <ShopTable rows={groups.ending} go={go} empty="Önümüzdeki 14 günde biten deneme ya da dönem yok." showDays />
      <h2 className="a-h2">Pasif ({groups.passive.length})</h2>
      <p className="a-muted">Süresi dolan ya da askıya alınan dükkânlar: müşteriler online randevu alamaz, mevcut randevular geçerli.</p>
      <ShopTable rows={groups.passive} go={go} empty="Pasif dükkân yok." />
      <h2 className="a-h2">Sorunsuz ({groups.ok.length})</h2>
      <ShopTable rows={groups.ok} go={go} empty="—" showDays />
    </>
  );
}

// ───────────────────────── yeni dükkân ─────────────────────────

function NewShopModal({ api, onClose, onCreated, onOpen }: { api: AdminApi; onClose: () => void; onCreated: () => void; onOpen: (id: string) => void }) {
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [ownerName, setOwnerName] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [planId, setPlanId] = useState('');
  const [trialDays, setTrialDays] = useState('14');
  const [check, setCheck] = useState<{ slug: string; ok: boolean; problem?: string; suggestion?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ id: string; slug: string; shortCode: string; email: string; password: string } | null>(null);
  const plans = useLoad(() => api.plans(), [api]);

  // Adres addan önerilir; elle değiştirilirse öneri durur. Uygunluk yazarken denetlenir.
  useEffect(() => {
    const t = setTimeout(async () => {
      if (!name.trim() && !slug.trim()) return setCheck(null);
      try {
        const r = await api.slugCheck(slugTouched ? { slug: slug.trim() } : { name });
        if (!slugTouched) setSlug(r.slug);
        setCheck(r);
      } catch {
        setCheck(null);
      }
    }, 300);
    return () => clearTimeout(t);
  }, [api, name, slug, slugTouched]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.createShop({
        name: name.trim(),
        slug: slug.trim(),
        phone: phone.trim() || null,
        ownerName: ownerName.trim(),
        ownerEmail: ownerEmail.trim(),
        planId: planId || null,
        trialDays: Number(trialDays) || 0,
      });
      setDone({ id: r.shop.id, slug: r.shop.slug, shortCode: r.shop.shortCode, email: r.owner.email, password: r.password });
      onCreated();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    const origin = location.origin;
    const text = `Berber paneli: ${origin}/panel\nE-posta: ${done.email}\nGeçici şifre: ${done.password}\nMüşteri sayfası: ${origin}/${done.slug}`;
    return (
      <Modal title="Dükkân açıldı" onClose={onClose}>
        <p className="a-muted">Bu bilgileri dükkân sahibine ilet. Geçici şifre bir daha gösterilmez; kaybolursa dükkânın sayfasından yenisini oluşturabilirsin.</p>
        <dl className="a-dl">
          <dt>Berber paneli</dt>
          <dd>{origin}/panel</dd>
          <dt>E-posta</dt>
          <dd>{done.email}</dd>
          <dt>Geçici şifre</dt>
          <dd>
            <code className="a-secret">{done.password}</code>
          </dd>
          <dt>Müşteri sayfası</dt>
          <dd>
            <a href={`/${done.slug}`} target="_blank" rel="noreferrer">
              {origin}/{done.slug}
            </a>
          </dd>
          <dt>QR kısa kodu</dt>
          <dd>{done.shortCode}</dd>
        </dl>
        <p className="a-muted">Deneme süresi başladı. Hizmetleri ve fiyatları dükkân sahibi panelden ekler; Pazartesi–Cumartesi 09:00–19:00 açık, Pazar kapalı olarak başlar.</p>
        <div className="a-form-actions">
          <CopyButton text={text} label="Bilgileri kopyala" />
          <button type="button" className="a-btn a-btn-dark" onClick={() => onOpen(done.id)}>
            Dükkânı aç
          </button>
        </div>
      </Modal>
    );
  }

  const valid = name.trim().length >= 2 && ownerName.trim().length >= 2 && /\S+@\S+\.\S+/.test(ownerEmail) && check?.ok === true;
  return (
    <Modal title="Yeni dükkân aç" onClose={onClose} wide>
      <form
        className="a-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) void submit();
        }}
      >
        <div className="a-row2">
          <Field label="Dükkân adı">
            <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} placeholder="Berber Mehmet" />
          </Field>
          <Field
            label="Adres (oleumsrandevu.app/…)"
            hint={
              check && !check.ok ? (
                <span className="a-error-inline">
                  {check.problem}
                  {check.suggestion && (
                    <>
                      {' · '}
                      <button
                        type="button"
                        className="a-link-btn"
                        onClick={() => {
                          setSlugTouched(true);
                          setSlug(check.suggestion!);
                        }}
                      >
                        {check.suggestion} kullan
                      </button>
                    </>
                  )}
                </span>
              ) : check?.ok ? (
                'Uygun. QR kodu değişmeyen kısa koda bağlıdır; adres sonradan değişse de QR bozulmaz.'
              ) : undefined
            }
          >
            <input
              value={slug}
              onChange={(e) => {
                setSlugTouched(true);
                setSlug(e.target.value.toLowerCase());
              }}
              required
              maxLength={40}
              aria-invalid={check ? !check.ok : undefined}
            />
          </Field>
        </div>
        <div className="a-row2">
          <Field label="Dükkân sahibinin adı">
            <input value={ownerName} onChange={(e) => setOwnerName(e.target.value)} required maxLength={120} />
          </Field>
          <Field label="Sahibin e-postası" hint="Panele bununla girer.">
            <input type="email" value={ownerEmail} onChange={(e) => setOwnerEmail(e.target.value)} required maxLength={200} />
          </Field>
        </div>
        <div className="a-row3">
          <Field label="Dükkân telefonu (isteğe bağlı)">
            <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={30} />
          </Field>
          <Field label="Plan">
            <select value={planId} onChange={(e) => setPlanId(e.target.value)}>
              <option value="">Sonra seçilecek</option>
              {plans.data?.plans
                .filter((p: Plan) => p.isActive)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {tl(p.priceMinor)}/{p.intervalMonths === 1 ? 'ay' : `${p.intervalMonths} ay`}
                  </option>
                ))}
            </select>
          </Field>
          <Field label="Deneme süresi (gün)">
            <input type="number" min={0} max={180} value={trialDays} onChange={(e) => setTrialDays(e.target.value)} />
          </Field>
        </div>
        {error && (
          <p className="a-error" role="alert">
            {error}
          </p>
        )}
        <div className="a-form-actions">
          <button type="button" className="a-btn a-btn-secondary" onClick={onClose}>
            Vazgeç
          </button>
          <button type="submit" className="a-btn a-btn-dark" disabled={!valid || busy}>
            {busy ? 'Açılıyor…' : 'Dükkânı aç'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
