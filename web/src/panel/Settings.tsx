import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { encode, renderSVG } from 'uqr';
import { ApiError, errorText } from '../api';
import { prettyPhone } from '../format';
import { changeSlug, checkSlug, deleteLogo, getSettings, panelErrorText, resolveLocation, updateSettings, uploadLogo } from './api';
import type { Me, ResolvedLocation, Settings, SettingsPatch } from './api';

const fail = (e: unknown) => panelErrorText(e, errorText);

const LEADS: { v: number; label: string }[] = [
  { v: 0, label: 'Hemen' },
  { v: 15, label: '15 dk' },
  { v: 30, label: '30 dk' },
  { v: 60, label: '1 saat' },
  { v: 120, label: '2 saat' },
  { v: 180, label: '3 saat' },
  { v: 1440, label: '1 gün' },
];
const HORIZONS: { v: number; label: string }[] = [
  { v: 7, label: '1 hafta' },
  { v: 14, label: '2 hafta' },
  { v: 30, label: '1 ay' },
  { v: 60, label: '2 ay' },
  { v: 90, label: '3 ay' },
];
const STEPS = [10, 15, 20, 30, 60];

const leadText = (m: number) => (m === 0 ? 'hemen' : m % 1440 === 0 ? `${m / 1440} gün` : m % 60 === 0 ? `${m / 60} saat` : `${m} dakika`);

export function SettingsScreen({ token, me, onChanged, onUnauthorized }: { token: string; me: Me; onChanged: () => void; onUnauthorized: () => void }) {
  const [s, setS] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const isOwner = me.user.role === 'OWNER';

  useEffect(() => {
    getSettings(token)
      .then(setS)
      .catch((e) => (e instanceof ApiError && e.status === 401 ? onUnauthorized() : setError(fail(e))));
  }, [token, onUnauthorized]);

  const say = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((t) => (t === msg ? null : t)), 4000);
  }, []);
  const saved = useCallback(
    (next: Settings, msg: string) => {
      setS(next);
      onChanged();
      say(msg);
    },
    [onChanged, say],
  );

  if (!s)
    return (
      <div className="p-screen">
        <div className="p-loading">{error ?? 'Ayarlar yükleniyor…'}</div>
      </div>
    );

  return (
    <div className="p-screen">
      <header className="p-head">
        <div className="p-head-text">
          <h1>Dükkân ayarları</h1>
          <span>Değişiklikler müşteri sayfasına anında yansır</span>
        </div>
      </header>
      {!isOwner && (
        <p className="p-readonly" role="note">
          Ayarları dükkân sahibi değiştirir; müşteri bağlantısını ve QR kodunu buradan paylaşabilirsin.
        </p>
      )}
      <div className="p-settings">
        <div className="p-col">
          <InfoCard key={`i-${s.shop.name}-${s.shop.phone}-${s.shop.address}`} token={token} s={s} readOnly={!isOwner} onSaved={saved} />
          <LocationCard key={`l-${s.shop.latitude}-${s.shop.longitude}-${s.shop.mapsUrl}`} token={token} s={s} readOnly={!isOwner} onSaved={saved} />
          <RulesCard
            key={`r-${s.shop.bookingLeadMin}-${s.shop.bookingHorizonDays}-${s.shop.slotStepMin}`}
            token={token}
            s={s}
            readOnly={!isOwner}
            onSaved={saved}
          />
          <NotifyCard key={`n-${s.shop.notifyChannels.join()}-${s.shop.pushOnlyReminder1h}`} token={token} s={s} readOnly={!isOwner} onSaved={saved} sms={me.sms} />
        </div>
        <div className="p-col">
          <LinkCard token={token} s={s} readOnly={!isOwner} onSaved={saved} say={say} />
          <LogoCard token={token} s={s} readOnly={!isOwner} onSaved={saved} />
        </div>
      </div>
      {toast && (
        <div className="p-toast" role="status">
          <span>{toast}</span>
        </div>
      )}
    </div>
  );
}

type CardProps = {
  token: string;
  s: Settings;
  readOnly: boolean;
  onSaved: (s: Settings, msg: string) => void;
};

/** Kartın kaydetme düğmesi ve hatası: yalnızca değişiklik varken etkin. */
function useSave(token: string, onSaved: CardProps['onSaved']) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (patch: SettingsPatch, msg: string) => {
    setBusy(true);
    setError(null);
    try {
      onSaved(await updateSettings(token, patch), msg);
    } catch (e) {
      setError(fail(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, save };
}

function SaveRow({
  dirty,
  busy,
  valid,
  error,
  readOnly,
  onReset,
}: {
  dirty: boolean;
  busy: boolean;
  valid: boolean;
  error: string | null;
  readOnly: boolean;
  onReset: () => void;
}) {
  if (readOnly) return null;
  return (
    <>
      {error && (
        <p className="p-error" role="alert">
          {error}
        </p>
      )}
      <div className="p-save-row">
        {dirty && (
          <button type="button" className="p-link" onClick={onReset}>
            Geri al
          </button>
        )}
        <button type="submit" className="p-btn p-btn-dark" disabled={!dirty || !valid || busy}>
          {busy ? 'Kaydediliyor…' : 'Kaydet'}
        </button>
      </div>
    </>
  );
}

// ───────────────────────── bilgiler ─────────────────────────

function InfoCard({ token, s, readOnly, onSaved }: CardProps) {
  const init = {
    name: s.shop.name,
    phone: s.shop.phone ? prettyPhone(s.shop.phone) : '',
    address: s.shop.address ?? '',
  };
  const [f, setF] = useState(init);
  const { busy, error, save } = useSave(token, onSaved);
  const dirty = f.name.trim() !== init.name || f.phone.trim() !== init.phone || f.address.trim() !== init.address;
  const valid = f.name.trim().length >= 2;
  return (
    <section className="p-card p-set-card" aria-labelledby="set-info">
      <h2 id="set-info">Dükkân bilgileri</h2>
      <form
        className="p-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (dirty && valid)
            void save(
              {
                name: f.name.trim(),
                phone: f.phone.trim() || null,
                address: f.address.trim() || null,
              },
              'Dükkân bilgileri kaydedildi.',
            );
        }}
      >
        <label className="p-field">
          <span>Dükkânın adı</span>
          <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={60} required disabled={readOnly} />
          <small className="p-field-hint">Müşteri sayfasında ve SMS'lerde görünür.</small>
        </label>
        <label className="p-field">
          <span>Telefon</span>
          <input
            type="tel"
            value={f.phone}
            onChange={(e) => setF({ ...f, phone: e.target.value })}
            maxLength={30}
            placeholder="0212 555 66 77"
            disabled={readOnly}
          />
          <small className="p-field-hint">Müşteri sayfasındaki arama düğmesi bu numarayı arar. Cep ya da sabit hat.</small>
        </label>
        <label className="p-field">
          <span>Adres</span>
          <textarea
            value={f.address}
            onChange={(e) => setF({ ...f, address: e.target.value })}
            maxLength={200}
            rows={2}
            placeholder="Mahalle, cadde, no, ilçe"
            disabled={readOnly}
          />
          <small className="p-field-hint">Müşteri sayfasının başında ve randevu onayında görünür.</small>
        </label>
        <SaveRow dirty={dirty} busy={busy} valid={valid} error={error} readOnly={readOnly} onReset={() => setF(init)} />
      </form>
    </section>
  );
}

// ───────────────────────── logo ─────────────────────────

const LOGO_SIDE = 512;
const LOGO_MAX = 500 * 1024;

/** Seçilen resmi tarayıcıda en çok 512 piksele küçültür ve yeniden kodlar (WebP; desteklenmezse PNG, büyükse JPEG). */
async function shrinkImage(file: File): Promise<Blob> {
  if (file.size > 25 * 1024 * 1024) throw new Error('Resim çok büyük (en çok 25 MB). Daha küçük bir resim seç.');
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    try {
      await img.decode();
    } catch {
      throw new Error('Bu resim açılamadı. PNG, JPG ya da WebP bir resim seç.');
    }
    const w0 = img.naturalWidth || LOGO_SIDE;
    const h0 = img.naturalHeight || LOGO_SIDE;
    if (w0 < 16 || h0 < 16) throw new Error('Resim çok küçük (en az 16 piksel olmalı).');
    const encode = (canvas: HTMLCanvasElement, type: string, q?: number) => new Promise<Blob | null>((ok) => canvas.toBlob(ok, type, q));
    for (let side = LOGO_SIDE; side >= 128; side = Math.round(side * 0.75)) {
      const k = Math.min(1, side / Math.max(w0, h0));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(16, Math.round(w0 * k));
      canvas.height = Math.max(16, Math.round(h0 * k));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Tarayıcı resmi işleyemedi.');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const webp = await encode(canvas, 'image/webp', 0.9);
      const best = webp && webp.type === 'image/webp' ? webp : await encode(canvas, 'image/png');
      if (best && best.size <= LOGO_MAX) return best;
      // Fotoğraf gibi büyük resim: JPEG (saydamlık beyaz olur)
      ctx.globalCompositeOperation = 'destination-over';
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const jpeg = await encode(canvas, 'image/jpeg', 0.86);
      if (jpeg && jpeg.size <= LOGO_MAX) return jpeg;
    }
    throw new Error('Resim küçültülemedi. Daha sade bir resim seç.');
  } finally {
    URL.revokeObjectURL(url);
  }
}

function LogoCard({ token, s, readOnly, onSaved }: CardProps) {
  const [busy, setBusy] = useState<'up' | 'del' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const logo = s.shop.logoUrl;

  const pick = async (file: File) => {
    setBusy('up');
    setError(null);
    try {
      const image = await shrinkImage(file);
      onSaved(await uploadLogo(token, image), 'Logo kaydedildi. Müşteri sayfasında, sıra ekranında ve masa kartında görünür.');
    } catch (e) {
      setError(e instanceof ApiError ? fail(e) : e instanceof Error ? e.message : fail(e));
    } finally {
      setBusy(null);
      if (input.current) input.current.value = '';
    }
  };
  const remove = async () => {
    setBusy('del');
    setError(null);
    try {
      onSaved(await deleteLogo(token), 'Logo kaldırıldı.');
      setConfirm(false);
    } catch (e) {
      setError(fail(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="p-card p-set-card" aria-labelledby="set-logo">
      <h2 id="set-logo">Logo</h2>
      <div className="p-logo-row">
        <div className={`p-logo-preview${logo ? ' has-img' : ''}`}>
          {logo ? <img src={logo} alt={`${s.shop.name} logosu`} /> : <span>Logo yok</span>}
        </div>
        <div className="p-logo-side">
          <p className="p-muted">
            Müşteri sayfasının başında, randevu sayfasında, sıra ekranında (tablet ve TV) ve masa kartında görünür. Kare ya da yatay bir resim seç; 512 piksele
            küçültülür.
          </p>
          {!readOnly && (
            <div className="p-btn-row">
              <button type="button" className="p-btn p-btn-dark" disabled={busy !== null} onClick={() => input.current?.click()}>
                {busy === 'up' ? 'Yükleniyor…' : logo ? 'Logoyu değiştir' : 'Logo yükle'}
              </button>
              {logo &&
                (confirm ? (
                  <button type="button" className="p-btn p-btn-danger" disabled={busy !== null} onClick={() => void remove()}>
                    {busy === 'del' ? 'Kaldırılıyor…' : 'Evet, kaldır'}
                  </button>
                ) : (
                  <button type="button" className="p-btn p-btn-secondary" disabled={busy !== null} onClick={() => setConfirm(true)}>
                    Kaldır
                  </button>
                ))}
              <input
                ref={input}
                type="file"
                accept="image/*"
                hidden
                aria-label="Logo resmi"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void pick(f);
                }}
              />
            </div>
          )}
        </div>
      </div>
      {error && (
        <p className="p-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

// ───────────────────────── konum (Google Haritalar) ─────────────────────────

const embedUrl = (lat: number, lng: number) => `https://maps.google.com/maps?q=${lat},${lng}&z=16&hl=tr&output=embed`;
const openUrl = (lat: number, lng: number, mapsUrl: string | null) => mapsUrl ?? `https://www.google.com/maps/search/?api=1&query=${lat}%2C${lng}`;

function LocationCard({ token, s, readOnly, onSaved }: CardProps) {
  const saved = s.shop.latitude !== null && s.shop.longitude !== null ? { latitude: s.shop.latitude, longitude: s.shop.longitude, mapsUrl: s.shop.mapsUrl } : null;
  const [text, setText] = useState('');
  const [found, setFound] = useState<(ResolvedLocation & { from: 'link' | 'gps' }) | null>(null);
  const [busy, setBusy] = useState<'find' | 'gps' | 'save' | 'del' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState(false);
  const secure = typeof window !== 'undefined' && window.isSecureContext && 'geolocation' in navigator;

  const find = async () => {
    if (text.trim().length < 3) return setError('Google Haritalar bağlantısını ya da koordinatları yapıştır.');
    setBusy('find');
    setError(null);
    setFound(null);
    try {
      setFound({ ...(await resolveLocation(token, text.trim())), from: 'link' });
    } catch (e) {
      setError(fail(e));
    } finally {
      setBusy(null);
    }
  };
  const here = () => {
    setBusy('gps');
    setError(null);
    setFound(null);
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setBusy(null);
        const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
        setFound({ latitude: r6(p.coords.latitude), longitude: r6(p.coords.longitude), mapsUrl: null, name: null, from: 'gps' });
        if (p.coords.accuracy > 150) setError(`Konum yaklaşık ${Math.round(p.coords.accuracy)} metre sapmalı olabilir; haritada kontrol et.`);
      },
      (err) => {
        setBusy(null);
        setError(
          err.code === err.PERMISSION_DENIED
            ? 'Konum izni verilmedi. Tarayıcının adres çubuğundaki konum simgesinden izin ver ya da Google Haritalar bağlantısını yapıştır.'
            : 'Konum alınamadı. Google Haritalar bağlantısını yapıştırabilirsin.',
        );
      },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 },
    );
  };
  const save = async () => {
    if (!found) return;
    setBusy('save');
    setError(null);
    try {
      onSaved(
        await updateSettings(token, { location: { latitude: found.latitude, longitude: found.longitude, mapsUrl: found.mapsUrl } }),
        'Konum kaydedildi. Müşteri sayfasında harita ve "Yol tarifi al" görünür.',
      );
    } catch (e) {
      setError(fail(e));
      setBusy(null);
    }
  };
  const remove = async () => {
    setBusy('del');
    setError(null);
    try {
      onSaved(await updateSettings(token, { location: null }), 'Konum kaldırıldı.');
    } catch (e) {
      setError(fail(e));
      setBusy(null);
    }
  };

  const shown = found ?? saved;
  return (
    <section className="p-card p-set-card" aria-labelledby="set-loc">
      <h2 id="set-loc">Konum (Google Haritalar)</h2>
      <p className="p-muted">Müşteri sayfasında dükkânın haritası, "Yol tarifi al" ve "Haritada aç" düğmeleri çıkar; telefonda Google Haritalar açılır.</p>

      {shown ? (
        <div className={`p-map${found ? ' p-map-new' : ''}`}>
          <iframe src={embedUrl(shown.latitude, shown.longitude)} title="Dükkânın haritadaki yeri" loading="lazy" referrerPolicy="no-referrer-when-downgrade" />
        </div>
      ) : (
        <p className="p-note-box">Konum eklenmedi. Müşteri sayfasında yalnızca adres yazıyor{s.shop.address ? '; "Yol tarifi" adresle aranır' : ''}.</p>
      )}

      {found ? (
        <div className="p-map-found" role="status">
          <p>
            <strong>{found.name ?? (found.from === 'gps' ? 'Bulunduğun yer' : 'Bulunan yer')}</strong> · {found.latitude.toFixed(6)}, {found.longitude.toFixed(6)}
          </p>
          <p className="p-muted">Haritadaki işaret dükkânın üstündeyse kaydet.</p>
          <div className="p-btn-row">
            <button type="button" className="p-btn p-btn-secondary" disabled={busy !== null} onClick={() => setFound(null)}>
              Vazgeç
            </button>
            <button type="button" className="p-btn p-btn-dark" disabled={busy !== null} onClick={() => void save()}>
              {busy === 'save' ? 'Kaydediliyor…' : 'Bu konumu kaydet'}
            </button>
          </div>
        </div>
      ) : (
        saved && (
          <div className="p-map-saved">
            <span className="p-muted">
              Kayıtlı: {saved.latitude.toFixed(6)}, {saved.longitude.toFixed(6)}
              {saved.mapsUrl ? ' · Google bağlantısıyla' : ''}
            </span>
            <a className="p-link" href={openUrl(saved.latitude, saved.longitude, saved.mapsUrl)} target="_blank" rel="noopener noreferrer">
              Google Haritalar'da aç ↗
            </a>
          </div>
        )
      )}

      {!readOnly && !found && (
        <>
          <form
            className="p-form p-loc-form"
            onSubmit={(e) => {
              e.preventDefault();
              void find();
            }}
          >
            <label className="p-field">
              <span>{saved ? 'Konumu değiştir' : 'Google Haritalar bağlantısı ya da koordinat'}</span>
              <span className="p-loc-input">
                <input
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  placeholder="https://maps.app.goo.gl/… ya da 41.0082, 28.9784"
                  inputMode="url"
                  autoComplete="off"
                  maxLength={2000}
                />
                <button type="submit" className="p-btn p-btn-dark" disabled={busy !== null}>
                  {busy === 'find' ? 'Aranıyor…' : 'Bul'}
                </button>
              </span>
            </label>
          </form>
          <div className="p-btn-row">
            <button
              type="button"
              className="p-btn p-btn-secondary"
              disabled={busy !== null || !secure}
              title={secure ? undefined : 'Yalnızca güvenli (https) adreste ya da bu bilgisayarda çalışır'}
              onClick={here}
            >
              {busy === 'gps' ? 'Konum alınıyor…' : 'Bulunduğum yeri kullan'}
            </button>
            {saved &&
              (confirmDel ? (
                <button type="button" className="p-btn p-btn-danger" disabled={busy !== null} onClick={() => void remove()}>
                  {busy === 'del' ? 'Kaldırılıyor…' : 'Evet, konumu kaldır'}
                </button>
              ) : (
                <button type="button" className="p-btn p-btn-secondary" disabled={busy !== null} onClick={() => setConfirmDel(true)}>
                  Konumu kaldır
                </button>
              ))}
          </div>
          {!secure && <small className="p-field-hint">"Bulunduğum yeri kullan" yalnızca https adreste ya da bu bilgisayarda (localhost) çalışır.</small>}
          <details className="p-help">
            <summary>Bağlantıyı nasıl alırım?</summary>
            <ol>
              <li>Telefonda Google Haritalar'ı aç, dükkânını ara.</li>
              <li>
                <b>Paylaş</b>'a dokun, <b>Bağlantıyı kopyala</b>'yı seç.
              </li>
              <li>
                Buraya yapıştır, <b>Bul</b>'a bas; haritadaki işaret doğruysa <b>Bu konumu kaydet</b>.
              </li>
            </ol>
            <p>Dükkân Google'da kayıtlı değilse haritada dükkânın üstüne basılı tut (bilgisayarda sağ tıkla); çıkan koordinatları kopyalayıp yapıştır.</p>
          </details>
        </>
      )}
      {error && (
        <p className="p-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

// ───────────────────────── randevu kuralları ─────────────────────────

function Choices({
  label,
  value,
  options,
  onPick,
  disabled,
  unit,
}: {
  label: string;
  value: number;
  options: { v: number; label: string }[];
  onPick: (v: number) => void;
  disabled: boolean;
  unit: (v: number) => string;
}) {
  // Listede olmayan bir değer kayıtlıysa (ör. Süper Admin farklı ayarladıysa) o da seçili çip olarak görünür
  const list = options.some((o) => o.v === value) ? options : [...options, { v: value, label: unit(value) }].sort((a, b) => a.v - b.v);
  return (
    <fieldset className="p-fieldset">
      <legend>{label}</legend>
      <div className="p-chips">
        {list.map((o) => (
          <button key={o.v} type="button" className="p-chip" aria-pressed={value === o.v} disabled={disabled} onClick={() => onPick(o.v)}>
            {o.label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

function RulesCard({ token, s, readOnly, onSaved }: CardProps) {
  const init = {
    lead: s.shop.bookingLeadMin,
    horizon: s.shop.bookingHorizonDays,
    step: s.shop.slotStepMin,
  };
  const [f, setF] = useState(init);
  const { busy, error, save } = useSave(token, onSaved);
  const dirty = f.lead !== init.lead || f.horizon !== init.horizon || f.step !== init.step;
  const valid = f.lead < f.horizon * 1440;
  const example = useMemo(() => {
    const t = (ms: number, o: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat('tr-TR', {
        timeZone: s.shop.timezone,
        ...o,
      }).format(new Date(ms));
    const hm = (ms: number) => t(ms, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    const dm = (ms: number) => t(ms, { day: 'numeric', month: 'long' });
    const now = Date.now();
    const earliest = now + f.lead * 60_000;
    return {
      now: hm(now),
      earliest: dm(earliest) === dm(now) ? hm(earliest) : `${dm(earliest)} ${hm(earliest)}`,
      latest: dm(now + f.horizon * 864e5),
      horizon: HORIZONS.find((h) => h.v === f.horizon)?.label ?? `${f.horizon} gün`,
      grid: [0, 1, 2].map((i) => `${String(10 + Math.floor((i * f.step) / 60)).padStart(2, '0')}:${String((i * f.step) % 60).padStart(2, '0')}`).join(', '),
    };
  }, [f, s.shop.timezone]);

  return (
    <section className="p-card p-set-card" aria-labelledby="set-rules">
      <h2 id="set-rules">Randevu kuralları</h2>
      <form
        className="p-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (dirty && valid)
            void save(
              {
                bookingLeadMin: f.lead,
                bookingHorizonDays: f.horizon,
                slotStepMin: f.step,
              },
              'Randevu kuralları kaydedildi; müşteri sayfası yeni saatleri gösteriyor.',
            );
        }}
      >
        <Choices
          label="En erken: müşteri şu andan ne kadar sonrasına randevu alabilir?"
          value={f.lead}
          options={LEADS}
          onPick={(v) => setF({ ...f, lead: v })}
          disabled={readOnly}
          unit={(v) => leadText(v)}
        />
        <Choices
          label="En geç: kaç gün ilerisine kadar randevu alınabilir?"
          value={f.horizon}
          options={HORIZONS}
          onPick={(v) => setF({ ...f, horizon: v })}
          disabled={readOnly}
          unit={(v) => `${v} gün`}
        />
        <Choices
          label="Saat aralığı: müşteriye kaç dakikada bir saat gösterilsin?"
          value={f.step}
          options={STEPS.map((v) => ({ v, label: `${v} dk` }))}
          onPick={(v) => setF({ ...f, step: v })}
          disabled={readOnly}
          unit={(v) => `${v} dk`}
        />
        <p className="p-summary" aria-live="polite">
          {valid ? (
            <>
              {f.lead === 0 ? (
                <>Müşteri bugünün kalan boş saatlerine de randevu alabilir. </>
              ) : (
                <>
                  Müşteri en az <strong>{leadText(f.lead)}</strong> önceden randevu alabilir: şimdi saat {example.now}, yani {example.earliest} öncesi
                  seçilemez.{' '}
                </>
              )}
              En fazla <strong>{example.horizon}</strong> ilerisine ({example.latest} tarihine kadar) randevu alınabilir. Saatler {f.step} dakikada bir
              gösterilir (ör. {example.grid}). Çalışma saatlerin ve kapattığın aralıklar her zaman geçerlidir.
            </>
          ) : (
            <span className="p-error">En erken süre, en geç süreden kısa olmalı.</span>
          )}
        </p>
        <SaveRow dirty={dirty} busy={busy} valid={valid} error={error} readOnly={readOnly} onReset={() => setF(init)} />
      </form>
    </section>
  );
}

// ───────────────────────── bildirimler ─────────────────────────

function NotifyCard({ token, s, readOnly, onSaved, sms }: CardProps & { sms?: Me['sms'] }) {
  const init = { wa: s.shop.notifyChannels[0] === 'WHATSAPP', only1h: s.shop.pushOnlyReminder1h };
  const [f, setF] = useState(init);
  const { busy, error, save } = useSave(token, onSaved);
  const pushOn = s.channels.WEB_PUSH.available;
  const dirty = f.wa !== init.wa || f.only1h !== init.only1h;
  const paid = f.wa ? 'SMS / WhatsApp' : 'SMS';
  const waLive = s.channels.WHATSAPP.available;
  const submit = () => {
    const patch: SettingsPatch = {};
    if (f.wa !== init.wa) patch.notifyChannels = f.wa ? ['WHATSAPP', 'SMS'] : ['SMS'];
    if (f.only1h !== init.only1h) patch.pushOnlyReminder1h = f.only1h;
    const msg =
      f.only1h !== init.only1h && f.wa === init.wa
        ? f.only1h
          ? 'Bildirimi açık müşterilere 1 saat önceki hatırlatma yalnızca bildirimle gidecek.'
          : '1 saat önceki hatırlatma herkese yine SMS ile gidecek.'
        : f.wa
          ? 'Müşteriler randevu alırken WhatsApp ile SMS arasında seçecek.'
          : 'Mesajlar herkese SMS ile gidecek.';
    void save(patch, msg);
  };
  return (
    <section className="p-card p-set-card" aria-labelledby="set-notify">
      <h2 id="set-notify">Müşteri bildirimleri</h2>
      <p className="p-muted">Randevu alınınca onay, 24 saat ve 1 saat önce hatırlatma, dükkân iptal ederse bilgi gider.</p>
      <form
        className="p-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (dirty) submit();
        }}
      >
        <fieldset className="p-fieldset">
          <legend>Kanal</legend>
          <label className="p-radio">
            <input type="radio" name="kanal" checked={!f.wa} onChange={() => setF({ ...f, wa: false })} disabled={readOnly} />
            <span>
              Yalnızca SMS
              <small>Her telefona ulaşır. Kod, onay ve hatırlatmalar SMS ile gider.</small>
            </span>
          </label>
          <label className="p-radio">
            <input type="radio" name="kanal" checked={f.wa} onChange={() => setF({ ...f, wa: true })} disabled={readOnly} />
            <span>
              WhatsApp ve SMS: müşteri seçer
              <small>
                Randevu alırken müşteri "WhatsApp" ya da "SMS" seçer; WhatsApp seçili gelir. WhatsApp'ı seçenin kodu, onayı ve hatırlatmaları WhatsApp'tan
                gider ve SMS hakkından düşmez. WhatsApp'a gidemeyen mesaj SMS'le gider.
              </small>
            </span>
          </label>
        </fieldset>
        {f.wa && !waLive && <p className="p-warn">WhatsApp henüz platformda bağlı değil; müşteriye seçenek gösterilmiyor, mesajlar şimdilik SMS'le gider.</p>}
        {init.wa && waLive && (
          <p className="p-push-count">
            {s.choices.whatsapp + s.choices.sms === 0
              ? 'Henüz seçim yapan müşteri yok.'
              : `${s.choices.whatsapp.toLocaleString('tr-TR')} müşteri WhatsApp'ı, ${s.choices.sms.toLocaleString('tr-TR')} müşteri SMS'i seçti.`}
          </p>
        )}
        {sms && sms.quota !== null && (
          <p className={`p-sms-quota ${sms.level ?? ''}`}>
            Bu ayki SMS hakkı: <strong>{sms.used.toLocaleString('tr-TR')} / {sms.quota.toLocaleString('tr-TR')}</strong> kullanıldı
            {sms.level === 'over' ? ' · hak bitti, hatırlatma SMS\'i gitmiyor' : ` · ${(sms.remaining ?? 0).toLocaleString('tr-TR')} kaldı`}. SMS ile giden doğrulama kodları da
            hakka sayılır{f.wa && waLive ? "; WhatsApp'tan gidenler sayılmaz" : ''}.
          </p>
        )}
        {!s.channels.SMS.live && <p className="p-note-box">Deneme kurulumu: SMS'ler gerçekten gönderilmiyor, bildirim işçisinin penceresine yazılıyor.</p>}
        <div className="p-bubbles" aria-label="Müşteriye giden mesaj örnekleri">
          {s.preview.map((m) => (
            <figure key={m.kind} className="p-bubble">
              <figcaption>
                {m.kind === 'CONFIRMATION' ? 'Randevu alınınca' : '24 saat önce'} · {m.smsParts} SMS
              </figcaption>
              <p>{m.text}</p>
            </figure>
          ))}
        </div>

        <div className="p-push">
          <h3>Ücretsiz bildirim</h3>
          {pushOn ? (
            <>
              <p className="p-muted">
                Müşteri randevu aldıktan sonra <b>Bildirimleri aç</b>'a dokunursa hatırlatmalar telefonuna bildirim olarak da gelir; bildirim için ücret
                ödenmez. iPhone'da müşterinin sayfayı ana ekrana eklemesi gerekir.
              </p>
              <p className="p-push-count">{s.push.customers === 0 ? 'Henüz bildirimi açan müşteri yok.' : `${s.push.customers} müşteri bildirimi açtı.`}</p>
              <figure className="p-notif-wrap">
                <figcaption>Randevudan 1 saat önce, müşterinin telefonunda</figcaption>
                <div className="p-notif">
                  <span className="p-notif-icon" aria-hidden="true">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
                      <circle cx="6" cy="6" r="3" />
                      <circle cx="6" cy="18" r="3" />
                      <path d="M20 4L8.1 15.9M14.5 14.5L20 20M8.1 8.1L12 12" />
                    </svg>
                  </span>
                  <span className="p-notif-text">
                    <strong>{s.push.preview.title}</strong>
                    <span>{s.push.preview.body}</span>
                  </span>
                  <small>şimdi</small>
                </div>
              </figure>
              <label className="p-optin">
                <input type="checkbox" role="switch" checked={f.only1h} onChange={(e) => setF({ ...f, only1h: e.target.checked })} disabled={readOnly} />
                <span className="p-optin-track" aria-hidden="true" />
                <span className="p-optin-text">
                  Bildirimi açık müşterilere 1 saat önceki hatırlatmayı {paid} ile gönderme
                  <small>
                    {paid} masrafı düşer. O müşteriye bildirim gittiyse 1 saat önceki {paid} gönderilmez; bildirim gidemezse {paid} yine gider. Onay, 24 saat
                    önceki hatırlatma ve iptal bilgisi her zamanki gibi {paid} ile gider.
                  </small>
                </span>
              </label>
              {init.only1h && (
                <p className="p-push-count" aria-live="polite">
                  {s.push.smsSavedLast30 === 0
                    ? `Son 30 günde henüz ${paid} yerine bildirim gitmedi.`
                    : `Son 30 günde ${s.push.smsSavedLast30} ${paid} yerine yalnızca bildirim gitti.`}
                </p>
              )}
            </>
          ) : (
            <p className="p-note-box">Ücretsiz bildirim henüz platformda açık değil; hatırlatmalar yalnızca seçtiğin kanaldan gider.</p>
          )}
        </div>
        <SaveRow dirty={dirty} busy={busy} valid error={error} readOnly={readOnly} onReset={() => setF(init)} />
      </form>
    </section>
  );
}

// ───────────────────────── bağlantı ve QR ─────────────────────────

function download(name: string, blob: Blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function qrPng(text: string, px = 1024): Promise<Blob> {
  const qr = encode(text, { ecc: 'M', border: 2 });
  const scale = Math.max(1, Math.floor(px / qr.size));
  const c = document.createElement('canvas');
  c.width = c.height = qr.size * scale;
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#000';
  qr.data.forEach((row, y) => row.forEach((on, x) => on && g.fillRect(x * scale, y * scale, scale, scale)));
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('PNG'))), 'image/png'));
}

function LinkCard({ token, s, readOnly, onSaved, say }: CardProps & { say: (m: string) => void }) {
  const base = (s.publicUrl ?? location.origin).replace(/\/+$/, '');
  const host = base.replace(/^https?:\/\//, '');
  const pageUrl = `${base}/${s.shop.slug}`;
  const qrUrl = `${base}/q/${s.shop.shortCode}`;
  const svg = useMemo(() => renderSVG(qrUrl, { ecc: 'M', border: 2 }), [qrUrl]);
  const [editing, setEditing] = useState(false);
  const local = /^(localhost|127\.|\[::1\])/.test(host);

  // Masa kartı sayfada hep hazır durur (ekranda gizli); yazdırırken yalnızca o görünür.
  // iPhone'da print() beklemeden döner, kart "afterprint" gelince ya da ekrandan çıkınca kaldırılır.
  useEffect(() => () => document.body.classList.remove('p-printing'), []);
  const print = () => {
    document.body.classList.add('p-printing');
    window.addEventListener('afterprint', () => document.body.classList.remove('p-printing'), { once: true });
    window.print();
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(pageUrl);
      say('Bağlantı kopyalandı.');
    } catch {
      say('Kopyalanamadı; bağlantıyı seçip kopyalayabilirsin.');
    }
  };

  return (
    <section className="p-card p-set-card" aria-labelledby="set-link">
      <h2 id="set-link">Müşteri bağlantısı ve QR</h2>
      <p className="p-link-big">
        <a href={pageUrl} target="_blank" rel="noreferrer">
          {host}/<strong>{s.shop.slug}</strong>
        </a>
      </p>
      <div className="p-btn-row">
        <button type="button" className="p-btn p-btn-secondary" onClick={() => void copy()}>
          Kopyala
        </button>
        {typeof navigator.share === 'function' && (
          <button
            type="button"
            className="p-btn p-btn-secondary"
            onClick={() =>
              void navigator
                .share({
                  title: s.shop.name,
                  text: `${s.shop.name} için online randevu`,
                  url: pageUrl,
                })
                .catch(() => undefined)
            }
          >
            Paylaş
          </button>
        )}
        <a className="p-btn p-btn-secondary" href={pageUrl} target="_blank" rel="noreferrer">
          Sayfayı aç ↗
        </a>
      </div>

      <div className="p-qr-wrap">
        <div className="p-qr" role="img" aria-label={`QR kodu: ${qrUrl}`} dangerouslySetInnerHTML={{ __html: svg }} />
        <div className="p-qr-side">
          <p className="p-muted">
            Aynanın kenarına, tezgâha ya da kartvizite koy; müşteri telefonuyla okutup randevu alır. QR kodu adres değişse de çalışır (kısa kod{' '}
            <strong>{s.shop.shortCode}</strong>).
          </p>
          <div className="p-btn-row">
            <button type="button" className="p-btn p-btn-dark" onClick={print}>
              Masa kartı yazdır
            </button>
            <button type="button" className="p-btn p-btn-secondary" onClick={() => void qrPng(qrUrl).then((b) => download(`${s.shop.slug}-qr.png`, b))}>
              PNG indir
            </button>
            <button
              type="button"
              className="p-btn p-btn-secondary"
              onClick={() => download(`${s.shop.slug}-qr.svg`, new Blob([svg], { type: 'image/svg+xml' }))}
            >
              SVG indir
            </button>
          </div>
        </div>
      </div>
      {local && (
        <p className="p-note-box">
          Bu bağlantı yalnızca bu bilgisayarda açılır. Telefonla denemek için <code>.env</code> dosyasındaki <code>PUBLIC_URL</code>'ye bilgisayarın ağ adresini
          yaz (ör. <code>http://192.168.1.20:5173</code>) ve API'yi yeniden başlat.
        </p>
      )}

      {!readOnly &&
        (editing ? (
          <SlugForm
            token={token}
            s={s}
            host={host}
            onCancel={() => setEditing(false)}
            onSaved={(next, msg) => {
              setEditing(false);
              onSaved(next, msg);
            }}
          />
        ) : (
          <button type="button" className="p-link p-link-left" onClick={() => setEditing(true)}>
            Adresi değiştir
          </button>
        ))}
      {s.aliases.length > 0 && <p className="p-muted">Eski adresler yeni adrese yönleniyor: {s.aliases.map((a) => `/${a}`).join(', ')}</p>}

      {createPortal(
        <div className="p-print-card">
          {s.shop.logoUrl && <img className="p-print-logo" src={s.shop.logoUrl} alt="" />}
          <h1>{s.shop.name}</h1>
          <p className="p-print-lead">Online randevu için okut</p>
          <div className="p-print-qr" dangerouslySetInnerHTML={{ __html: svg }} />
          <p className="p-print-url">
            {host}/{s.shop.slug}
          </p>
          {s.shop.phone && <p className="p-print-phone">{prettyPhone(s.shop.phone)}</p>}
        </div>,
        document.body,
      )}
    </section>
  );
}

function SlugForm({
  token,
  s,
  host,
  onCancel,
  onSaved,
}: {
  token: string;
  s: Settings;
  host: string;
  onCancel: () => void;
  onSaved: (s: Settings, msg: string) => void;
}) {
  const [slug, setSlug] = useState(s.shop.slug);
  const [check, setCheck] = useState<Awaited<ReturnType<typeof checkSlug>> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const v = slug.trim().toLowerCase();
    if (!v || v === s.shop.slug) return setCheck(null);
    const t = setTimeout(() => {
      checkSlug(token, v)
        .then(setCheck)
        .catch(() => setCheck(null));
    }, 300);
    return () => clearTimeout(t);
  }, [slug, token, s.shop.slug]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await changeSlug(token, slug.trim().toLowerCase());
      onSaved(next, `Adres değişti: ${host}/${next.shop.slug}. Eski adres yeni adrese yönleniyor.`);
    } catch (e) {
      setError(fail(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="p-form p-slug-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (check?.ok) void submit();
      }}
    >
      <label className="p-field">
        <span>Yeni adres</span>
        <span className="p-prefix">
          <span aria-hidden="true">{host}/</span>
          <input value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase())} maxLength={40} autoFocus aria-invalid={check ? !check.ok : undefined} />
        </span>
      </label>
      {check && !check.ok && (
        <p className="p-error">
          {check.problem}
          {check.suggestion && (
            <>
              {' · '}
              <button type="button" className="p-link p-link-inline" onClick={() => setSlug(check.suggestion!)}>
                {check.suggestion} kullan
              </button>
            </>
          )}
        </p>
      )}
      {check?.ok && (
        <p className="p-ok">
          Uygun.
          {check.ownAlias ? ' Bu senin eski adresin; yeniden kullanabilirsin.' : ''} Şu anki adres (/{s.shop.slug}) yeni adrese yönlenecek; basılı QR kodların
          değişmez.
        </p>
      )}
      {error && (
        <p className="p-error" role="alert">
          {error}
        </p>
      )}
      <div className="p-form-actions">
        <button type="button" className="p-btn p-btn-secondary" onClick={onCancel}>
          Vazgeç
        </button>
        <button type="submit" className="p-btn p-btn-dark" disabled={!check?.ok || busy}>
          {busy ? 'Kaydediliyor…' : 'Adresi değiştir'}
        </button>
      </div>
    </form>
  );
}
