import { useState } from 'react';
import type { AdminApi, Method, Payment, ShopDetail } from './api';
import type { Go, Screen } from './AdminApp';
import { METHOD_LABEL, STATUS_LABEL, actionText, dateTime, day, dayLong, endLabel, errorText, parseTl, providerLabel, relative, tl, tlInput } from './format';
import { SmsUsageCard } from './SmsUsage';
import { CopyButton, Field, Loading, Modal, PageHead, PaymentBadge, StatusBadge, useLoad } from './ui';

type Dialog = 'payment' | 'trial' | 'grace' | 'suspend' | 'plan' | 'password' | { refund: Payment } | null;
const BACK: Record<Screen, string> = { dukkanlar: 'Dükkânlar', abonelikler: 'Abonelikler', odemeler: 'Ödemeler', planlar: 'Planlar', ekran: 'Sıra ekranı', sistem: 'Sistem' };

export function ShopDetailScreen({ api, shopId, go, back }: { api: AdminApi; shopId: string; go: Go; back: Screen }) {
  const d = useLoad(() => api.shop(shopId), [api, shopId]);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!d.data) return <Loading error={d.error} onRetry={d.reload} />;
  const x = d.data;
  const sub = x.subscription;
  const owner = x.users.find((u) => u.role === 'OWNER');
  // Deneme süresi: denemedeki ya da hiç ödememiş / süresi tamamen bitmiş dükkâna. Ödemesi gecikene "ek süre" verilir.
  const later = (s: string | null) => !!s && Date.parse(s) > Date.now();
  const canTrial = !later(sub.currentPeriodEnd) && !later(sub.graceEndsAt);

  const done = (detail: ShopDetail, msg: string) => {
    d.set(detail);
    setDialog(null);
    setToast(msg);
    setTimeout(() => setToast(null), 4000);
  };

  const quick = async (fn: () => Promise<ShopDetail>, msg: string) => {
    setBusy(true);
    setError(null);
    try {
      done(await fn(), msg);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHead
        back={{ label: BACK[back], onClick: () => go({ shopId: null }) }}
        title={
          <span className="a-title-row">
            {x.shop.name} <StatusBadge status={sub.status} suspended={sub.suspended} />
          </span>
        }
      >
        <a className="a-btn a-btn-secondary" href={`/${x.shop.slug}`} target="_blank" rel="noreferrer">
          Müşteri sayfası ↗
        </a>
        <button type="button" className="a-btn a-btn-dark" onClick={() => setDialog('payment')}>
          Ödeme kaydet
        </button>
      </PageHead>

      {toast && (
        <p className="a-toast" role="status">
          {toast}
        </p>
      )}
      {error && (
        <p className="a-error" role="alert">
          {error}
        </p>
      )}

      <div className="a-detail">
        <div className="a-col">
          <section className="a-card a-pad" aria-labelledby="h-sub">
            <h2 id="h-sub" className="a-card-title">
              Abonelik
            </h2>
            <div className="a-sub-head">
              <div>
                <span className="a-big">{sub.suspended ? 'Askıda' : STATUS_LABEL[sub.status]}</span>
                <span className="a-muted">
                  {endLabel(sub.end)}
                  {sub.end.at && ` · ${relative(sub.end.at)}`}
                </span>
              </div>
              <div className="a-plan-pill">
                <span className="a-muted">Plan</span>
                <strong>{sub.plan ? sub.plan.name : 'Seçilmedi'}</strong>
                {sub.plan && (
                  <span className="a-muted">
                    {tl(sub.plan.priceMinor)} / {sub.plan.intervalMonths === 1 ? 'ay' : `${sub.plan.intervalMonths} ay`}
                  </span>
                )}
              </div>
            </div>
            {sub.status === 'PASSIVE' && (
              <p className="a-warn">
                {sub.suspended
                  ? `${dayLong(sub.suspendedAt)} tarihinde askıya alındı. Müşteriler online randevu alamıyor; mevcut randevular ve hatırlatmalar sürüyor.`
                  : 'Süresi doldu. Müşteriler online randevu alamıyor; mevcut randevular ve hatırlatmalar sürüyor.'}
              </p>
            )}
            {sub.status === 'PAST_DUE' && <p className="a-warn">Dönem bitti, ödeme bekleniyor. Ek süre bitene kadar ({day(sub.graceEndsAt)}) online randevu açık.</p>}
            <dl className="a-dl a-dl-cols">
              <dt>Deneme bitişi</dt>
              <dd>{day(sub.trialEndsAt)}</dd>
              <dt>Ücretli dönem</dt>
              <dd>{sub.currentPeriodEnd ? `${day(sub.currentPeriodStart)} – ${day(sub.currentPeriodEnd)}` : '—'}</dd>
              <dt>Ek süre sonu</dt>
              <dd>{day(sub.graceEndsAt)}</dd>
            </dl>
            <div className="a-actions">
              {canTrial && (
                <button type="button" className="a-btn a-btn-secondary" onClick={() => setDialog('trial')}>
                  Deneme süresi ver
                </button>
              )}
              {sub.currentPeriodEnd && (sub.status === 'PAST_DUE' || (sub.status === 'PASSIVE' && !sub.suspended)) && (
                <button type="button" className="a-btn a-btn-secondary" onClick={() => setDialog('grace')}>
                  Ek süre ver
                </button>
              )}
              <button type="button" className="a-btn a-btn-secondary" onClick={() => setDialog('plan')}>
                Planı değiştir
              </button>
              {sub.suspended ? (
                <button type="button" className="a-btn a-btn-secondary" disabled={busy} onClick={() => quick(() => api.subscription(shopId, { action: 'RESUME' }), 'Askıdan alındı.')}>
                  Askıdan al
                </button>
              ) : (
                <button type="button" className="a-btn a-btn-danger" onClick={() => setDialog('suspend')}>
                  Askıya al
                </button>
              )}
            </div>
          </section>

          <SmsUsageCard u={x.usage.sms} api={api} shopId={shopId} planName={x.subscription.plan?.name ?? null} onChanged={done} />

          <section className="a-card" aria-labelledby="h-pay">
            <h2 id="h-pay" className="a-card-title a-pad-x">
              Ödemeler
            </h2>
            <div className="a-scroll">
              <table className="a-table">
                <thead>
                  <tr>
                    <th scope="col">Tarih</th>
                    <th scope="col" className="num">
                      Tutar
                    </th>
                    <th scope="col">Dönem</th>
                    <th scope="col">Yöntem</th>
                    <th scope="col">Durum</th>
                    <th scope="col">
                      <span className="a-sr">İşlem</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {x.payments.map((p) => (
                    <tr key={p.id}>
                      <td>{day(p.paidAt ?? p.createdAt)}</td>
                      <td className="num">{tl(p.amountMinor)}</td>
                      <td>{p.periodStart ? `${day(p.periodStart)} – ${day(p.periodEnd)}` : '—'}</td>
                      <td>
                        {providerLabel(p)}
                        {(p.note || p.invoiceNo) && <span className="a-sub block">{[p.invoiceNo && `Fatura ${p.invoiceNo}`, p.note].filter(Boolean).join(' · ')}</span>}
                      </td>
                      <td>
                        <PaymentBadge status={p.status} reason={p.failureReason} />
                        {p.status === 'REFUNDED' && p.failureReason && <span className="a-sub block">{p.failureReason}</span>}
                      </td>
                      <td className="num">
                        {p.status === 'PAID' && (
                          <button type="button" className="a-link-btn" onClick={() => setDialog({ refund: p })}>
                            İade
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                  {x.payments.length === 0 && (
                    <tr>
                      <td colSpan={6} className="a-muted-cell">
                        Henüz ödeme yok.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <section className="a-card a-pad" aria-labelledby="h-audit">
            <h2 id="h-audit" className="a-card-title">
              Geçmiş
            </h2>
            <ol className="a-timeline">
              {x.audit.map((a) => (
                <li key={a.id}>
                  <span className="a-time">{dateTime(a.at)}</span>
                  <span>
                    {actionText(a)}
                    <span className="a-sub block">{a.actor ? a.actor.name : 'Sistem'}</span>
                  </span>
                </li>
              ))}
              {x.audit.length === 0 && <li className="a-muted">Kayıt yok.</li>}
            </ol>
          </section>
        </div>

        <div className="a-col a-col-side">
          <section className="a-card a-pad" aria-labelledby="h-shop">
            <h2 id="h-shop" className="a-card-title">
              Dükkân
            </h2>
            <dl className="a-dl">
              <dt>Adres</dt>
              <dd>
                <a href={`/${x.shop.slug}`} target="_blank" rel="noreferrer">
                  /{x.shop.slug}
                </a>{' '}
                · QR {x.shop.shortCode}
              </dd>
              <dt>Sahibi</dt>
              <dd>
                {owner ? (
                  <>
                    {owner.name}
                    <span className="a-sub block">{owner.email}</span>
                    <span className="a-sub block">Son giriş: {owner.lastLoginAt ? dateTime(owner.lastLoginAt) : 'hiç girmedi'}</span>
                  </>
                ) : (
                  '—'
                )}
              </dd>
              <dt>Telefon</dt>
              <dd>{x.shop.phone ?? '—'}</dd>
              <dt>Açılış</dt>
              <dd>{dayLong(x.shop.createdAt)}</dd>
              <dt>Çalışanlar</dt>
              <dd>{x.staff.filter((s) => s.isActive).map((s) => s.name).join(', ') || '—'}</dd>
              <dt>Bildirim kanalı</dt>
              <dd>{x.shop.notifyChannels.map((c) => (c === 'WHATSAPP' ? 'WhatsApp' : c === 'WEB_PUSH' ? 'Web bildirimi' : 'SMS')).join(' → ')}</dd>
            </dl>
            <label className="a-switch-row">
              <input
                type="checkbox"
                role="switch"
                checked={x.shop.isPublished}
                disabled={busy}
                onChange={(e) => {
                  const on = e.target.checked;
                  void quick(async () => {
                    await api.setPublished(shopId, on);
                    return api.shop(shopId);
                  }, on ? 'Müşteri sayfası yayında.' : 'Müşteri sayfası yayından kaldırıldı (adres "bulunamadı" gösterir).');
                }}
              />
              <span>
                Müşteri sayfası yayında
                <small>Kapatılırsa adres ve QR "bulunamadı" gösterir.</small>
              </span>
            </label>
            {owner && (
              <button type="button" className="a-btn a-btn-secondary a-btn-block" onClick={() => setDialog('password')}>
                Sahibe yeni geçici şifre
              </button>
            )}
          </section>

          <section className="a-card a-pad" aria-labelledby="h-usage">
            <h2 id="h-usage" className="a-card-title">
              Kullanım
            </h2>
            <div className="a-mini-stats">
              <div>
                <strong>{x.usage.appointmentsThisMonth}</strong>
                <span>bu ay randevu</span>
              </div>
              <div>
                <strong>{x.usage.upcoming}</strong>
                <span>yaklaşan randevu</span>
              </div>
              <div>
                <strong>{x.usage.customers}</strong>
                <span>müşteri</span>
              </div>
              <div>
                <strong>{x.usage.services}</strong>
                <span>hizmet</span>
              </div>
            </div>
            <dl className="a-dl">
              <dt>Son 30 gün</dt>
              <dd>
                {x.usage.last30.completed} tamamlandı · {x.usage.last30.noShow} gelmedi · {x.usage.last30.canceled} iptal
              </dd>
            </dl>
            {x.usage.services === 0 && <p className="a-warn">Henüz hizmet eklenmemiş: müşteri sayfasında seçilecek hizmet yok.</p>}
          </section>
        </div>
      </div>

      {dialog === 'payment' && <PaymentDialog api={api} detail={x} onClose={() => setDialog(null)} onDone={(det) => done(det, 'Ödeme kaydedildi, dönem uzatıldı.')} />}
      {(dialog === 'trial' || dialog === 'grace') && (
        <DaysDialog
          kind={dialog}
          detail={x}
          onClose={() => setDialog(null)}
          onSubmit={(days) => api.subscription(shopId, { action: dialog === 'trial' ? 'EXTEND_TRIAL' : 'EXTEND_GRACE', days })}
          onDone={(det, days) => done(det, dialog === 'trial' ? `${days} gün deneme süresi verildi.` : `Ek süre ${days} gün uzatıldı.`)}
        />
      )}
      {dialog === 'suspend' && <SuspendDialog onClose={() => setDialog(null)} onSubmit={(reason) => api.subscription(shopId, { action: 'SUSPEND', reason })} onDone={(det) => done(det, 'Askıya alındı: online randevu kapandı.')} />}
      {dialog === 'plan' && <PlanDialog api={api} detail={x} onClose={() => setDialog(null)} onDone={(det) => done(det, 'Plan değişti.')} />}
      {dialog === 'password' && <PasswordDialog api={api} shopId={shopId} onClose={() => setDialog(null)} />}
      {dialog && typeof dialog === 'object' && 'refund' in dialog && (
        <RefundDialog
          api={api}
          payment={dialog.refund}
          latest={!!sub.currentPeriodEnd && dialog.refund.periodEnd === sub.currentPeriodEnd}
          onClose={() => setDialog(null)}
          onDone={(det) => done(det, 'Ödeme iade edildi.')}
        />
      )}
    </>
  );
}

// ───────────────────────── pencereler ─────────────────────────

function useSubmit<T>(fn: () => Promise<T>, onDone: (r: T) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      onDone(await fn());
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, submit };
}

function Actions({ busy, label, disabled, onClose, danger }: { busy: boolean; label: string; disabled?: boolean; onClose: () => void; danger?: boolean }) {
  return (
    <div className="a-form-actions">
      <button type="button" className="a-btn a-btn-secondary" onClick={onClose}>
        Vazgeç
      </button>
      <button type="submit" className={`a-btn ${danger ? 'a-btn-danger-solid' : 'a-btn-dark'}`} disabled={busy || disabled}>
        {busy ? 'Bekle…' : label}
      </button>
    </div>
  );
}

function addMonths(d: Date, n: number) {
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n + 1, 0)).getUTCDate();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, Math.min(d.getUTCDate(), last), d.getUTCHours(), d.getUTCMinutes()));
}

/** Sunucudaki kuralın önizlemesi: yeni dönem nereden başlar. */
function previewStart(sub: ShopDetail['subscription']): Date {
  const now = Date.now();
  const after = (s: string | null) => !!s && Date.parse(s) > now;
  if (sub.currentPeriodEnd && (after(sub.currentPeriodEnd) || after(sub.graceEndsAt))) return new Date(sub.currentPeriodEnd);
  if (sub.rawStatus === 'TRIAL' && after(sub.trialEndsAt)) return new Date(sub.trialEndsAt!);
  return new Date(now);
}

function PaymentDialog({ api, detail, onClose, onDone }: { api: AdminApi; detail: ShopDetail; onClose: () => void; onDone: (d: ShopDetail) => void }) {
  const plans = useLoad(() => api.plans(), [api]);
  const current = detail.subscription.plan;
  const [planId, setPlanId] = useState(current?.id ?? '');
  const plan = plans.data?.plans.find((p) => p.id === planId) ?? (current?.id === planId ? current : null);
  const [months, setMonths] = useState(String(current?.intervalMonths ?? 1));
  const [amount, setAmount] = useState(current ? tlInput(current.priceMinor) : '');
  const [method, setMethod] = useState<Method>('HAVALE');
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' }).format(new Date());
  const [paidOn, setPaidOn] = useState(today);
  const [invoiceNo, setInvoiceNo] = useState('');
  const [note, setNote] = useState('');

  const m = Math.max(1, Math.min(36, Number(months) || 1));
  const amountMinor = parseTl(amount);
  const start = previewStart(detail.subscription);
  const end = addMonths(start, m);
  const pickPlan = (id: string) => {
    setPlanId(id);
    const p = plans.data?.plans.find((x) => x.id === id);
    if (p) {
      setMonths(String(p.intervalMonths));
      setAmount(tlInput(p.priceMinor));
    }
  };
  const s = useSubmit(
    () =>
      api.recordPayment(detail.shop.id, {
        months: m,
        amountMinor: amountMinor!,
        method,
        planId: planId || null,
        // Seçilen gün bugünse şimdiki an; geçmiş bir günse o günün öğlesi (İstanbul)
        paidAt: paidOn === today ? null : new Date(`${paidOn}T12:00:00+03:00`).toISOString(),
        invoiceNo: invoiceNo.trim() || null,
        note: note.trim() || null,
      }),
    (r) => onDone(r.detail),
  );

  return (
    <Modal title="Ödeme kaydet" onClose={onClose} wide>
      <form
        className="a-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (amountMinor) void s.submit();
        }}
      >
        <p className="a-muted">Havale, nakit gibi elle alınan ödemeler içindir. Kaydedince dönem uzar ve dükkân Aktif olur (askıdaysa askıdan da alınır).</p>
        <div className="a-row3">
          <Field label="Plan">
            <select value={planId} onChange={(e) => pickPlan(e.target.value)}>
              <option value="">Plansız</option>
              {plans.data?.plans
                .filter((p) => p.isActive || p.id === current?.id)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </select>
          </Field>
          <Field label="Kaç ay">
            <input
              type="number"
              min={1}
              max={36}
              value={months}
              onChange={(e) => {
                setMonths(e.target.value);
                const n = Number(e.target.value);
                if (plan && n >= 1) setAmount(tlInput(Math.round((plan.priceMinor * n) / plan.intervalMonths)));
              }}
            />
          </Field>
          <Field label="Tutar (₺)" hint={amount && !amountMinor ? <span className="a-error-inline">Örn. 499 ya da 499,90</span> : undefined}>
            <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required aria-invalid={!!amount && !amountMinor} />
          </Field>
        </div>
        <div className="a-row3">
          <Field label="Yöntem">
            <select value={method} onChange={(e) => setMethod(e.target.value as Method)}>
              {(Object.keys(METHOD_LABEL) as Method[]).map((k) => (
                <option key={k} value={k}>
                  {METHOD_LABEL[k]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Ödeme günü">
            <input type="date" value={paidOn} max={today} onChange={(e) => setPaidOn(e.target.value || today)} />
          </Field>
          <Field label="Fatura no (isteğe bağlı)">
            <input value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} maxLength={60} />
          </Field>
        </div>
        <Field label="Not (isteğe bağlı)">
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="Ör. Aralık havalesi, dekont no" />
        </Field>
        <p className="a-preview">
          Yeni dönem: <strong>{dayLong(start.toISOString())}</strong> – <strong>{dayLong(end.toISOString())}</strong>
          {amountMinor ? ` · ${tl(amountMinor)}` : ''}
          {start.getTime() > Date.now() + 60_000 && <span className="a-sub block">Mevcut süre bitince başlar; dükkân gün kaybetmez.</span>}
        </p>
        {s.error && (
          <p className="a-error" role="alert">
            {s.error}
          </p>
        )}
        <Actions busy={s.busy} label="Ödemeyi kaydet" disabled={!amountMinor} onClose={onClose} />
      </form>
    </Modal>
  );
}

function DaysDialog({ kind, detail, onClose, onSubmit, onDone }: {
  kind: 'trial' | 'grace';
  detail: ShopDetail;
  onClose: () => void;
  onSubmit: (days: number) => Promise<ShopDetail>;
  onDone: (d: ShopDetail, days: number) => void;
}) {
  const [days, setDays] = useState('14');
  const n = Number(days);
  const s = useSubmit(() => onSubmit(n), (r) => onDone(r, n));
  const base = kind === 'trial' ? detail.subscription.trialEndsAt : detail.subscription.graceEndsAt;
  const from = base && Date.parse(base) > Date.now() ? Date.parse(base) : Date.now();
  return (
    <Modal title={kind === 'trial' ? 'Deneme süresi ver' : 'Ek süre ver'} onClose={onClose}>
      <form
        className="a-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (n >= 1) void s.submit();
        }}
      >
        <p className="a-muted">
          {kind === 'trial'
            ? 'Deneme sürüyorsa bitişine eklenir, bittiyse bugünden başlar. Pasif dükkân yeniden online randevu almaya başlar.'
            : 'Ödeme bekleme süresi uzar; bu sürede online randevu açık kalır.'}
        </p>
        <div className="a-chips">
          {[7, 14, 30].map((v) => (
            <button key={v} type="button" aria-pressed={days === String(v)} onClick={() => setDays(String(v))}>
              {v} gün
            </button>
          ))}
        </div>
        <Field label="Gün">
          <input type="number" min={1} max={365} value={days} onChange={(e) => setDays(e.target.value)} />
        </Field>
        {n >= 1 && <p className="a-preview">Yeni bitiş: {dayLong(new Date(from + n * 86_400_000).toISOString())}</p>}
        {s.error && (
          <p className="a-error" role="alert">
            {s.error}
          </p>
        )}
        <Actions busy={s.busy} label="Uygula" disabled={!(n >= 1 && n <= 365)} onClose={onClose} />
      </form>
    </Modal>
  );
}

function SuspendDialog({ onClose, onSubmit, onDone }: { onClose: () => void; onSubmit: (reason: string) => Promise<ShopDetail>; onDone: (d: ShopDetail) => void }) {
  const [reason, setReason] = useState('');
  const s = useSubmit(() => onSubmit(reason.trim()), onDone);
  return (
    <Modal title="Askıya al" onClose={onClose}>
      <form
        className="a-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (reason.trim().length >= 3) void s.submit();
        }}
      >
        <p className="a-muted">Müşteriler bu dükkândan online randevu alamaz (sayfada "şu anda randevu almıyor" görünür). Alınmış randevular ve hatırlatmaları sürer; ödenmiş süre silinmez, askıdan alınınca kaldığı yerden devam eder.</p>
        <Field label="Neden (geçmişte görünür)">
          <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} required placeholder="Ör. Ödeme itirazı, dükkânın isteği" />
        </Field>
        {s.error && (
          <p className="a-error" role="alert">
            {s.error}
          </p>
        )}
        <Actions busy={s.busy} label="Askıya al" danger disabled={reason.trim().length < 3} onClose={onClose} />
      </form>
    </Modal>
  );
}

function PlanDialog({ api, detail, onClose, onDone }: { api: AdminApi; detail: ShopDetail; onClose: () => void; onDone: (d: ShopDetail) => void }) {
  const plans = useLoad(() => api.plans(), [api]);
  const [planId, setPlanId] = useState(detail.subscription.plan?.id ?? '');
  const s = useSubmit(() => api.subscription(detail.shop.id, { action: 'CHANGE_PLAN', planId: planId || null }), onDone);
  return (
    <Modal title="Planı değiştir" onClose={onClose}>
      <form
        className="a-form"
        onSubmit={(e) => {
          e.preventDefault();
          void s.submit();
        }}
      >
        <p className="a-muted">Tarihler değişmez; yeni fiyat bir sonraki ödemede uygulanır.</p>
        <div className="a-radio-list">
          {plans.data?.plans
            .filter((p) => p.isActive || p.id === detail.subscription.plan?.id)
            .map((p) => (
              <label key={p.id} className="a-radio">
                <input type="radio" name="plan" checked={planId === p.id} onChange={() => setPlanId(p.id)} />
                <span>
                  <strong>{p.name}</strong> · {tl(p.priceMinor)} / {p.intervalMonths === 1 ? 'ay' : `${p.intervalMonths} ay`}
                  <small>
                    {p.maxStaff} çalışana kadar · ayda {p.smsQuotaMonthly} SMS
                  </small>
                </span>
              </label>
            ))}
          <label className="a-radio">
            <input type="radio" name="plan" checked={planId === ''} onChange={() => setPlanId('')} />
            <span>Plansız</span>
          </label>
        </div>
        {s.error && (
          <p className="a-error" role="alert">
            {s.error}
          </p>
        )}
        <Actions busy={s.busy} label="Kaydet" disabled={planId === (detail.subscription.plan?.id ?? '')} onClose={onClose} />
      </form>
    </Modal>
  );
}

function RefundDialog({ api, payment, latest, onClose, onDone }: { api: AdminApi; payment: Payment; latest: boolean; onClose: () => void; onDone: (d: ShopDetail) => void }) {
  const [reason, setReason] = useState('');
  const [rollback, setRollback] = useState(latest);
  const s = useSubmit(() => api.refund(payment.id, reason.trim(), rollback), (r) => onDone(r.detail));
  return (
    <Modal title={`İade: ${tl(payment.amountMinor)}`} onClose={onClose}>
      <form
        className="a-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (reason.trim().length >= 3) void s.submit();
        }}
      >
        <p className="a-muted">Parayı geri ödemeyi bankadan ya da ödeme sağlayıcısından ayrıca yapın; burada yalnızca kayıt düşülür.</p>
        <Field label="Neden">
          <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} required />
        </Field>
        <label className="a-check">
          <input type="checkbox" checked={rollback} disabled={!latest} onChange={(e) => setRollback(e.target.checked)} />
          <span>
            Bu ödemenin dönemini de geri al ({day(payment.periodStart)} – {day(payment.periodEnd)})
            {!latest && <small>Yalnızca en son ödeme için yapılabilir.</small>}
          </span>
        </label>
        {s.error && (
          <p className="a-error" role="alert">
            {s.error}
          </p>
        )}
        <Actions busy={s.busy} label="İade et" danger disabled={reason.trim().length < 3} onClose={onClose} />
      </form>
    </Modal>
  );
}

function PasswordDialog({ api, shopId, onClose }: { api: AdminApi; shopId: string; onClose: () => void }) {
  const [result, setResult] = useState<{ email: string; password: string } | null>(null);
  const s = useSubmit(() => api.resetOwnerPassword(shopId), setResult);
  return (
    <Modal title="Sahibe yeni geçici şifre" onClose={onClose}>
      {result ? (
        <div className="a-form">
          <p className="a-muted">Eski şifre artık geçmez. Bu şifre bir daha gösterilmez.</p>
          <dl className="a-dl">
            <dt>E-posta</dt>
            <dd>{result.email}</dd>
            <dt>Geçici şifre</dt>
            <dd>
              <code className="a-secret">{result.password}</code>
            </dd>
          </dl>
          <div className="a-form-actions">
            <CopyButton text={`E-posta: ${result.email}\nGeçici şifre: ${result.password}\nGiriş: ${location.origin}/panel`} label="Kopyala" />
            <button type="button" className="a-btn a-btn-dark" onClick={onClose}>
              Tamam
            </button>
          </div>
        </div>
      ) : (
        <form
          className="a-form"
          onSubmit={(e) => {
            e.preventDefault();
            void s.submit();
          }}
        >
          <p className="a-muted">Sahibin mevcut şifresi hemen geçersiz olur. Yeni şifreyi ona güvenli bir yoldan iletin.</p>
          {s.error && (
            <p className="a-error" role="alert">
              {s.error}
            </p>
          )}
          <Actions busy={s.busy} label="Şifre oluştur" onClose={onClose} />
        </form>
      )}
    </Modal>
  );
}
