import { useState } from 'react';
import type { AdminApi, Plan } from './api';
import { errorText, parseTl, tl, tlInput } from './format';
import { Field, Loading, Modal, PageHead, useLoad } from './ui';

export function PlansScreen({ api }: { api: AdminApi }) {
  const list = useLoad(() => api.plans(), [api]);
  const [editing, setEditing] = useState<Plan | 'new' | null>(null);
  return (
    <>
      <PageHead title="Planlar">
        <button type="button" className="a-btn a-btn-dark" onClick={() => setEditing('new')}>
          Yeni plan
        </button>
      </PageHead>
      <p className="a-lead">Fiyat değişikliği mevcut dükkânların tarihlerine dokunmaz; bir sonraki ödemede uygulanır. Satıştan kaldırılan plan yeni dükkâna verilemez, kullananlarda kalır.</p>
      {list.data ? (
        <div className="a-card a-scroll">
          <table className="a-table">
            <thead>
              <tr>
                <th scope="col">Plan</th>
                <th scope="col" className="num">
                  Fiyat
                </th>
                <th scope="col">Dönem</th>
                <th scope="col" className="num">
                  Çalışan sınırı
                </th>
                <th scope="col" className="num">
                  Aylık SMS
                </th>
                <th scope="col" className="num">
                  Dükkân
                </th>
                <th scope="col">Durum</th>
                <th scope="col">
                  <span className="a-sr">İşlem</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.data.plans.map((p) => (
                <tr key={p.id}>
                  <th scope="row">
                    <div className="a-shopcell">
                      <span className="a-shopname">{p.name}</span>
                      <span className="a-sub">{p.code}</span>
                    </div>
                  </th>
                  <td className="num">{tl(p.priceMinor)}</td>
                  <td>{p.intervalMonths === 1 ? 'Aylık' : p.intervalMonths === 12 ? 'Yıllık' : `${p.intervalMonths} ay`}</td>
                  <td className="num">{p.maxStaff}</td>
                  <td className="num">{p.smsQuotaMonthly}</td>
                  <td className="num">{p.shops ?? 0}</td>
                  <td>{p.isActive ? <span className="a-badge s-active">Satışta</span> : <span className="a-badge s-passive">Satış dışı</span>}</td>
                  <td className="num">
                    <button type="button" className="a-link-btn" onClick={() => setEditing(p)}>
                      Düzenle
                    </button>
                  </td>
                </tr>
              ))}
              {list.data.plans.length === 0 && (
                <tr>
                  <td colSpan={8} className="a-muted-cell">
                    Henüz plan yok.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      ) : (
        <Loading error={list.error} onRetry={list.reload} />
      )}
      {editing && (
        <PlanForm
          api={api}
          plan={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void list.reload();
          }}
        />
      )}
    </>
  );
}

function PlanForm({ api, plan, onClose, onSaved }: { api: AdminApi; plan: Plan | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(plan?.name ?? '');
  const [code, setCode] = useState(plan?.code ?? '');
  const [price, setPrice] = useState(plan ? tlInput(plan.priceMinor) : '');
  const [interval, setIntervalMonths] = useState(String(plan?.intervalMonths ?? 1));
  const [maxStaff, setMaxStaff] = useState(String(plan?.maxStaff ?? 1));
  const [sms, setSms] = useState(String(plan?.smsQuotaMonthly ?? 0));
  const [active, setActive] = useState(plan?.isActive ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const priceMinor = parseTl(price);
  const valid = name.trim().length >= 2 && /^[a-z0-9-]{2,30}$/.test(code) && priceMinor !== null && Number(interval) >= 1 && Number(maxStaff) >= 1 && Number(sms) >= 0;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.savePlan(plan?.id ?? null, {
        code,
        name: name.trim(),
        priceMinor: priceMinor!,
        intervalMonths: Number(interval),
        maxStaff: Number(maxStaff),
        smsQuotaMonthly: Number(sms),
        isActive: active,
      });
      onSaved();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={plan ? `Plan: ${plan.name}` : 'Yeni plan'} onClose={onClose} wide>
      <form
        className="a-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) void submit();
        }}
      >
        <div className="a-row2">
          <Field label="Ad">
            <input
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (!plan)
                  setCode(
                    e.target.value
                      .toLocaleLowerCase('tr-TR')
                      .replace(/ç/g, 'c').replace(/ğ/g, 'g').replace(/ı/g, 'i').replace(/ö/g, 'o').replace(/ş/g, 's').replace(/ü/g, 'u')
                      .replace(/[^a-z0-9]+/g, '-')
                      .replace(/^-|-$/g, '')
                      .slice(0, 30),
                  );
              }}
              required
              maxLength={60}
            />
          </Field>
          <Field label="Kod" hint="Kayıtlarda ve ödeme sağlayıcısında kullanılır; küçük harf, rakam, tire.">
            <input value={code} onChange={(e) => setCode(e.target.value.toLowerCase())} required maxLength={30} />
          </Field>
        </div>
        <div className="a-row3">
          <Field label="Fiyat (₺)" hint={price && priceMinor === null ? <span className="a-error-inline">Örn. 499 ya da 499,90</span> : undefined}>
            <input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} required />
          </Field>
          <Field label="Dönem">
            <select value={interval} onChange={(e) => setIntervalMonths(e.target.value)}>
              <option value="1">Aylık</option>
              <option value="3">3 aylık</option>
              <option value="6">6 aylık</option>
              <option value="12">Yıllık</option>
            </select>
          </Field>
          <Field label="Çalışan sınırı">
            <input type="number" min={1} max={100} value={maxStaff} onChange={(e) => setMaxStaff(e.target.value)} />
          </Field>
        </div>
        <div className="a-row2">
          <Field label="Aylık SMS kotası" hint="Pakete dahil SMS; aşım panelde görünür.">
            <input type="number" min={0} max={100000} value={sms} onChange={(e) => setSms(e.target.value)} />
          </Field>
          <label className="a-check a-check-pad">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
            <span>
              Satışta
              <small>Kapatılırsa yeni dükkâna verilemez; kullananlarda kalır.</small>
            </span>
          </label>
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
            {busy ? 'Kaydediliyor…' : 'Kaydet'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
