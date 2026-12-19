import { useState } from 'react';
import type { AdminApi, ShopDetail, SmsUsage } from './api';
import { errorText, monthLabel, percentOf } from './format';
import { BarChart, Modal } from './ui';

const nf = new Intl.NumberFormat('tr-TR');
const day = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'long', timeZone: 'Europe/Istanbul' });

/**
 * Süper Admin → dükkân: bu ayın SMS kullanımı ve dükkânın aylık SMS hakkı. Hakkı Süper Admin dükkâna özel verebilir
 * ya da planın kotası geçerli olur. Hak bitince hatırlatma / onay / iptal SMS'i gitmez; doğrulama kodları gider.
 * Hakka sayılan: bu SMS'ler (uzun mesaj 2–3 SMS) ve doğrulama kodları. WhatsApp ve bildirim hakka girmez.
 * Doluluk çubuğunun rengi durumu taşır (rahat → %80'den sonra dolmak üzere → bitti), durum yazıyla da söylenir.
 */
export function SmsUsageCard({ u, api, shopId, planName, onChanged }: { u: SmsUsage; api: AdminApi; shopId: string; planName: string | null; onChanged: (d: ShopDetail, msg: string) => void }) {
  const [editing, setEditing] = useState(false);
  const b = u.breakdown;
  const level = u.level ?? 'none';
  const pct = u.quota ? Math.round((u.used / u.quota) * 100) : null;
  const state =
    u.quota === null
      ? 'SMS hakkı tanımlı değil: sınır yok. "Değiştir" ile bu dükkâna hak ver.'
      : u.quota === 0
        ? 'Bu dükkânın SMS hakkı yok: hatırlatma ve onay SMS\'i gönderilmiyor.'
        : level === 'over'
          ? `Hak bitti: hatırlatma ve onay SMS'i gönderilmiyor${u.over > 0 ? ` (doğrulama kodlarıyla ${nf.format(u.over)} SMS fazla)` : ''}.`
          : level === 'warn'
            ? `Hakkın ${percentOf(pct ?? 0)} kullanıldı, ${nf.format(u.remaining ?? 0)} SMS kaldı.`
            : `${nf.format(u.remaining ?? 0)} SMS kaldı.`;
  const forecast = u.exhaustsAt
    ? `Bu hızla hak ${day.format(new Date(u.exhaustsAt))} civarında biter.`
    : u.projected !== null && level !== 'over'
      ? `Bu hızla ay sonunda yaklaşık ${nf.format(u.projected)} SMS.`
      : null;
  const longParts = b.notificationParts - (b.reminders + b.confirmations + b.cancellations);
  const source = u.source === 'shop' ? 'bu dükkâna özel' : u.source === 'plan' ? `${planName ?? 'plan'} planından` : null;

  return (
    <section className="a-card a-pad" aria-labelledby="h-sms">
      <div className="a-card-head">
        <h2 id="h-sms" className="a-card-title">
          SMS kullanımı · {monthLabel(u.month, true)}
        </h2>
        <button type="button" className="a-btn a-btn-secondary a-btn-sm" onClick={() => setEditing(true)}>
          Değiştir
        </button>
      </div>
      <div className="a-sms-figure">
        <strong>{nf.format(u.used)}</strong>
        <span>
          {u.quota === null ? 'SMS · aylık hak yok' : `/ ${nf.format(u.quota)} SMS aylık hak`}
          {source && (
            <>
              {' '}
              <span className={`a-sms-source ${u.source}`}>{source}</span>
            </>
          )}
        </span>
      </div>
      {u.quota !== null && u.quota > 0 && (
        <div
          className={`a-meter ${level}`}
          role="meter"
          aria-label="Bu ay kullanılan SMS hakkı"
          aria-valuemin={0}
          aria-valuemax={u.quota}
          aria-valuenow={Math.min(u.used, u.quota)}
          aria-valuetext={`${nf.format(u.used)} / ${nf.format(u.quota)} SMS`}
        >
          <span style={{ width: `${Math.min(100, (u.used / u.quota) * 100)}%` }} />
        </div>
      )}
      <p className={`a-sms-state ${level}`}>
        {level === 'over' || level === 'warn' ? (
          <span aria-hidden="true" className="a-sms-icon">
            !
          </span>
        ) : level === 'ok' ? (
          <span aria-hidden="true" className="a-sms-icon">
            ✓
          </span>
        ) : null}
        {state}
      </p>
      {forecast && <p className="a-muted a-sms-forecast">{forecast}</p>}

      <dl className="a-dl a-sms-dl">
        <dt>Hatırlatma</dt>
        <dd>{nf.format(b.reminders)} mesaj (24 saat ve 1 saat önce)</dd>
        <dt>Onay</dt>
        <dd>{nf.format(b.confirmations)} mesaj</dd>
        <dt>İptal bilgisi</dt>
        <dd>{nf.format(b.cancellations)} mesaj</dd>
        <dt>Doğrulama kodu</dt>
        <dd>{nf.format(b.otp)} SMS (müşteri telefonunu doğrularken; hak bitse de gider)</dd>
        {longParts > 0 && (
          <>
            <dt>Uzun mesaj</dt>
            <dd>+{nf.format(longParts)} SMS (155 karakteri geçen mesaj 2–3 SMS sayılır)</dd>
          </>
        )}
        {b.blockedByQuota > 0 && (
          <>
            <dt>Gönderilmeyen</dt>
            <dd className="a-sms-blocked">{nf.format(b.blockedByQuota)} SMS (hak bittiği için)</dd>
          </>
        )}
        <dt>Hakka girmeyen</dt>
        <dd>
          {nf.format(b.whatsapp)} WhatsApp · {nf.format(b.push)} bildirim (ücretsiz)
          {b.savedByPush > 0 && ` · bildirim gittiği için ${nf.format(b.savedByPush)} SMS gönderilmedi`}
        </dd>
      </dl>

      <BarChart
        bars={u.history.map((h) => ({
          key: h.month,
          label: monthLabel(h.month),
          title: monthLabel(h.month, true),
          value: h.used,
          note: u.quota ? (h.used >= u.quota ? 'hak doldu' : `hakkın ${percentOf((h.used / u.quota) * 100)}`) : undefined,
        }))}
        format={(v) => `${nf.format(v)} SMS`}
        formatAxis={(v) => nf.format(v)}
        caption="Son 6 ayda hakka sayılan SMS"
        height={180}
        reference={u.quota ? { value: u.quota, label: `Hak ${nf.format(u.quota)}` } : undefined}
      />
      {editing && (
        <QuotaDialog
          u={u}
          planName={planName}
          onClose={() => setEditing(false)}
          onSubmit={(q) => api.setSmsQuota(shopId, q)}
          onDone={(d, q) => {
            setEditing(false);
            onChanged(d, q === null ? 'SMS hakkı planın kotasına döndü.' : `Aylık SMS hakkı ${nf.format(q)} olarak ayarlandı.`);
          }}
        />
      )}
    </section>
  );
}

const PRESETS = [0, 100, 250, 500, 1000, 2000];

function QuotaDialog({ u, planName, onClose, onSubmit, onDone }: {
  u: SmsUsage;
  planName: string | null;
  onClose: () => void;
  onSubmit: (quota: number | null) => Promise<ShopDetail>;
  onDone: (d: ShopDetail, quota: number | null) => void;
}) {
  const [mode, setMode] = useState<'plan' | 'shop'>(u.source === 'shop' || u.planQuota === null ? 'shop' : 'plan');
  const [text, setText] = useState(u.source === 'shop' && u.quota !== null ? String(u.quota) : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const value = /^\d{1,7}$/.test(text.trim()) ? Number(text.trim()) : null;
  const next = mode === 'plan' ? u.planQuota : value;
  const valid = mode === 'plan' ? u.planQuota !== null : value !== null && value <= 1_000_000;
  const unchanged = mode === 'plan' ? u.source === 'plan' : u.source === 'shop' && u.quota === value;
  const left = next === null ? null : next - u.used;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const q = mode === 'plan' ? null : value;
      onDone(await onSubmit(q), q);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Aylık SMS hakkı" onClose={onClose}>
      <form
        className="a-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && !unchanged) void submit();
        }}
      >
        <p className="a-muted">
          Dükkânın her ay kullanabileceği SMS. Hak bitince hatırlatma, onay ve iptal SMS'i gitmez; doğrulama kodları ve bildirimler gider. Değişiklik bu
          ay için de hemen geçerli olur.
        </p>
        <div className="a-radio-list">
          <label className="a-radio">
            <input type="radio" name="hak" checked={mode === 'plan'} onChange={() => setMode('plan')} disabled={u.planQuota === null} />
            <span>
              <strong>Planın kotası</strong>
              <small>{u.planQuota === null ? 'Dükkânın planı yok.' : `${planName ?? 'Plan'}: ayda ${nf.format(u.planQuota)} SMS`}</small>
            </span>
          </label>
          <label className="a-radio">
            <input type="radio" name="hak" checked={mode === 'shop'} onChange={() => setMode('shop')} />
            <span>
              <strong>Bu dükkâna özel</strong>
              <small>Plan değişse de bu sayı geçerli kalır.</small>
            </span>
          </label>
        </div>
        {mode === 'shop' && (
          <>
            <label className="a-field">
              <span>Ayda kaç SMS</span>
              <input
                inputMode="numeric"
                autoComplete="off"
                value={text}
                onChange={(e) => setText(e.target.value.replace(/[^\d]/g, ''))}
                placeholder="ör. 300"
                aria-invalid={text !== '' && !valid}
                autoFocus
              />
            </label>
            <div className="a-chips" role="group" aria-label="Hazır sayılar">
              {PRESETS.map((n) => (
                <button key={n} type="button" aria-pressed={value === n} onClick={() => setText(String(n))}>
                  {n === 0 ? 'SMS yok' : nf.format(n)}
                </button>
              ))}
            </div>
          </>
        )}
        {valid && next !== null && (
          <p className={`a-sms-preview ${left !== null && left <= 0 ? 'over' : ''}`} aria-live="polite">
            Bu ay {nf.format(u.used)} SMS kullanıldı:{' '}
            {left !== null && left > 0 ? `${nf.format(left)} SMS kalacak.` : next === 0 ? 'bu dükkândan hiç SMS gitmeyecek.' : 'hak dolu, SMS hemen duracak.'}
          </p>
        )}
        {error && (
          <p className="a-error" role="alert">
            {error}
          </p>
        )}
        <div className="a-form-actions">
          <button type="button" className="a-btn a-btn-secondary" onClick={onClose}>
            Vazgeç
          </button>
          <button type="submit" className="a-btn a-btn-dark" disabled={busy || !valid || unchanged}>
            {busy ? 'Bekle…' : 'Kaydet'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
