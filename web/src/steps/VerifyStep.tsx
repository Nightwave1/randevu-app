import { useEffect, useRef, useState } from 'react';
import { ApiError, errorText, requestCode, startSession, verifyCode } from '../api';
import type { MsgChannel, Shop } from '../api';
import { normalizeTrMobile, prettyPhone } from '../format';
import type { CustomerSession } from '../storage';
import { lastPerson } from '../storage';
import { ChatIcon, Notice, SmsIcon } from '../ui';

const RESEND_AFTER_SEC = 60;
/** WhatsApp'tan gelmeyen kod için "SMS ile gönder" bu kadar saniye sonra açılır (WhatsApp genelde hemen gelir). */
const SMS_FALLBACK_AFTER_SEC = 15;

const VIA: Record<MsgChannel, string> = { WHATSAPP: "WhatsApp'tan", SMS: 'SMS ile' };

export function VerifyStep({ shop, onVerified }: { shop: Shop; onVerified: (s: CustomerSession) => void }) {
  const prev = lastPerson();
  const [phase, setPhase] = useState<'form' | 'code'>('form');
  const [name, setName] = useState(prev?.name ?? '');
  const [phone, setPhone] = useState(prev ? prettyPhone(prev.phone) : '');
  // WhatsApp sunuluyorsa seçili gelir (daha önce SMS'i seçtiyse SMS)
  const [channel, setChannel] = useState<MsgChannel>(shop.whatsapp && prev?.channel !== 'SMS' ? 'WHATSAPP' : 'SMS');
  const [sent, setSent] = useState<{ to: string; channel: MsgChannel; fallback: boolean } | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(0);
  const codeRef = useRef<HTMLInputElement>(null);
  // Doğrulama kodu kapalıysa (Süper Admin) ad ve telefon yeter; sayfa açıkken ayar değişirse sunucunun yanıtına uyulur
  const [plain, setPlain] = useState(!shop.verification);

  useEffect(() => {
    if (wait <= 0) return;
    const id = setTimeout(() => setWait((n) => n - 1), 1000);
    return () => clearTimeout(id);
  }, [wait]);

  useEffect(() => {
    if (phase === 'code') codeRef.current?.focus();
  }, [phase, sent]);

  const send = async (via: MsgChannel) => {
    setError(null);
    if (name.trim().length < 2) return setError('Adını ve soyadını yaz.');
    const e164 = normalizeTrMobile(phone);
    if (!e164) return setError('Geçerli bir cep telefonu numarası gir. Örnek: 0532 123 45 67');
    setBusy(true);
    try {
      if (plain) {
        const r = await startSession(shop.slug, { name: name.trim(), phone: e164, channel: shop.whatsapp ? via : undefined });
        onVerified({ token: r.token, name: r.customer.name, phone: r.customer.phone, channel: r.customer.notifyChannel });
        return;
      }
      const r = await requestCode(shop.slug, e164, shop.whatsapp ? via : 'SMS');
      setSent({ to: e164, channel: r.channel, fallback: r.fallback });
      setCode('');
      setPhase('code');
      setWait(r.channel === 'WHATSAPP' ? SMS_FALLBACK_AFTER_SEC : RESEND_AFTER_SEC);
    } catch (e) {
      // Süper Admin bu arada kodu açtı / kapattı: formu ona göre değiştir, müşteri yeniden bassın
      if (e instanceof ApiError && e.code === 'VERIFICATION_REQUIRED') {
        setPlain(false);
        setError('Randevuyu onaylamak için telefonuna kod göndereceğiz. Yeniden dokun.');
      } else if (e instanceof ApiError && e.code === 'VERIFICATION_OFF') {
        setPlain(true);
        setError(null);
      } else setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const verify = async (c: string) => {
    if (!sent) return;
    setBusy(true);
    setError(null);
    try {
      const r = await verifyCode(shop.slug, { phone: sent.to, code: c, name: name.trim() });
      onVerified({ token: r.token, name: r.customer.name, phone: r.customer.phone, channel: r.customer.notifyChannel });
    } catch (e) {
      setError(errorText(e));
      setCode('');
      codeRef.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  if (phase === 'form') {
    return (
      <form
        className="body"
        onSubmit={(e) => {
          e.preventDefault();
          void send(channel);
        }}
        noValidate
      >
        <div className="intro">
          <h2>Seni tanıyalım</h2>
          <p className="muted">
            {plain
              ? 'Randevu onayını ve hatırlatmaları bu numaraya göndereceğiz.'
              : 'Randevunu onaylamak için telefonuna 6 haneli bir kod göndereceğiz. Bu cihazda bir kez yapman yeterli.'}
          </p>
        </div>
        <label className="field">
          <span>Ad soyad</span>
          <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" autoCapitalize="words" enterKeyHint="next" maxLength={80} />
        </label>
        <label className="field">
          <span>Cep telefonu</span>
          <input
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            placeholder="05xx xxx xx xx"
            enterKeyHint="send"
            maxLength={20}
          />
        </label>
        {shop.whatsapp && (
          <fieldset className="via">
            <legend>{plain ? 'Hatırlatmalar nereden gelsin?' : 'Kod ve mesajlar nereden gelsin?'}</legend>
            <div className="via-options">
              <label className={`via-option${channel === 'WHATSAPP' ? ' on' : ''}`}>
                <input type="radio" name="via" checked={channel === 'WHATSAPP'} onChange={() => setChannel('WHATSAPP')} />
                <span className="via-icon" aria-hidden="true">
                  <ChatIcon size={18} />
                </span>
                <span className="via-text">
                  <strong>WhatsApp</strong>
                  <small>Sohbet olarak gelir</small>
                </span>
              </label>
              <label className={`via-option${channel === 'SMS' ? ' on' : ''}`}>
                <input type="radio" name="via" checked={channel === 'SMS'} onChange={() => setChannel('SMS')} />
                <span className="via-icon" aria-hidden="true">
                  <SmsIcon size={18} />
                </span>
                <span className="via-text">
                  <strong>SMS</strong>
                  <small>Kısa mesajla gelir</small>
                </span>
              </label>
            </div>
          </fieldset>
        )}
        {error && <Notice tone="error">{error}</Notice>}
        <p className="fine">
          Numaran yalnızca randevu onayı ve hatırlatması için kullanılır.
          {plain
            ? ' Numaranı doğru yazdığından emin ol.'
            : shop.whatsapp && channel === 'WHATSAPP' && ' Onay ve hatırlatmalar da WhatsApp\'tan gelir; numarada WhatsApp yoksa SMS gelir.'}
        </p>
        <button type="submit" className="btn" disabled={busy}>
          {plain ? (busy ? 'Bekle…' : 'Devam et') : busy ? 'Gönderiliyor…' : shop.whatsapp ? `Kodu ${VIA[channel]} gönder` : 'Kod gönder'}
        </button>
      </form>
    );
  }

  const onWhatsApp = sent?.channel === 'WHATSAPP';
  return (
    <form
      className="body"
      onSubmit={(e) => {
        e.preventDefault();
        if (code.length === 6) void verify(code);
      }}
      noValidate
    >
      <div className="intro">
        <h2>Kodu gir</h2>
        <p className="muted">
          <b>{sent ? prettyPhone(sent.to) : ''}</b> numarasına {onWhatsApp ? "WhatsApp'tan" : 'SMS ile'} gönderdiğimiz 6 haneli kodu yaz.{' '}
          <button type="button" className="link-btn inline" onClick={() => setPhase('form')}>
            Numarayı değiştir
          </button>
        </p>
      </div>
      {sent?.fallback && <Notice tone="info">Kodu WhatsApp'a gönderemedik, SMS ile gönderdik. Mesajların da SMS ile gelecek.</Notice>}
      <label className="field">
        <span>Doğrulama kodu</span>
        <input
          ref={codeRef}
          className="code-input"
          value={code}
          onChange={(e) => {
            const digits = e.target.value.replace(/\D/g, '').slice(0, 6);
            setCode(digits);
            if (digits.length === 6 && !busy) void verify(digits);
          }}
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]*"
          maxLength={6}
          aria-describedby="code-help"
        />
      </label>
      {error && <Notice tone="error">{error}</Notice>}
      <p id="code-help" className="fine">
        Kod 5 dakika geçerlidir.{' '}
        {onWhatsApp ? (
          wait > 0 ? (
            <>Kod gelmezse {wait} saniye sonra SMS ile isteyebilirsin.</>
          ) : (
            <>
              Kod gelmedi mi?{' '}
              <button type="button" className="link-btn inline" disabled={busy} onClick={() => void send('SMS')}>
                SMS ile gönder
              </button>
            </>
          )
        ) : wait > 0 ? (
          <>Yeni kod {wait} saniye sonra istenebilir.</>
        ) : (
          <button type="button" className="link-btn inline" disabled={busy} onClick={() => void send('SMS')}>
            Kodu tekrar gönder
          </button>
        )}
      </p>
      <button type="submit" className="btn" disabled={busy || code.length !== 6}>
        {busy ? 'Kontrol ediliyor…' : 'Doğrula'}
      </button>
    </form>
  );
}
