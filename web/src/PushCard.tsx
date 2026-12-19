import { useEffect, useState } from 'react';
import { ApiError, errorText } from './api';
import type { MsgChannel } from './api';
import { PermissionError, disable, enable, isEnabled, permission, pushSupport } from './push';
import { BellIcon, CheckIcon, ShareIcon } from './ui';

type State = 'checking' | 'off' | 'on' | 'denied' | 'ios-install' | 'hidden';

/**
 * "Bildirimleri aç": randevu alındı ve randevum sayfalarında. Hatırlatma SMS'le (ya da müşterinin seçtiği
 * WhatsApp'tan) gelmeye devam eder; bildirim ücretsiz bir ektir. Sunucuda anahtar yoksa ya da tarayıcı
 * desteklemiyorsa hiç görünmez. WhatsApp'ı seçen iPhone kullanıcısına "ana ekrana ekle" önerilmez: WhatsApp'ı
 * seçen zaten uygulama eklemek istemeyen müşteridir.
 */
export function PushCard({
  manageToken,
  pushKey,
  pushOnly1h = false,
  channel = 'SMS',
}: {
  manageToken: string;
  pushKey: string | null;
  pushOnly1h?: boolean;
  channel?: MsgChannel;
}) {
  const wa = channel === 'WHATSAPP';
  const [state, setState] = useState<State>('checking');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reminders, setReminders] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    const support = pushSupport();
    if (!pushKey || support === 'unsupported') return setState('hidden');
    if (support === 'ios-install') return setState(wa ? 'hidden' : 'ios-install');
    if (permission() === 'denied') return setState('denied');
    isEnabled(manageToken)
      .then((on) => alive && setState(on ? 'on' : 'off'))
      .catch(() => alive && setState('off'));
    return () => {
      alive = false;
    };
  }, [manageToken, pushKey, wa]);

  // iPhone: ana ekrana bu randevunun sayfasıyla eklensin; uygulama oradan açılınca bildirim açılabilir
  useEffect(() => {
    if (state !== 'ios-install') return;
    let link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    const previous = link?.getAttribute('href') ?? null;
    if (!link) {
      link = document.createElement('link');
      link.rel = 'manifest';
      document.head.appendChild(link);
    }
    link.href = `/public/appointments/${encodeURIComponent(manageToken)}/manifest.webmanifest`;
    return () => {
      if (previous) link.setAttribute('href', previous);
      else link.remove();
    };
  }, [state, manageToken]);

  if (state === 'hidden' || state === 'checking') return null;

  const turnOn = async () => {
    setBusy(true);
    setError(null);
    try {
      setReminders(await enable(manageToken, pushKey!));
      setState('on');
    } catch (e) {
      if (e instanceof PermissionError) setState(e.state === 'denied' ? 'denied' : 'off');
      else setError(e instanceof ApiError ? errorText(e) : 'Bildirim açılamadı. İnternet bağlantını kontrol edip tekrar dene.');
    } finally {
      setBusy(false);
    }
  };
  const turnOff = async () => {
    setBusy(true);
    setError(null);
    try {
      await disable(manageToken);
      setState('off');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (state === 'on') {
    return (
      <section className="push push-on" aria-live="polite">
        <span className="push-icon" aria-hidden="true">
          <CheckIcon size={18} />
        </span>
        <div className="push-text">
          <strong>Bu telefona bildirim gelecek</strong>
          <span>
            {reminders === 0
              ? 'Bundan sonraki randevularında hatırlatma bildirim olarak da gelir.'
              : pushOnly1h
                ? `Randevundan 1 saat önceki hatırlatma bildirim olarak gelir; diğer mesajlar ${wa ? "WhatsApp'tan" : 'SMS ile'}.`
                : `Randevundan önce hatırlatma bildirim olarak da gelir; ${wa ? 'WhatsApp mesajı da gelir.' : 'SMS de gelir.'}`}
          </span>
          {error && <span className="push-error">{error}</span>}
        </div>
        <button type="button" className="link-btn push-off" disabled={busy} onClick={() => void turnOff()}>
          Kapat
        </button>
      </section>
    );
  }

  if (state === 'denied') {
    return (
      <section className="push push-muted">
        <span className="push-icon" aria-hidden="true">
          <BellIcon size={18} />
        </span>
        <div className="push-text">
          <strong>Bildirimler bu tarayıcıda kapalı</strong>
          <span>Açmak için tarayıcının site ayarlarından bu sayfaya bildirim izni ver. Hatırlatma {wa ? "WhatsApp'tan" : "SMS'le"} gelmeye devam eder.</span>
        </div>
      </section>
    );
  }

  if (state === 'ios-install') {
    return (
      <section className="push">
        <span className="push-icon" aria-hidden="true">
          <BellIcon size={18} />
        </span>
        <div className="push-text">
          <strong>Hatırlatmayı bildirim olarak da al</strong>
          <span>
            iPhone'da bildirim için önce bu sayfayı ana ekrana ekle: <ShareIcon /> Paylaş simgesine dokun, <b>Ana Ekrana Ekle</b>'yi seç. Sonra ana ekrandaki
            simgeden açıp <b>Bildirimleri aç</b>'a dokun.
          </span>
        </div>
      </section>
    );
  }

  return (
    <section className="push">
      <span className="push-icon" aria-hidden="true">
        <BellIcon size={18} />
      </span>
      <div className="push-text">
        <strong>Hatırlatmayı bildirim olarak da al</strong>
        <span>
          {pushOnly1h
            ? `Randevundan önce bu telefona ücretsiz bildirim gelir. 1 saat önceki hatırlatma yalnızca bildirimle gelir; bildirim gidemezse ${wa ? 'WhatsApp mesajı' : 'SMS'} gelir.`
            : `Randevundan önce bu telefona ücretsiz bildirim gelir. ${wa ? 'WhatsApp mesajı da' : 'SMS de'} gelmeye devam eder.`}
        </span>
        {error && (
          <span className="push-error" role="alert">
            {error}
          </span>
        )}
      </div>
      <button type="button" className="btn btn-small" disabled={busy} onClick={() => void turnOn()}>
        {busy ? 'Açılıyor…' : 'Bildirimleri aç'}
      </button>
    </section>
  );
}
