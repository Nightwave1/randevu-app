import { useCallback, useEffect, useState } from 'react';
import { ApiError, errorText } from '../api';
import { money, moneyInput, parseMoney } from '../format';
import { deleteService, getCatalog, orderServices, panelErrorText, saveService } from './api';
import type { Catalog, CatalogService, Me } from './api';
import { Modal } from './dialogs';

/** Berberlerde en sık hizmetler: fiyatsız öneri, sahibi fiyatı kendi yazar. */
const PRESETS: { name: string; durationMin: number }[] = [
  { name: 'Saç kesimi', durationMin: 30 },
  { name: 'Sakal', durationMin: 20 },
  { name: 'Saç ve sakal', durationMin: 45 },
  { name: 'Çocuk saç kesimi', durationMin: 20 },
  { name: 'Yıkama ve fön', durationMin: 15 },
  { name: 'Saç boyama', durationMin: 60 },
];
const DURATIONS = [15, 20, 30, 45, 60, 90];

export const fail = (e: unknown) => panelErrorText(e, errorText);

/** Katalog yükleme ve hata / bildirim gösterimi; iki ekran da kullanır. */
export function useCatalog(token: string, onUnauthorized: () => void) {
  const [data, setData] = useState<Catalog | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await getCatalog(token));
      setError(null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) onUnauthorized();
      else setError(fail(e));
    }
  }, [token, onUnauthorized]);
  useEffect(() => {
    void load();
  }, [load]);
  const say = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((t) => (t === msg ? null : t)), 4000);
  }, []);
  return { data, error, load, toast, say };
}

export function ServicesScreen({ token, me, onChanged, onUnauthorized }: { token: string; me: Me; onChanged: () => void; onUnauthorized: () => void }) {
  const { data, error, load, toast, say } = useCatalog(token, onUnauthorized);
  const [editing, setEditing] = useState<CatalogService | { preset: { name: string; durationMin: number } | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const isOwner = me.user.role === 'OWNER';

  if (!data) return <div className="p-screen"><div className="p-loading">{error ?? 'Hizmetler yükleniyor…'}</div></div>;

  const active = data.services.filter((s) => s.isActive);
  const inactive = data.services.filter((s) => !s.isActive);
  const staffName = (id: string) => data.staff.find((m) => m.id === id)?.name ?? '?';
  const after = async (msg: string) => {
    await load();
    onChanged();
    say(msg);
  };

  const move = async (i: number, dir: -1 | 1) => {
    const ids = active.map((s) => s.id);
    [ids[i], ids[i + dir]] = [ids[i + dir], ids[i]];
    setBusy(true);
    try {
      await orderServices(token, [...ids, ...inactive.map((s) => s.id)]);
      await after('Sıra değişti; müşteri sayfasında da böyle görünür.');
    } catch (e) {
      say(fail(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="p-screen">
      <header className="p-head">
        <div className="p-head-text">
          <h1>Hizmetler ve fiyatlar</h1>
          <span>Müşteri sayfasında bu sırayla görünür · fiyat değişikliği yeni randevulara uygulanır</span>
        </div>
        {isOwner && data.services.length > 0 && (
          <div className="p-head-actions">
            <button type="button" className="p-btn p-btn-dark" onClick={() => setEditing({ preset: null })}>
              Hizmet ekle
            </button>
          </div>
        )}
      </header>
      {!isOwner && (
        <p className="p-readonly" role="note">
          Hizmetleri ve fiyatları dükkân sahibi değiştirir; sen görüntüleyebilirsin.
        </p>
      )}

      <div className="p-content">
        {data.services.length === 0 ? (
          <section className="p-card p-empty">
            <h2>Henüz hizmet yok</h2>
            <p className="p-muted">
              Müşterin önce hizmet seçer, sonra berberi ve saati. {isOwner ? 'Aşağıdan birine dokunup fiyatını yaz ya da kendi hizmetini ekle.' : 'Hizmetleri dükkân sahibi ekler.'}
            </p>
            {isOwner && (
              <>
                <div className="p-chips">
                  {PRESETS.map((p) => (
                    <button key={p.name} type="button" className="p-chip" onClick={() => setEditing({ preset: p })}>
                      {p.name} · {p.durationMin} dk
                    </button>
                  ))}
                </div>
                <button type="button" className="p-btn p-btn-dark" onClick={() => setEditing({ preset: null })}>
                  Kendi hizmetini ekle
                </button>
              </>
            )}
          </section>
        ) : (
          <ul className="p-list" aria-label="Satıştaki hizmetler">
            {active.map((s, i) => (
              <li key={s.id} className="p-item">
                <button type="button" className="p-item-main" onClick={() => isOwner && setEditing(s)} disabled={!isOwner} aria-label={isOwner ? `${s.name}: düzenle` : undefined}>
                  <span className="p-item-title">
                    {s.name}
                    <span className="p-item-meta">{s.durationMin} dk</span>
                  </span>
                  <span className="p-item-sub">{s.staffIds ? s.staffIds.map(staffName).join(', ') : 'Herkes yapar'}</span>
                  {!s.bookable && <span className="p-item-warn">Yapan aktif çalışan yok: müşteri sayfasında görünmüyor</span>}
                </button>
                <span className="p-price">{money(s.priceMinor, data.shop.currency)}</span>
                {isOwner && (
                  <span className="p-order">
                    <button type="button" className="p-icon-btn" aria-label={`${s.name}: yukarı taşı`} disabled={busy || i === 0} onClick={() => void move(i, -1)}>
                      ↑
                    </button>
                    <button type="button" className="p-icon-btn" aria-label={`${s.name}: aşağı taşı`} disabled={busy || i === active.length - 1} onClick={() => void move(i, 1)}>
                      ↓
                    </button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}

        {inactive.length > 0 && (
          <details className="p-card p-inactive">
            <summary>Satış dışı ({inactive.length})</summary>
            <ul className="p-list">
              {inactive.map((s) => (
                <li key={s.id} className="p-item muted">
                  <button type="button" className="p-item-main" onClick={() => isOwner && setEditing(s)} disabled={!isOwner}>
                    <span className="p-item-title">
                      {s.name}
                      <span className="p-item-meta">{s.durationMin} dk</span>
                    </span>
                    <span className="p-item-sub">Müşteri sayfasında görünmüyor</span>
                  </button>
                  <span className="p-price">{money(s.priceMinor, data.shop.currency)}</span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>

      {editing && (
        <ServiceForm
          token={token}
          catalog={data}
          service={'id' in editing ? editing : null}
          preset={'preset' in editing ? editing.preset : null}
          onClose={() => setEditing(null)}
          onSaved={async (msg) => {
            setEditing(null);
            await after(msg);
          }}
        />
      )}
      {toast && (
        <div className="p-toast" role="status">
          <span>{toast}</span>
        </div>
      )}
    </div>
  );
}

function ServiceForm({ token, catalog, service, preset, onClose, onSaved }: {
  token: string;
  catalog: Catalog;
  service: CatalogService | null;
  preset: { name: string; durationMin: number } | null;
  onClose: () => void;
  onSaved: (msg: string) => void;
}) {
  const [name, setName] = useState(service?.name ?? preset?.name ?? '');
  const [duration, setDuration] = useState(String(service?.durationMin ?? preset?.durationMin ?? 30));
  const [price, setPrice] = useState(service ? moneyInput(service.priceMinor) : '');
  const [everyone, setEveryone] = useState(service ? service.staffIds === null : true);
  const [picked, setPicked] = useState<Set<string>>(new Set(service?.staffIds ?? []));
  const [isActive, setIsActive] = useState(service?.isActive ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const activeStaff = catalog.staff.filter((m) => m.isActive);
  // Listede kalan pasif çalışanlar gizli ama korunur (geri dönerse yine yapar)
  const keptInactive = (service?.staffIds ?? []).filter((id) => !activeStaff.some((m) => m.id === id));
  const minutes = Number(duration);
  const priceMinor = parseMoney(price);
  const durationOk = Number.isInteger(minutes) && minutes >= 5 && minutes <= 480 && minutes % 5 === 0;
  const valid = name.trim().length >= 2 && durationOk && priceMinor !== null && (everyone || picked.size > 0);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await saveService(token, service?.id ?? null, {
        name: name.trim(),
        durationMin: minutes,
        priceMinor: priceMinor!,
        isActive,
        staffIds: everyone ? null : [...picked, ...keptInactive],
      });
      onSaved(service ? `${name.trim()} kaydedildi.` : `${name.trim()} eklendi; müşteri sayfasında görünüyor.`);
    } catch (e) {
      setError(fail(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await deleteService(token, service!.id);
      onSaved(`${service!.name} silindi.`);
    } catch (e) {
      setError(fail(e));
      setConfirmDelete(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal labelledBy="p-svc-title" onClose={onClose} wide>
      <form
        className="p-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) void submit();
        }}
      >
        <h2 id="p-svc-title">{service ? 'Hizmeti düzenle' : 'Hizmet ekle'}</h2>
        <label className="p-field">
          <span>Hizmetin adı</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required placeholder="Ör. Saç kesimi" />
        </label>

        <fieldset className="p-fieldset">
          <legend>Süre</legend>
          <div className="p-chips">
            {DURATIONS.map((d) => (
              <button key={d} type="button" className="p-chip" aria-pressed={minutes === d} onClick={() => setDuration(String(d))}>
                {d} dk
              </button>
            ))}
            <label className="p-inline-num">
              <span className="p-sr">Başka süre (dakika)</span>
              <input type="number" min={5} max={480} step={5} value={duration} onChange={(e) => setDuration(e.target.value)} aria-invalid={!durationOk || undefined} />
              <span aria-hidden="true">dk</span>
            </label>
          </div>
          {!durationOk && <span className="p-error">5 ile 480 arasında, 5'in katı bir süre yaz.</span>}
        </fieldset>

        <label className="p-field">
          <span>Fiyat</span>
          <span className="p-money">
            <span aria-hidden="true">₺</span>
            <input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="Ör. 400 ya da 399,90" aria-invalid={(price !== '' && priceMinor === null) || undefined} required />
          </span>
          {service && priceMinor !== null && priceMinor !== service.priceMinor && service.appointments > 0 && (
            <small className="p-hint">Alınmış randevular eski fiyatla kalır; yeni fiyat bundan sonraki randevulara uygulanır.</small>
          )}
        </label>

        <fieldset className="p-fieldset">
          <legend>Kimler yapar?</legend>
          <label className="p-radio">
            <input type="radio" name="who" checked={everyone} onChange={() => setEveryone(true)} />
            <span>
              Herkes
              <small>Sonradan eklenen çalışanlar da yapar.</small>
            </span>
          </label>
          <label className="p-radio">
            <input
              type="radio"
              name="who"
              checked={!everyone}
              onChange={() => {
                setEveryone(false);
                if (picked.size === 0) setPicked(new Set(activeStaff.map((m) => m.id)));
              }}
            />
            <span>Yalnızca seçtiklerim</span>
          </label>
          {!everyone && (
            <div className="p-chips p-indent">
              {activeStaff.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className="p-chip"
                  aria-pressed={picked.has(m.id)}
                  onClick={() => {
                    const next = new Set(picked);
                    if (next.has(m.id)) next.delete(m.id);
                    else next.add(m.id);
                    setPicked(next);
                  }}
                >
                  {m.name}
                </button>
              ))}
              {picked.size === 0 && <span className="p-error">En az bir kişi seç.</span>}
            </div>
          )}
        </fieldset>

        {service && (
          <div className="p-switch-row">
            <span>
              <strong>Satışta</strong>
              <small>Kapatılırsa müşteri sayfasında görünmez; alınmış randevular sürer.</small>
            </span>
            <button type="button" className="p-switch" role="switch" aria-checked={isActive} aria-label="Satışta" onClick={() => setIsActive(!isActive)}>
              <span />
            </button>
          </div>
        )}

        {error && (
          <p className="p-error" role="alert">
            {error}
          </p>
        )}
        <div className="p-form-actions">
          <button type="button" className="p-btn p-btn-secondary" onClick={onClose}>
            Vazgeç
          </button>
          <button type="submit" className="p-btn p-btn-dark" disabled={!valid || busy}>
            {busy ? 'Kaydediliyor…' : service ? 'Kaydet' : 'Ekle'}
          </button>
        </div>
        {service &&
          (service.appointments === 0 ? (
            confirmDelete ? (
              <div className="p-confirm">
                <span>{service.name} silinsin mi?</span>
                <button type="button" className="p-btn p-btn-danger" disabled={busy} onClick={() => void remove()}>
                  Evet, sil
                </button>
                <button type="button" className="p-link" onClick={() => setConfirmDelete(false)}>
                  Vazgeç
                </button>
              </div>
            ) : (
              <button type="button" className="p-link p-link-danger" onClick={() => setConfirmDelete(true)}>
                Hizmeti sil
              </button>
            )
          ) : (
            <p className="p-muted">Bu hizmetle {service.appointments} randevu alınmış; silinemez. Kaldırmak için "Satışta" anahtarını kapat.</p>
          ))}
      </form>
    </Modal>
  );
}
