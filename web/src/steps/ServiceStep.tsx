import { useEffect, useState } from 'react';
import { ApiError, getAppointment } from '../api';
import type { ManagedAppointment, Service, Shop } from '../api';
import { dateTimeLong, money } from '../format';
import { isSamsungBrowser, useInstall } from '../install';
import { linkProps } from '../router';
import { forgetAppointment, getFlag, savedAppointments, setFlag } from '../storage';
import { CalendarIcon, ChevronIcon, CloseIcon, MoreIcon, ShareIcon } from '../ui';

export function ServiceStep({ shop, selected, onPick }: { shop: Shop; selected: string | null; onPick: (s: Service) => void }) {
  return (
    <div className="body">
      <InstallHint shopName={shop.name} />
      <Upcoming shop={shop} />
      <h2 className="section-title">Ne yaptırmak istersin?</h2>
      <div className="list">
        {shop.services.map((s) => (
          <button key={s.id} type="button" className={`row-card${s.id === selected ? ' picked' : ''}`} onClick={() => onPick(s)}>
            <span className="row-main">
              <span className="row-title">{s.name}</span>
              <span className="row-sub">
                {s.durationMin} dk · {money(s.priceMinor, shop.currency)}
              </span>
            </span>
            <ChevronIcon />
          </button>
        ))}
        {shop.services.length === 0 && <p className="muted">Bu dükkân henüz hizmet eklemedi.</p>}
      </div>
    </div>
  );
}

/** Bu cihazdan alınmış, henüz gerçekleşmemiş randevular. */
function Upcoming({ shop }: { shop: Shop }) {
  const [items, setItems] = useState<(ManagedAppointment & { token: string })[]>([]);
  useEffect(() => {
    let alive = true;
    const saved = savedAppointments(shop.slug);
    Promise.all(
      saved.map(async (s) => {
        try {
          const a = await getAppointment(s.manageToken);
          const active = (a.status === 'BOOKED' || a.status === 'CHECKED_IN' || a.status === 'IN_PROGRESS') && Date.parse(a.endsAt) > Date.now();
          if (!active) forgetAppointment(s.manageToken);
          return active ? { ...a, token: s.manageToken } : null;
        } catch (e) {
          if (e instanceof ApiError && e.status === 404) forgetAppointment(s.manageToken);
          return null;
        }
      }),
    ).then((list) => alive && setItems(list.filter((x): x is ManagedAppointment & { token: string } => x !== null)));
    return () => {
      alive = false;
    };
  }, [shop.slug]);

  if (items.length === 0) return null;
  return (
    <section className="upcoming" aria-label="Yaklaşan randevuların">
      <h2 className="section-title">Yaklaşan randevun</h2>
      {items.map((a) => (
        <a key={a.token} className="row-card upcoming-card" {...linkProps(`/r/${a.token}`)}>
          <span className="upcoming-icon" aria-hidden="true">
            <CalendarIcon />
          </span>
          <span className="row-main">
            <span className="row-title">{dateTimeLong(a.startsAt, a.shop.timezone)}</span>
            <span className="row-sub">
              {a.serviceName} · {a.staffName}
            </span>
          </span>
          <ChevronIcon />
        </a>
      ))}
    </section>
  );
}

function InstallHint({ shopName }: { shopName: string }) {
  const { mode, install } = useInstall();
  const [hidden, setHidden] = useState(() => getFlag('kurulum-gizle') === '1');
  if (!mode || hidden) return null;
  const close = () => {
    setFlag('kurulum-gizle', '1');
    setHidden(true);
  };
  return (
    <div className="install">
      <div className="install-text">
        <strong>{shopName} telefonunda uygulama gibi dursun</strong>
        {mode === 'prompt' ? (
          <span>Bir dahaki randevunu ana ekrandan tek dokunuşla al.</span>
        ) : mode === 'android' ? (
          isSamsungBrowser() ? (
            <span>
              Alttaki <b>≡</b> menüsüne dokun, <b>Sayfayı ekle</b> &gt; <b>Ana ekran</b>'ı seç.
            </span>
          ) : (
            <span>
              Sağ üstteki <MoreIcon /> menüsüne dokun, ardından <b>Ana ekrana ekle</b>'yi seç.
            </span>
          )
        ) : (
          <span>
            Safari'de alttaki <ShareIcon /> Paylaş simgesine dokun, ardından <b>Ana Ekrana Ekle</b>'yi seç.
          </span>
        )}
      </div>
      {mode === 'prompt' && (
        <button type="button" className="btn btn-small" onClick={() => void install()}>
          Ana ekrana ekle
        </button>
      )}
      <button type="button" className="notice-close" aria-label="Kapat" onClick={close}>
        <CloseIcon />
      </button>
    </div>
  );
}
