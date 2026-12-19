import { useEffect, useState } from 'react';
import type { AdminApi, PaymentStatus } from './api';
import type { Go } from './AdminApp';
import { day, monthLabel, providerLabel, tl, tlShort } from './format';
import { BarChart, Field, Loading, PageHead, PaymentBadge, Segmented, StatCard, useLoad } from './ui';

type F = PaymentStatus | '';
const FILTERS: { value: F; label: string }[] = [
  { value: '', label: 'Tümü' },
  { value: 'PAID', label: 'Ödendi' },
  { value: 'FAILED', label: 'Başarısız' },
  { value: 'REFUNDED', label: 'İade' },
];

export function PaymentsScreen({ api, go }: { api: AdminApi; go: Go }) {
  const [status, setStatus] = useState<F>('');
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  const ov = useLoad(() => api.overview(), [api]);
  const rev = useLoad(() => api.revenue(12), [api]);
  const list = useLoad(() => api.payments({ status, q: debounced }), [api, status, debounced]);
  const o = ov.data;
  const diff = o && o.revenueLastMonthMinor > 0 ? Math.round(((o.revenueThisMonthMinor - o.revenueLastMonthMinor) / o.revenueLastMonthMinor) * 100) : null;
  const diffText = diff === null ? '' : diff === 0 ? ' · geçen ayla aynı' : ` · geçen aya göre ${diff > 0 ? '+' : '−'}%${Math.abs(diff)}`;

  return (
    <>
      <PageHead title="Ödemeler" />
      <div className="a-stats">
        <StatCard
          label="Bu ay tahsilat"
          value={o ? tl(o.revenueThisMonthMinor, { cents: false }) : '–'}
          note={o ? `${o.paymentsThisMonth} ödeme${diffText}` : ' '}
        />
        <StatCard label="Geçen ay" value={o ? tl(o.revenueLastMonthMinor, { cents: false }) : '–'} />
        <StatCard label="Aylık yinelenen gelir" value={o ? tl(o.mrrMinor, { cents: false }) : '–'} note="Aktif ve ödemesi geciken dükkânların planları, aya bölünmüş" />
        <StatCard label="Ödeme gecikti" value={o?.counts.PAST_DUE ?? '–'} note="Ek süre içinde" tone="warn" />
      </div>

      <section className="a-card a-pad" aria-labelledby="h-rev">
        <h2 id="h-rev" className="a-card-title">
          Aylık tahsilat, son 12 ay
        </h2>
        <p className="a-muted">Ödenen tutarlar; iade edilenler düşülmüştür. Bu ay sürüyor.</p>
        {rev.data ? (
          <BarChart
            caption="Son 12 ayın aylık tahsilatı"
            bars={rev.data.months.map((m, i, all) => ({
              key: m.month,
              label: monthLabel(m.month).replace('.', ''),
              title: monthLabel(m.month, true),
              value: m.amountMinor,
              note: `${m.count} ödeme${i === all.length - 1 ? ' · ay sürüyor' : ''}`,
            }))}
            format={(v) => tl(v, { cents: false })}
            formatAxis={tlShort}
          />
        ) : (
          <Loading error={rev.error} onRetry={rev.reload} />
        )}
      </section>

      <div className="a-filters">
        <Field label="Dükkân">
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Dükkân adı ya da adresi" />
        </Field>
        <Segmented label="Durum" value={status} options={FILTERS} onChange={setStatus} />
      </div>

      {list.data ? (
        <>
          <p className="a-muted">
            {Object.entries(list.data.totals)
              .map(([k, v]) => `${FILTERS.find((f) => f.value === k)?.label ?? k}: ${v!.count} · ${tl(v!.amountMinor, { cents: false })}`)
              .join('   ·   ') || 'Kayıt yok.'}
            {list.data.payments.length >= 200 && ' (son 200 kayıt gösteriliyor)'}
          </p>
          <div className="a-card a-scroll">
            <table className="a-table">
              <thead>
                <tr>
                  <th scope="col">Tarih</th>
                  <th scope="col">Dükkân</th>
                  <th scope="col" className="num">
                    Tutar
                  </th>
                  <th scope="col">Dönem</th>
                  <th scope="col">Sağlayıcı</th>
                  <th scope="col">Durum</th>
                </tr>
              </thead>
              <tbody>
                {list.data.payments.map((p) => (
                  <tr key={p.id} className="a-row-link" onClick={() => go({ shopId: p.shopId })}>
                    <td>{day(p.paidAt ?? p.createdAt)}</td>
                    <td>
                      <a
                        href={`/admin?s=odemeler&d=${p.shopId}`}
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          go({ shopId: p.shopId });
                        }}
                      >
                        {p.shop?.name}
                      </a>
                    </td>
                    <td className="num">{tl(p.amountMinor)}</td>
                    <td>{p.periodStart ? `${day(p.periodStart)} – ${day(p.periodEnd)}` : '—'}</td>
                    <td>{providerLabel(p)}</td>
                    <td>
                      <PaymentBadge status={p.status} reason={p.failureReason} />
                    </td>
                  </tr>
                ))}
                {list.data.payments.length === 0 && (
                  <tr>
                    <td colSpan={6} className="a-muted-cell">
                      Bu filtreye uyan ödeme yok.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <Loading error={list.error} onRetry={list.reload} />
      )}
    </>
  );
}
