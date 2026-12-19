import { useCallback, useEffect, useState } from 'react';
import { ApiError, errorText } from '../api';
import { ScissorsIcon } from '../ui';
import { changePassword, getMe, login, panelErrorText, saveSession, savedSession } from './api';
import type { Me, Session } from './api';
import { CalendarScreen } from './Calendar';
import { ServicesScreen } from './Services';
import { SettingsScreen } from './Settings';
import { StaffScreen } from './Staff';
import { Modal } from './dialogs';
import './panel.css';

/**
 * /panel: berber paneli. Takvim, hizmetler ve fiyatlar, çalışanlar, dükkân ayarları; giriş 12 saat geçerli.
 * Ekran adres satırında tutulur (?s=hizmetler), geri tuşu çalışır. Geçici şifreyle girene önce şifre belirletilir.
 */
type Screen = 'takvim' | 'hizmetler' | 'calisanlar' | 'ayarlar';
const TABS: { id: Screen; label: string }[] = [
  { id: 'takvim', label: 'Takvim' },
  { id: 'hizmetler', label: 'Hizmetler' },
  { id: 'calisanlar', label: 'Çalışanlar' },
  { id: 'ayarlar', label: 'Ayarlar' },
];
const readScreen = (): Screen => {
  const s = new URLSearchParams(location.search).get('s');
  return s === 'hizmetler' || s === 'calisanlar' || s === 'ayarlar' ? s : 'takvim';
};

export function PanelApp() {
  const [session, setSession] = useState<Session | null>(savedSession);
  const [me, setMe] = useState<Me | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [screen, setScreen] = useState<Screen>(readScreen);

  useEffect(() => {
    document.title = 'Berber paneli';
    document.documentElement.classList.add('panel-mode');
    const onPop = () => setScreen(readScreen());
    window.addEventListener('popstate', onPop);
    return () => {
      document.documentElement.classList.remove('panel-mode');
      window.removeEventListener('popstate', onPop);
    };
  }, []);

  const go = useCallback((s: Screen) => {
    const url = s === 'takvim' ? '/panel' : `/panel?s=${s}`;
    if (url !== location.pathname + location.search) history.pushState(null, '', url);
    setScreen(s);
    window.scrollTo(0, 0);
  }, []);

  const logout = useCallback((why?: string) => {
    saveSession(null);
    setSession(null);
    setMe(null);
    setNotice(why ?? null);
  }, []);
  const expired = useCallback(() => logout('Oturumun sona erdi; yeniden giriş yap.'), [logout]);

  const reloadMe = useCallback(async () => {
    if (!session) return;
    try {
      setMe(await getMe(session.token));
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) expired();
      else setNotice(errorText(e));
    }
  }, [session, expired]);

  useEffect(() => {
    void reloadMe();
  }, [reloadMe]);

  if (!session) {
    return (
      <Login
        notice={notice}
        onLogin={(s) => {
          saveSession(s);
          setNotice(null);
          setSession(s);
        }}
      />
    );
  }
  if (!me) {
    return (
      <div className="p-page">
        <div className="p-loading">{notice ?? 'Yükleniyor…'}</div>
      </div>
    );
  }
  if (me.user.mustChangePassword) return <FirstPassword token={session.token} me={me} onDone={reloadMe} onLogout={() => logout()} />;

  const isOwner = me.user.role === 'OWNER';
  return (
    <div className="p-page">
      <nav className="p-nav" aria-label="Panel menüsü">
        <div className="p-nav-shop">
          <span className="p-nav-logo" aria-hidden="true">
            <ScissorsIcon size={18} />
          </span>
          <span>{me.shop.name}</span>
        </div>
        <div className="p-nav-tabs">
          {TABS.map((t) => (
            <a
              key={t.id}
              href={t.id === 'takvim' ? '/panel' : `/panel?s=${t.id}`}
              aria-current={screen === t.id ? 'page' : undefined}
              onClick={(e) => {
                e.preventDefault();
                go(t.id);
              }}
            >
              {t.label}
            </a>
          ))}
        </div>
        <UserMenu token={session.token} me={me} onLogout={() => logout()} />
      </nav>

      <SubscriptionBanner sub={me.subscription} />
      {me.user.role === 'OWNER' && <SmsBanner sms={me.sms} />}
      {screen !== 'hizmetler' && me.setup.bookableServices === 0 && (
        <p className="p-setup-banner" role="status">
          <span>
            {me.setup.services === 0
              ? 'Müşterilerin randevu alabilmesi için önce hizmetleri ve fiyatları eklemek gerekiyor.'
              : 'Hizmetlerin var ama yapan aktif çalışan yok; müşteri sayfasında seçilecek hizmet görünmüyor.'}
            {!isOwner && ' Bunu dükkân sahibi yapar.'}
          </span>
          {isOwner && (
            <button type="button" className="p-btn p-btn-dark" onClick={() => go(me.setup.services === 0 ? 'hizmetler' : 'calisanlar')}>
              {me.setup.services === 0 ? 'Hizmet ekle' : 'Çalışanlara git'}
            </button>
          )}
        </p>
      )}

      {screen === 'hizmetler' ? (
        <ServicesScreen token={session.token} me={me} onChanged={reloadMe} onUnauthorized={expired} />
      ) : screen === 'ayarlar' ? (
        <SettingsScreen token={session.token} me={me} onChanged={reloadMe} onUnauthorized={expired} />
      ) : screen === 'calisanlar' ? (
        <StaffScreen token={session.token} me={me} onChanged={reloadMe} onUnauthorized={expired} onOpenCalendar={() => go('takvim')} />
      ) : (
        <CalendarScreen token={session.token} me={me} onUnauthorized={expired} />
      )}
    </div>
  );
}

function UserMenu({ token, me, onLogout }: { token: string; me: Me; onLogout: () => void }) {
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(false);
  return (
    <div className="p-nav-user">
      <span className="p-nav-name">{me.user.name}</span>
      <button type="button" className="p-link" onClick={() => setOpen(true)}>
        Şifre
      </button>
      <button type="button" className="p-link" onClick={onLogout}>
        Çıkış
      </button>
      {open && (
        <Modal labelledBy="p-pw-title" onClose={() => setOpen(false)}>
          <h2 id="p-pw-title">Şifreni değiştir</h2>
          <PasswordForm
            token={token}
            currentLabel="Şu anki şifren"
            submitLabel="Şifreyi değiştir"
            onCancel={() => setOpen(false)}
            onDone={() => {
              setOpen(false);
              setDone(true);
              setTimeout(() => setDone(false), 3000);
            }}
          />
        </Modal>
      )}
      {done && (
        <div className="p-toast" role="status">
          <span>Şifren değişti.</span>
        </div>
      )}
    </div>
  );
}

/** Süper Admin ya da dükkân sahibinin verdiği geçici şifreyle ilk giriş: önce kendi şifresini belirler. */
function FirstPassword({ token, me, onDone, onLogout }: { token: string; me: Me; onDone: () => void; onLogout: () => void }) {
  return (
    <div className="p-page p-login-page">
      <div className="p-login">
        <div className="p-login-logo" aria-hidden="true">
          <ScissorsIcon size={28} />
        </div>
        <h1>Kendi şifreni belirle</h1>
        <p className="p-muted">
          Merhaba {me.user.name.split(' ')[0]}. {me.shop.name} paneline sana verilen geçici şifreyle girdin. Devam etmek için yalnızca senin bileceğin bir şifre belirle.
        </p>
        <PasswordForm token={token} currentLabel="Geçici şifre" submitLabel="Şifremi kaydet ve devam et" onDone={onDone} />
        <button type="button" className="p-link" onClick={onLogout}>
          Çıkış
        </button>
      </div>
    </div>
  );
}

function PasswordForm({ token, currentLabel, submitLabel, onDone, onCancel }: { token: string; currentLabel: string; submitLabel: string; onDone: () => void; onCancel?: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mismatch = again.length > 0 && next !== again;
  const valid = current.length > 0 && next.length >= 8 && next === again;
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await changePassword(token, current, next);
      onDone();
    } catch (e) {
      setError(panelErrorText(e, errorText));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="p-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) void submit();
      }}
    >
      <label className="p-field">
        <span>{currentLabel}</span>
        <input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" required />
      </label>
      <label className="p-field">
        <span>Yeni şifre (en az 8 karakter)</span>
        <input type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" minLength={8} required />
      </label>
      <label className="p-field">
        <span>Yeni şifre (tekrar)</span>
        <input type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" aria-invalid={mismatch || undefined} required />
      </label>
      {mismatch && <p className="p-error">İki şifre aynı değil.</p>}
      {error && (
        <p className="p-error" role="alert">
          {error}
        </p>
      )}
      <div className={onCancel ? 'p-form-actions' : undefined}>
        {onCancel && (
          <button type="button" className="p-btn p-btn-secondary" onClick={onCancel}>
            Vazgeç
          </button>
        )}
        <button type="submit" className="p-btn p-btn-dark p-btn-block" disabled={!valid || busy}>
          {busy ? 'Kaydediliyor…' : submitLabel}
        </button>
      </div>
    </form>
  );
}

/** Abonelik uyarısı: deneme bitiyor (7 gün), ödeme gecikti ya da pasif. Aktifken görünmez. */
function SubscriptionBanner({ sub }: { sub: Me['subscription'] | undefined }) {
  if (!sub || sub.status === 'ACTIVE') return null;
  const date = sub.endsAt ? new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'long', timeZone: 'Europe/Istanbul' }).format(new Date(sub.endsAt)) : null;
  const daysLeft = sub.endsAt ? Math.ceil((Date.parse(sub.endsAt) - Date.now()) / 86_400_000) : null;
  let text: string | null = null;
  if (sub.status === 'TRIAL' && daysLeft !== null && daysLeft <= 7) {
    text = `Deneme süren ${daysLeft <= 1 ? 'yarın' : `${daysLeft} gün sonra`} (${date}) bitiyor. Online randevuların kesilmemesi için aboneliğini başlat.`;
  } else if (sub.status === 'PAST_DUE') {
    text = `Ödemen gecikti. ${date} tarihine kadar ödeme yapılmazsa müşterilerin online randevu alamaz.`;
  } else if (sub.status === 'PASSIVE') {
    text = 'Aboneliğin şu anda pasif: müşterilerin online randevu alamıyor. Alınmış randevular geçerli. Açmak için bizimle iletişime geç.';
  }
  if (!text) return null;
  return (
    <p className={`p-sub-banner${sub.status === 'PASSIVE' ? ' bad' : ''}`} role="status">
      {text}
    </p>
  );
}

/** Sahibe: SMS hakkı dolmak üzere ya da bitti. Hak bitince hatırlatma / onay SMS'i gitmez (doğrulama kodu gider). */
function SmsBanner({ sms }: { sms: Me['sms'] | undefined }) {
  if (!sms || sms.quota === null || (sms.level !== 'warn' && sms.level !== 'over')) return null;
  const nf = new Intl.NumberFormat('tr-TR');
  const text =
    sms.level === 'over'
      ? sms.quota === 0
        ? 'SMS hakkın yok: müşterilere hatırlatma ve onay SMS\'i gitmiyor. Bildirimi açık müşterilere bildirim gidiyor. SMS için bizimle iletişime geç.'
        : `Bu ayki SMS hakkın (${nf.format(sms.quota)}) bitti: müşterilere hatırlatma ve onay SMS'i gitmiyor. Bildirimi açık müşterilere bildirim gidiyor. Ek SMS için bizimle iletişime geç.`
      : `Bu ayki SMS hakkının ${nf.format(sms.used)} / ${nf.format(sms.quota)} kadarı kullanıldı, ${nf.format(sms.remaining ?? 0)} SMS kaldı. Hak bitince hatırlatma SMS'i gitmez.`;
  return (
    <p className={`p-sub-banner${sms.level === 'over' ? ' bad' : ''}`} role="status">
      {text}
    </p>
  );
}

function Login({ notice, onLogin }: { notice: string | null; onLogin: (s: Session) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      onLogin(await login(email.trim(), password));
    } catch (e) {
      setError(
        e instanceof ApiError && e.code === 'INVALID_CREDENTIALS'
          ? 'E-posta ya da şifre hatalı.'
          : e instanceof ApiError && e.code === 'TOO_MANY_ATTEMPTS'
            ? 'Çok fazla hatalı deneme. Biraz bekleyip tekrar dene.'
            : errorText(e),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="p-page p-login-page">
      <form
        className="p-login"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="p-login-logo" aria-hidden="true">
          <ScissorsIcon size={28} />
        </div>
        <h1>Berber paneli</h1>
        {notice && (
          <p className="p-warn" role="status">
            {notice}
          </p>
        )}
        <label className="p-field">
          <span>E-posta</span>
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required />
        </label>
        <label className="p-field">
          <span>Şifre</span>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
        </label>
        {error && (
          <p className="p-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="p-btn p-btn-dark" disabled={busy || !email || !password}>
          {busy ? 'Giriş yapılıyor…' : 'Giriş yap'}
        </button>
      </form>
    </div>
  );
}
