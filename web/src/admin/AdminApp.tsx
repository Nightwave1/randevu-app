import { useCallback, useEffect, useMemo, useState } from 'react';
import { renderSVG } from 'uqr';
import { ApiError } from '../api';
import { adminApi, adminLogin, adminTotp, saveSession, savedSession } from './api';
import type { AdminApi, AdminSession, LoginStep } from './api';
import { errorText } from './format';
import { PaymentsScreen } from './Payments';
import { PlansScreen } from './Plans';
import { ShopDetailScreen } from './ShopDetail';
import { ShopsScreen, SubscriptionsScreen } from './Shops';
import { SystemScreen } from './System';
import './admin.css';
import { BoardLayoutScreen } from './BoardLayout';

/**
 * /admin: Süper Admin paneli. Ekran ve açık dükkân adres satırında tutulur (?s=odemeler, ?d=<dükkân>),
 * böylece tarayıcının geri tuşu ve yer imleri çalışır. /admin/... yolları API'ye aittir; sayfa yalnızca /admin.
 */
export type Screen = 'dukkanlar' | 'abonelikler' | 'odemeler' | 'planlar' | 'ekran' | 'sistem';
const SCREENS: { id: Screen; label: string }[] = [
  { id: 'dukkanlar', label: 'Dükkânlar' },
  { id: 'abonelikler', label: 'Abonelikler' },
  { id: 'odemeler', label: 'Ödemeler' },
  { id: 'planlar', label: 'Planlar' },
  { id: 'ekran', label: 'Sıra ekranı' },
  { id: 'sistem', label: 'Sistem' },
];

export interface Nav {
  screen: Screen;
  shopId: string | null;
}

function readNav(): Nav {
  const p = new URLSearchParams(location.search);
  const s = p.get('s') as Screen | null;
  return { screen: SCREENS.some((x) => x.id === s) ? (s as Screen) : 'dukkanlar', shopId: p.get('d') };
}

export type Go = (to: Partial<Nav>) => void;

export function AdminApp() {
  const [session, setSession] = useState<AdminSession | null>(savedSession);
  const [nav, setNav] = useState<Nav>(readNav);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    document.title = 'Süper Admin · oleumsrandevu';
    document.documentElement.classList.add('admin-mode');
    const onPop = () => setNav(readNav());
    window.addEventListener('popstate', onPop);
    return () => {
      document.documentElement.classList.remove('admin-mode');
      window.removeEventListener('popstate', onPop);
    };
  }, []);

  const go: Go = useCallback((to) => {
    setNav((cur) => {
      const next = { screen: to.screen ?? cur.screen, shopId: to.shopId === undefined ? (to.screen ? null : cur.shopId) : to.shopId };
      const p = new URLSearchParams();
      if (next.screen !== 'dukkanlar') p.set('s', next.screen);
      if (next.shopId) p.set('d', next.shopId);
      const url = `/admin${p.toString() ? `?${p}` : ''}`;
      if (url !== location.pathname + location.search) history.pushState(null, '', url);
      window.scrollTo(0, 0);
      return next;
    });
  }, []);

  const logout = useCallback((why?: string) => {
    saveSession(null);
    setSession(null);
    setNotice(why ?? null);
  }, []);

  const api = useMemo(() => (session ? guarded(adminApi(session.token), () => logout('Oturumun sona erdi; yeniden giriş yap.')) : null), [session, logout]);

  if (!session || !api) {
    return (
      <Login
        notice={notice}
        onDone={(s) => {
          saveSession(s);
          setNotice(null);
          setSession(s);
        }}
      />
    );
  }

  const initials = session.user.name
    .split(/\s+/)
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toLocaleUpperCase('tr-TR');

  return (
    <div className="a-page">
      <nav className="a-nav" aria-label="Ana menü">
        <div className="a-nav-in">
          <div className="a-nav-left">
            <a
              className="a-brand"
              href="/admin"
              onClick={(e) => {
                e.preventDefault();
                go({ screen: 'dukkanlar', shopId: null });
              }}
            >
              oleumsrandevu <span>· Süper Admin</span>
            </a>
            <div className="a-tabs">
              {SCREENS.map((s) => (
                <a
                  key={s.id}
                  href={s.id === 'dukkanlar' ? '/admin' : `/admin?s=${s.id}`}
                  aria-current={nav.screen === s.id && !nav.shopId ? 'page' : undefined}
                  className={nav.screen === s.id ? 'on' : undefined}
                  onClick={(e) => {
                    e.preventDefault();
                    go({ screen: s.id, shopId: null });
                  }}
                >
                  {s.label}
                </a>
              ))}
            </div>
          </div>
          <div className="a-user">
            <span className="a-avatar" aria-hidden="true">
              {initials}
            </span>
            <span className="a-user-name">{session.user.name}</span>
            <button type="button" className="a-link-btn" onClick={() => logout()}>
              Çıkış
            </button>
          </div>
        </div>
      </nav>
      <main className="a-main">
        {nav.shopId ? (
          <ShopDetailScreen key={nav.shopId} api={api} shopId={nav.shopId} go={go} back={nav.screen} />
        ) : nav.screen === 'abonelikler' ? (
          <SubscriptionsScreen api={api} go={go} />
        ) : nav.screen === 'odemeler' ? (
          <PaymentsScreen api={api} go={go} />
        ) : nav.screen === 'planlar' ? (
          <PlansScreen api={api} />
        ) : nav.screen === 'ekran' ? (
          <BoardLayoutScreen api={api} />
        ) : nav.screen === 'sistem' ? (
          <SystemScreen api={api} go={go} />
        ) : (
          <ShopsScreen api={api} go={go} />
        )}
      </main>
    </div>
  );
}

/** Her istekte 401 gelirse oturumu kapatır. */
function guarded(api: AdminApi, onUnauthorized: () => void): AdminApi {
  const wrap = <A extends unknown[], R>(fn: (...a: A) => Promise<R>) =>
    async (...a: A) => {
      try {
        return await fn(...a);
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) onUnauthorized();
        throw e;
      }
    };
  return Object.fromEntries(Object.entries(api).map(([k, fn]) => [k, wrap(fn as (...a: unknown[]) => Promise<unknown>)])) as AdminApi;
}

// ───────────────────────── giriş ─────────────────────────

function Login({ notice, onDone }: { notice: string | null; onDone: (s: AdminSession) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [step, setStep] = useState<LoginStep | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submitPassword = async () => {
    setBusy(true);
    setError(null);
    try {
      setStep(await adminLogin(email.trim(), password));
      setPassword('');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const submitCode = async (c: string) => {
    if (!step || busy) return;
    setBusy(true);
    setError(null);
    try {
      onDone(await adminTotp(step.ticket, c));
    } catch (e) {
      setError(errorText(e));
      setCode('');
      if (e instanceof ApiError && (e.code === 'TICKET_EXPIRED' || e.code === 'ALREADY_ENROLLED')) setStep(null);
    } finally {
      setBusy(false);
    }
  };

  const qr = useMemo(() => (step?.step === 'TOTP_SETUP' ? renderSVG(step.otpauthUrl, { border: 1 }) : null), [step]);

  return (
    <div className="a-login-page">
      <form
        className={`a-login${step?.step === 'TOTP_SETUP' ? ' wide' : ''}`}
        onSubmit={(e) => {
          e.preventDefault();
          if (!step) void submitPassword();
          else if (code.length === 6) void submitCode(code);
        }}
      >
        <p className="a-login-brand">
          oleumsrandevu <span>· Süper Admin</span>
        </p>
        {notice && !step && (
          <p className="a-warn" role="status">
            {notice}
          </p>
        )}

        {!step && (
          <>
            <h1>Giriş</h1>
            <label className="a-field">
              <span>E-posta</span>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required autoFocus />
            </label>
            <label className="a-field">
              <span>Şifre</span>
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
            </label>
          </>
        )}

        {step?.step === 'TOTP' && (
          <>
            <h1>Doğrulama kodu</h1>
            <p className="a-muted">Telefonundaki doğrulama uygulamasında "oleumsrandevu" için görünen 6 haneli kodu yaz.</p>
          </>
        )}

        {step?.step === 'TOTP_SETUP' && (
          <>
            <h1>Doğrulama uygulamasını bağla</h1>
            <p className="a-muted">Süper Admin girişi şifre + telefondaki koddan oluşur. Bu yalnızca bir kez yapılır.</p>
            <div className="a-setup">
              <div className="a-qr" aria-label="Doğrulama uygulaması için QR kodu" role="img" dangerouslySetInnerHTML={{ __html: qr ?? '' }} />
              <ol className="a-steps">
                <li>Telefonuna Google Authenticator, Microsoft Authenticator ya da benzeri bir uygulama kur.</li>
                <li>Uygulamada "QR kodu tara"yı seçip yandaki kodu okut.</li>
                <li>
                  Tarayamıyorsan anahtarı elle gir:
                  <code className="a-secret">{step.secret.match(/.{1,4}/g)?.join(' ')}</code>
                </li>
                <li>Uygulamanın gösterdiği 6 haneli kodu aşağıya yaz.</li>
              </ol>
            </div>
          </>
        )}

        {step && (
          <label className="a-field">
            <span>6 haneli kod</span>
            <input
              className="a-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="\d{6}"
              maxLength={6}
              value={code}
              autoFocus
              onChange={(e) => {
                const v = e.target.value.replace(/\D/g, '').slice(0, 6);
                setCode(v);
                if (v.length === 6) void submitCode(v);
              }}
            />
          </label>
        )}

        {error && (
          <p className="a-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="a-btn a-btn-dark" disabled={busy || (!step ? !email || !password : code.length !== 6)}>
          {busy ? 'Bekle…' : step ? 'Doğrula' : 'Devam et'}
        </button>
        {step && (
          <button
            type="button"
            className="a-link-btn"
            onClick={() => {
              setStep(null);
              setCode('');
              setError(null);
            }}
          >
            Başka bir hesapla gir
          </button>
        )}
      </form>
    </div>
  );
}
