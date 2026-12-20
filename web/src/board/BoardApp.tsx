import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, errorText } from '../api';
import { ScissorsIcon } from '../ui';
import { getMe, pairingStatus, saveDevice, savedDevice, setupWithOwner, startPairing } from './api';
import type { Scope } from './api';
import { Counter } from './Counter';
import { Tv } from './Tv';
import { TvPreview } from './TvPreview';
import './board.css';

/**
 * /ekran: bu cihaz daha önce kurulduysa doğrudan sıra ekranı (tablet ya da TV) açılır;
 * kurulmadıysa kurulum ekranı gösterilir. Cihazın bağlantısı kaldırılırsa kuruluma döner.
 */
export function BoardApp() {
  const [device, setDevice] = useState(savedDevice);
  // Süper Admin'deki görünüm önizlemesi (iframe): örnek verilerle salon ekranı
  const preview = new URLSearchParams(location.search).has('onizleme');

  useEffect(() => {
    const html = document.documentElement;
    html.classList.add('board-mode');
    html.classList.toggle('board-tv', preview || device?.scope === 'BOARD_TV');
    document.title = 'Canlı sıra';
    let link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    if (!link) {
      link = document.createElement('link');
      link.rel = 'manifest';
      document.head.appendChild(link);
    }
    link.href = '/ekran.webmanifest';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#0F1216');
    return () => {
      html.classList.remove('board-mode', 'board-tv');
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#1E7A70');
    };
  }, [device?.scope, preview]);

  const unpaired = useCallback(() => {
    saveDevice(null);
    setDevice(null);
  }, []);

  if (preview) return <TvPreview />;
  if (!device) {
    return (
      <Setup
        onReady={(d) => {
          saveDevice(d);
          setDevice(d);
        }}
      />
    );
  }
  return device.scope === 'BOARD_TV' ? <Tv token={device.token} onUnpaired={unpaired} /> : <Counter token={device.token} onUnpaired={unpaired} />;
}

type Step = { kind: 'choose' } | { kind: 'owner'; scope: Scope } | { kind: 'code' };

function Setup({ onReady }: { onReady: (d: { token: string; scope: Scope }) => void }) {
  const [step, setStep] = useState<Step>({ kind: 'choose' });
  return (
    <div className="b-root b-setup">
      <div className="b-setup-box">
        <div className="b-logo big" aria-hidden="true">
          <ScissorsIcon size={28} />
        </div>
        {step.kind === 'choose' && (
          <>
            <h1>Sıra ekranı kurulumu</h1>
            <p className="b-muted">Bu cihaz dükkânda nasıl kullanılacak?</p>
            <div className="b-choices">
              <button type="button" className="b-choice" onClick={() => setStep({ kind: 'owner', scope: 'BOARD_COUNTER' })}>
                <strong>Tezgâh tableti</strong>
                <span>Butonlu ekran: müşteriyi "Geldi", "İşleme Al", "Tamamla" diye tek dokunuşla işaretlersin. Tam isim ve telefon görünür.</span>
              </button>
              <button type="button" className="b-choice" onClick={() => setStep({ kind: 'code' })}>
                <strong>Salon ekranı (TV)</strong>
                <span>Müşterilerin gördüğü ekran: koltuktakiler ve sıradakiler. İsimler kısaltılır ("Ahmet Y."), buton yoktur.</span>
              </button>
            </div>
          </>
        )}
        {step.kind === 'owner' && <OwnerSetup scope={step.scope} onBack={() => setStep({ kind: 'choose' })} onReady={onReady} />}
        {step.kind === 'code' && <CodePairing onBack={() => setStep({ kind: 'choose' })} onOwner={() => setStep({ kind: 'owner', scope: 'BOARD_TV' })} onReady={onReady} />}
      </div>
    </div>
  );
}

function OwnerSetup({ scope, onBack, onReady }: { scope: Scope; onBack: () => void; onReady: (d: { token: string; scope: Scope }) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState(scope === 'BOARD_TV' ? 'Salon ekranı' : 'Tezgâh tableti');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await setupWithOwner({ email: email.trim(), password, scope, name: name.trim() || 'Ekran' });
      onReady({ token: r.token, scope });
    } catch (e) {
      setError(
        e instanceof ApiError && e.code === 'INVALID_CREDENTIALS'
          ? 'E-posta ya da şifre hatalı.'
          : e instanceof ApiError && e.code === 'OWNER_REQUIRED'
            ? 'Ekranı yalnızca dükkân sahibi kurabilir.'
            : errorText(e),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="b-form"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h1>{scope === 'BOARD_TV' ? 'Salon ekranı' : 'Tezgâh tableti'}</h1>
      <p className="b-muted">Dükkân sahibinin panel giriş bilgileriyle bir kez kurulur. Şifre bu cihazda saklanmaz.</p>
      <label className="b-field">
        <span>E-posta</span>
        <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required />
      </label>
      <label className="b-field">
        <span>Şifre</span>
        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
      </label>
      <label className="b-field">
        <span>Bu cihazın adı</span>
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
      </label>
      {error && (
        <p className="b-error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="b-btn b-btn-start b-btn-big" disabled={busy || !email || !password}>
        {busy ? 'Kuruluyor…' : 'Kur'}
      </button>
      <button type="button" className="b-link" onClick={onBack}>
        Geri
      </button>
    </form>
  );
}

function CodePairing({ onBack, onOwner, onReady }: { onBack: () => void; onOwner: () => void; onReady: (d: { token: string; scope: Scope }) => void }) {
  const [p, setP] = useState<{ code: string; token: string; expiresAt: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, tick] = useState(0);
  const ready = useRef(onReady);
  ready.current = onReady;

  // Kod al; süresi dolunca yenisini al; 3 saniyede bir eşleşti mi diye sor.
  useEffect(() => {
    let alive = true;
    let current: { code: string; token: string; expiresAt: number } | null = null;
    const fresh = async () => {
      try {
        const r = await startPairing();
        current = { code: r.code, token: r.token, expiresAt: Date.parse(r.expiresAt) };
        if (alive) {
          setP(current);
          setError(null);
        }
      } catch (e) {
        if (alive) setError(errorText(e));
      }
    };
    void fresh();
    const id = setInterval(async () => {
      tick((n) => n + 1);
      if (!current) return void fresh();
      try {
        const s = await pairingStatus(current.token);
        if (s.status === 'PAIRED' && alive) {
          // Kontrol: belirteç gerçekten bir ekrana bağlandı mı?
          await getMe(current.token);
          ready.current({ token: current.token, scope: 'BOARD_TV' });
        }
      } catch (e) {
        if (e instanceof ApiError && e.code === 'PAIRING_EXPIRED') {
          current = null;
          void fresh();
        }
      }
    }, 3000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  const left = p ? Math.max(0, Math.round((p.expiresAt - Date.now()) / 1000)) : 0;
  return (
    <div className="b-pairing">
      <h1>Salon ekranı</h1>
      <p className="b-muted">Tezgâh tabletinde sağ üstteki ⋯ menüsünden "TV ekranı ekle"ye dokun ve bu kodu yaz.</p>
      <div className="b-code" aria-live="polite" aria-label={p ? `Eşleştirme kodu ${p.code.split('').join(' ')}` : 'Kod alınıyor'}>
        {p ? `${p.code.slice(0, 3)} ${p.code.slice(3)}` : '··· ···'}
      </div>
      {p && (
        <p className="b-muted">
          Kod {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')} dakika geçerli; süresi dolunca yenisi gelir.
        </p>
      )}
      {error && (
        <p className="b-error" role="alert">
          {error}
        </p>
      )}
      <div className="b-pairing-links">
        <button type="button" className="b-link" onClick={onOwner}>
          Tablet yok mu? Dükkân sahibi girişiyle kur
        </button>
        <button type="button" className="b-link" onClick={onBack}>
          Geri
        </button>
      </div>
    </div>
  );
}
