import { useState } from 'react';
import { dative, genitive } from '../format';
import { conflictsOf, deleteStaff, disableStaffAccount, orderStaff, saveStaff, setStaffAccount } from './api';
import type { Catalog, CatalogStaff, Conflict, Me } from './api';
import { ConflictBox, Modal } from './dialogs';
import { fail, useCatalog } from './Services';

const initial = (name: string) => name.trim().charAt(0).toLocaleUpperCase('tr-TR');

export function StaffScreen({ token, me, onChanged, onUnauthorized, onOpenCalendar }: {
  token: string;
  me: Me;
  onChanged: () => void;
  onUnauthorized: () => void;
  onOpenCalendar: () => void;
}) {
  const { data, error, load, toast, say } = useCatalog(token, onUnauthorized);
  const [editing, setEditing] = useState<CatalogStaff | 'new' | null>(null);
  const [busy, setBusy] = useState(false);
  const isOwner = me.user.role === 'OWNER';

  if (!data) return <div className="p-screen"><div className="p-loading">{error ?? 'Çalışanlar yükleniyor…'}</div></div>;

  const active = data.staff.filter((m) => m.isActive);
  const inactive = data.staff.filter((m) => !m.isActive);
  const activeServices = data.services.filter((s) => s.isActive);
  const full = data.plan !== null && data.activeStaff >= data.plan.maxStaff;
  const after = async (msg: string) => {
    await load();
    onChanged();
    say(msg);
  };

  const move = async (i: number, dir: -1 | 1) => {
    const ids = active.map((m) => m.id);
    [ids[i], ids[i + dir]] = [ids[i + dir], ids[i]];
    setBusy(true);
    try {
      await orderStaff(token, [...ids, ...inactive.map((m) => m.id)]);
      await after('Sıra değişti; müşteri sayfasında da böyle görünür.');
    } catch (e) {
      say(fail(e));
    } finally {
      setBusy(false);
    }
  };

  const servicesText = (m: CatalogStaff) => {
    if (activeServices.length === 0) return 'Henüz hizmet yok';
    if (m.serviceIds.length === 0) return null;
    if (m.serviceIds.length === activeServices.length) return 'Bütün hizmetler';
    return activeServices.filter((s) => m.serviceIds.includes(s.id)).map((s) => s.name).join(', ');
  };

  const row = (m: CatalogStaff, i: number, list: CatalogStaff[]) => {
    const svc = servicesText(m);
    return (
      <li key={m.id} className={`p-item${m.isActive ? '' : ' muted'}`}>
        <span className="p-avatar" style={{ background: m.color ?? '#4A5568' }} aria-hidden="true">
          {initial(m.name)}
        </span>
        <button type="button" className="p-item-main" onClick={() => isOwner && setEditing(m)} disabled={!isOwner} aria-label={isOwner ? `${m.name}: düzenle` : undefined}>
          <span className="p-item-title">
            {m.name}
            {m.isOwner && <span className="p-badge">Dükkân sahibi</span>}
            {!m.isActive && <span className="p-badge grey">Pasif</span>}
          </span>
          {svc ? <span className="p-item-sub">{svc}</span> : <span className="p-item-warn">Hiçbir hizmeti yapmıyor: müşteriler bu kişiyi seçemez</span>}
          <span className="p-item-sub">
            {m.isOwner
              ? 'Panel: dükkân sahibi hesabı'
              : m.account?.isActive
                ? `Panel: ${m.account.email}${m.account.temporary ? ' · ilk girişte şifresini belirleyecek' : ''}`
                : 'Panel girişi yok'}
          </span>
        </button>
        <span className="p-item-side">{m.upcoming > 0 ? `${m.upcoming} yaklaşan randevu` : ''}</span>
        {isOwner && m.isActive && (
          <span className="p-order">
            <button type="button" className="p-icon-btn" aria-label={`${m.name}: yukarı taşı`} disabled={busy || i === 0} onClick={() => void move(i, -1)}>
              ↑
            </button>
            <button type="button" className="p-icon-btn" aria-label={`${m.name}: aşağı taşı`} disabled={busy || i === list.length - 1} onClick={() => void move(i, 1)}>
              ↓
            </button>
          </span>
        )}
      </li>
    );
  };

  return (
    <div className="p-screen">
      <header className="p-head">
        <div className="p-head-text">
          <h1>Çalışanlar</h1>
          <span>
            {data.plan ? `${data.activeStaff} / ${data.plan.maxStaff} aktif çalışan · ${data.plan.name} planı` : `${data.activeStaff} aktif çalışan`} · müşteri sayfasında bu sırayla görünür
          </span>
        </div>
        {isOwner && (
          <div className="p-head-actions">
            <button type="button" className="p-btn p-btn-dark" disabled={full} onClick={() => setEditing('new')} title={full ? 'Plan sınırına ulaşıldı' : undefined}>
              Çalışan ekle
            </button>
          </div>
        )}
      </header>
      {!isOwner && (
        <p className="p-readonly" role="note">
          Çalışanları dükkân sahibi düzenler; sen görüntüleyebilirsin.
        </p>
      )}
      {isOwner && full && (
        <p className="p-readonly" role="note">
          {data.plan!.name} planı en fazla {data.plan!.maxStaff} aktif çalışana izin veriyor. Yeni çalışan için planını yükselt ya da birini pasife al.
        </p>
      )}

      <div className="p-content">
        <ul className="p-list" aria-label="Çalışanlar">
          {active.map((m, i) => row(m, i, active))}
        </ul>
        {inactive.length > 0 && (
          <details className="p-card p-inactive">
            <summary>Pasif ({inactive.length})</summary>
            <ul className="p-list">{inactive.map((m, i) => row(m, i, inactive))}</ul>
          </details>
        )}
        <p className="p-muted p-note">
          Bir çalışanın izin günlerini ve tatillerini{' '}
          <button type="button" className="p-link p-link-inline" onClick={onOpenCalendar}>
            Takvim
          </button>{' '}
          ekranında onun sekmesinden ayarlarsın.
        </p>
      </div>

      {editing && (
        <StaffForm
          token={token}
          tz={me.shop.timezone}
          catalog={data}
          staff={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={async (msg, keepOpen) => {
            if (!keepOpen) setEditing(null);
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

function StaffForm({ token, tz, catalog, staff, onClose, onSaved }: {
  token: string;
  tz: string;
  catalog: Catalog;
  staff: CatalogStaff | null;
  onClose: () => void;
  onSaved: (msg: string, keepOpen?: boolean) => void;
}) {
  const activeServices = catalog.services.filter((s) => s.isActive);
  const taken = new Set(catalog.staff.filter((m) => m.id !== staff?.id).map((m) => m.color));
  const firstFree = catalog.colors.find((c) => !taken.has(c)) ?? catalog.colors[0];
  const [name, setName] = useState(staff?.name ?? '');
  const [color, setColor] = useState<string | null>(staff ? staff.color : firstFree);
  const [isActive, setIsActive] = useState(staff?.isActive ?? true);
  // Yeni çalışan varsayılan olarak bütün hizmetleri yapar
  const [services, setServices] = useState<Set<string>>(new Set(staff ? staff.serviceIds : activeServices.map((s) => s.id)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<Conflict[] | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const valid = name.trim().length >= 2;

  const submit = async (policy: 'REJECT' | 'CANCEL_AND_NOTIFY' = 'REJECT') => {
    setBusy(true);
    setError(null);
    try {
      const r = await saveStaff(token, staff?.id ?? null, { name: name.trim(), color, isActive, serviceIds: [...services], policy });
      const canceled = 'canceled' in r && r.canceled ? ` · ${r.canceled} randevu iptal edildi, müşterilere haber verilecek` : '';
      onSaved(staff ? `${name.trim()} kaydedildi${canceled}.` : `${name.trim()} eklendi.`);
    } catch (e) {
      const c = conflictsOf(e);
      if (c) setConflicts(c);
      else setError(fail(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await deleteStaff(token, staff!.id);
      onSaved(`${staff!.name} silindi.`);
    } catch (e) {
      setError(fail(e));
      setConfirmDelete(false);
    } finally {
      setBusy(false);
    }
  };

  if (conflicts && staff) {
    return (
      <Modal labelledBy="p-dialog-title" onClose={onClose}>
        <ConflictBox
          title={`${staff.name} pasife alınıyor`}
          sub="Pasif çalışana yeni randevu alınmaz, panel girişi kapanır."
          message={`${genitive(staff.name)} ${conflicts.length} ileri tarihli randevusu var`}
          conflicts={conflicts}
          tz={tz}
          busy={busy}
          showDate
          allowKeep={false}
          onPick={() => void submit('CANCEL_AND_NOTIFY')}
          onBack={() => {
            setConflicts(null);
            setIsActive(true);
          }}
        />
      </Modal>
    );
  }

  return (
    <Modal labelledBy="p-staff-title" onClose={onClose} wide>
      <form
        className="p-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) void submit();
        }}
      >
        <h2 id="p-staff-title">{staff ? staff.name : 'Çalışan ekle'}</h2>
        <label className="p-field">
          <span>Adı (müşteri sayfasında görünür)</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} required placeholder="Ör. Emre" />
        </label>

        <fieldset className="p-fieldset">
          <legend>Renk (takvimde ve sıra ekranında)</legend>
          <div className="p-swatches" role="radiogroup" aria-label="Renk">
            {catalog.colors.map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={color === c}
                aria-label={`Renk ${c}${taken.has(c) ? ' (başka çalışanda)' : ''}`}
                className="p-swatch"
                style={{ background: c }}
                onClick={() => setColor(c)}
              >
                {color === c ? '✓' : ''}
              </button>
            ))}
          </div>
        </fieldset>

        <fieldset className="p-fieldset">
          <legend>Yaptığı hizmetler</legend>
          {activeServices.length === 0 ? (
            <span className="p-muted">Henüz hizmet yok. Hizmetler ekranından ekleyince burada seçebilirsin.</span>
          ) : (
            <div className="p-chips">
              {activeServices.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className="p-chip"
                  aria-pressed={services.has(s.id)}
                  onClick={() => {
                    const next = new Set(services);
                    if (next.has(s.id)) next.delete(s.id);
                    else next.add(s.id);
                    setServices(next);
                  }}
                >
                  {s.name}
                </button>
              ))}
            </div>
          )}
        </fieldset>

        {staff && (
          <div className="p-switch-row">
            <span>
              <strong>Çalışıyor</strong>
              <small>Kapatılırsa yeni randevu alınmaz ve panel girişi kapanır. Geçmiş kayıtları durur.</small>
            </span>
            <button type="button" className="p-switch" role="switch" aria-checked={isActive} aria-label="Çalışıyor" onClick={() => setIsActive(!isActive)}>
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
            {busy ? 'Kaydediliyor…' : staff ? 'Kaydet' : 'Ekle'}
          </button>
        </div>

        {staff && !staff.isOwner && staff.isActive && <AccountBox token={token} staff={staff} onChanged={(msg) => onSaved(msg, true)} />}

        {staff &&
          !staff.isOwner &&
          (staff.appointments === 0 ? (
            confirmDelete ? (
              <div className="p-confirm">
                <span>{staff.name} silinsin mi?</span>
                <button type="button" className="p-btn p-btn-danger" disabled={busy} onClick={() => void remove()}>
                  Evet, sil
                </button>
                <button type="button" className="p-link" onClick={() => setConfirmDelete(false)}>
                  Vazgeç
                </button>
              </div>
            ) : (
              <button type="button" className="p-link p-link-danger" onClick={() => setConfirmDelete(true)}>
                Çalışanı sil
              </button>
            )
          ) : (
            <p className="p-muted">Geçmiş randevuları olduğu için silinmez; ayrıldıysa "Çalışıyor" anahtarını kapat.</p>
          ))}
      </form>
    </Modal>
  );
}

/** Çalışanın panel girişi: açar, yeni geçici şifre verir ya da kapatır. Şifre bir kez gösterilir. */
function AccountBox({ token, staff, onChanged }: { token: string; staff: CatalogStaff; onChanged: (msg: string) => void }) {
  // Pencere açıkken yapılan değişiklik burada tutulur (liste arkada yenilenir)
  const [acct, setAcct] = useState<{ email: string; temporary: boolean } | null>(staff.account?.isActive ? staff.account : null);
  const has = acct !== null;
  const [email, setEmail] = useState(staff.account?.email ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ email: string; password: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const open = async (addr: string) => {
    setBusy(true);
    setError(null);
    try {
      const r = await setStaffAccount(token, staff.id, addr);
      setResult(r);
      setAcct({ email: r.email, temporary: true });
      onChanged(has ? `${staff.name} için yeni geçici şifre oluşturuldu.` : `${staff.name} için panel girişi açıldı.`);
    } catch (e) {
      setError(fail(e));
    } finally {
      setBusy(false);
    }
  };
  const close = async () => {
    setBusy(true);
    setError(null);
    try {
      await disableStaffAccount(token, staff.id);
      setResult(null);
      setAcct(null);
      onChanged(`${staff.name} artık panele giremez.`);
    } catch (e) {
      setError(fail(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="p-account" aria-labelledby="p-acc-title">
      <h3 id="p-acc-title">Panel girişi</h3>
      <p className="p-muted">Çalışan kendi telefonundan takvimi ve sırayı görür, müşteri durumlarını işaretler; ayarları değiştiremez.</p>
      {result ? (
        <div className="p-secret-box" role="status">
          <span>
            Bu bilgileri {dative(staff.name)} ilet. Şifre bir daha gösterilmez; ilk girişte kendi şifresini belirleyecek.
          </span>
          <dl>
            <dt>Adres</dt>
            <dd>{location.origin}/panel</dd>
            <dt>E-posta</dt>
            <dd>{result.email}</dd>
            <dt>Geçici şifre</dt>
            <dd>
              <code>{result.password}</code>
            </dd>
          </dl>
          <button
            type="button"
            className="p-btn p-btn-secondary"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(`Berber paneli: ${location.origin}/panel\nE-posta: ${result.email}\nGeçici şifre: ${result.password}`);
                setCopied(true);
              } catch {
                /* pano izni yok: metin ekranda seçilebilir */
              }
            }}
          >
            {copied ? 'Kopyalandı' : 'Bilgileri kopyala'}
          </button>
        </div>
      ) : has ? (
        <div className="p-account-row">
          <span>
            <strong>{acct!.email}</strong>
            {acct!.temporary && <small>Henüz kendi şifresini belirlemedi.</small>}
          </span>
          <button type="button" className="p-btn p-btn-secondary" disabled={busy} onClick={() => void open(acct!.email)}>
            Yeni geçici şifre
          </button>
          <button type="button" className="p-link p-link-danger" disabled={busy} onClick={() => void close()}>
            Girişi kapat
          </button>
        </div>
      ) : (
        <div className="p-account-row">
          <label className="p-field p-grow">
            <span>E-posta</span>
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={200} placeholder="calisan@ornek.com" />
          </label>
          <button type="button" className="p-btn p-btn-secondary" disabled={busy || !/\S+@\S+\.\S+/.test(email)} onClick={() => void open(email.trim())}>
            Giriş aç
          </button>
        </div>
      )}
      {error && (
        <p className="p-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
