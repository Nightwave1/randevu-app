import { useEffect, useState } from 'react';
import { ApiError, cancelAppointment, errorText, getAppointment, setMessageChannel } from '../api';
import type { AppointmentStatus, ManagedAppointment, MsgChannel } from '../api';
import { dateTimeLong, downloadIcs, money } from '../format';
import { PushCard } from '../PushCard';
import { linkProps } from '../router';
import { forgetAppointment } from '../storage';
import { CalendarIcon, Loading, Notice, Page, ScissorsIcon, ShopHeader } from '../ui';

const STATUS: Record<AppointmentStatus, { label: string; tone: 'ok' | 'info' | 'muted' | 'bad' }> = {
  BOOKED: { label: 'Onaylandı', tone: 'ok' },
  CHECKED_IN: { label: 'Dükkândasın, sıradasın', tone: 'info' },
  IN_PROGRESS: { label: 'İşlemde', tone: 'info' },
  COMPLETED: { label: 'Tamamlandı', tone: 'muted' },
  NO_SHOW: { label: 'Gelinmedi', tone: 'bad' },
  CANCELED: { label: 'İptal edildi', tone: 'bad' },
};

/** SMS'teki bağlantı (/r/:token): giriş gerekmeden randevuyu gösterir, iptal ettirir. */
export function ManagePage({ token }: { token: string }) {
  const [a, setA] = useState<ManagedAppointment | null>(null);
  const [error, setError] = useState<{ notFound: boolean; text: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [channelNote, setChannelNote] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    getAppointment(token)
      .then((x) => {
        if (!alive) return;
        setA(x);
        document.title = `Randevun · ${x.shop.name}`;
      })
      .catch((e) => alive && setError({ notFound: e instanceof ApiError && e.status === 404, text: errorText(e) }));
    return () => {
      alive = false;
    };
  }, [token]);

  if (error) {
    return (
      <Page>
        <div className="empty">
          <div className="logo big" aria-hidden="true">
            <ScissorsIcon size={28} />
          </div>
          <h1>{error.notFound ? 'Randevu bulunamadı' : 'Sayfa açılamadı'}</h1>
          <p className="muted">{error.notFound ? 'Bağlantı hatalı ya da eski olabilir.' : error.text}</p>
        </div>
      </Page>
    );
  }
  if (!a) {
    return (
      <Page>
        <Loading />
      </Page>
    );
  }

  const st = STATUS[a.status];
  const active = a.status === 'BOOKED' || a.status === 'CHECKED_IN';

  // Mesajlar WhatsApp'tan mı SMS'ten mi gelsin: müşterinin bu dükkândaki bütün randevuları için
  const switchChannel = async (to: MsgChannel) => {
    setBusy(true);
    setActionError(null);
    try {
      const r = await setMessageChannel(token, to);
      setA({ ...a, messages: { ...a.messages, channel: r.channel } });
      setChannelNote(r.channel === 'WHATSAPP' ? "Bundan sonraki mesajların WhatsApp'tan gelecek." : 'Bundan sonraki mesajların SMS ile gelecek.');
    } catch (e) {
      setActionError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    setBusy(true);
    setActionError(null);
    try {
      await cancelAppointment(token);
      forgetAppointment(token);
      setA({ ...a, status: 'CANCELED', cancellable: false });
      setConfirming(false);
    } catch (e) {
      setActionError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page>
      <ShopHeader shop={{ name: a.shop.name, address: a.shop.address, phone: a.shop.phone, logoUrl: a.shop.logoUrl, location: a.shop.location }} />
      <div className="body">
        <div className="intro">
          <span className={`badge badge-${st.tone}`}>{st.label}</span>
          <h2>{dateTimeLong(a.startsAt, a.shop.timezone)}</h2>
        </div>
        <dl className="details">
          <div>
            <dt>Hizmet</dt>
            <dd>{a.serviceName}</dd>
          </div>
          <div>
            <dt>Berber</dt>
            <dd>{a.staffName}</dd>
          </div>
          <div>
            <dt>Ücret</dt>
            <dd>{money(a.priceMinor, a.shop.currency)}</dd>
          </div>
          {a.shop.address && (
            <div>
              <dt>Adres</dt>
              <dd>{a.shop.address}</dd>
            </div>
          )}
          {active && a.cancellable && a.messages.whatsapp && (
            <div>
              <dt>Mesajlar</dt>
              <dd>
                {a.messages.channel === 'WHATSAPP' ? "WhatsApp'tan" : 'SMS ile'}{' '}
                <button
                  type="button"
                  className="link-btn inline"
                  disabled={busy}
                  onClick={() => void switchChannel(a.messages.channel === 'WHATSAPP' ? 'SMS' : 'WHATSAPP')}
                >
                  {a.messages.channel === 'WHATSAPP' ? "SMS'e geç" : "WhatsApp'a geç"}
                </button>
              </dd>
            </div>
          )}
        </dl>

        {channelNote && (
          <Notice tone="info" onClose={() => setChannelNote(null)}>
            {channelNote}
          </Notice>
        )}
        {actionError && <Notice tone="error">{actionError}</Notice>}
        {active && a.cancellable && <PushCard manageToken={token} pushKey={a.pushKey} pushOnly1h={a.pushOnly1h} channel={a.messages.channel} />}

        <div className="actions">
          {active && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() =>
                downloadIcs({
                  id: a.id,
                  title: `${a.serviceName} · ${a.shop.name}`,
                  startsAt: a.startsAt,
                  endsAt: a.endsAt,
                  location: a.shop.address,
                  url: location.href,
                })
              }
            >
              <CalendarIcon /> Takvime ekle
            </button>
          )}
          {a.cancellable && !confirming && (
            <button type="button" className="btn btn-danger-outline" onClick={() => setConfirming(true)}>
              Randevuyu iptal et
            </button>
          )}
          {a.cancellable && confirming && (
            <div className="confirm-box" role="group" aria-label="İptal onayı">
              <p>Randevun iptal edilecek ve saat başkasına açılacak. Emin misin?</p>
              <div className="confirm-actions">
                <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void cancel()}>
                  {busy ? 'İptal ediliyor…' : 'Evet, iptal et'}
                </button>
                <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setConfirming(false)}>
                  Vazgeç
                </button>
              </div>
            </div>
          )}
          {active && !a.cancellable && <p className="fine">Randevu saati geçtiği için buradan iptal edilemez. Dükkânı arayabilirsin.</p>}
          <a className={a.status === 'CANCELED' ? 'btn' : 'link-btn'} {...linkProps(`/${a.shop.slug}`)}>
            {a.status === 'CANCELED' ? 'Yeni randevu al' : `${a.shop.name} · yeni randevu`}
          </a>
        </div>
      </div>
    </Page>
  );
}
