import type { Booked, Shop } from '../api';
import { dateTimeLong, downloadIcs, money } from '../format';
import { PushCard } from '../PushCard';
import { navigate } from '../router';
import { CalendarIcon, CheckIcon } from '../ui';

export function DoneStep({ shop, booked, onNew }: { shop: Shop; booked: Booked; onNew: () => void }) {
  const staffName = shop.staff.find((m) => m.id === booked.staffId)?.name ?? '';
  const manageUrl = `${location.origin}/r/${booked.manageToken}`;
  return (
    <div className="body done">
      <div className="done-mark" aria-hidden="true">
        <CheckIcon size={34} />
      </div>
      <div className="intro center">
        <h2>Randevun alındı</h2>
        <p className="muted">
          {booked.notifyChannel === 'WHATSAPP' ? "Randevundan önce WhatsApp'tan hatırlatma göndereceğiz." : 'Randevundan önce SMS ile hatırlatma göndereceğiz.'}
        </p>
      </div>
      <dl className="details">
        <div>
          <dt>Zaman</dt>
          <dd>{dateTimeLong(booked.startsAt, shop.timezone)}</dd>
        </div>
        <div>
          <dt>Hizmet</dt>
          <dd>{booked.serviceName}</dd>
        </div>
        <div>
          <dt>Berber</dt>
          <dd>{staffName}</dd>
        </div>
        <div>
          <dt>Ücret</dt>
          <dd>{money(booked.priceMinor, shop.currency)}</dd>
        </div>
        {shop.address && (
          <div>
            <dt>Adres</dt>
            <dd>{shop.address}</dd>
          </div>
        )}
      </dl>
      <PushCard manageToken={booked.manageToken} pushKey={shop.pushKey} pushOnly1h={shop.pushOnly1h} channel={booked.notifyChannel} />
      <div className="actions">
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() =>
            downloadIcs({
              id: booked.id,
              title: `${booked.serviceName} · ${shop.name}`,
              startsAt: booked.startsAt,
              endsAt: booked.endsAt,
              location: shop.address,
              url: manageUrl,
            })
          }
        >
          <CalendarIcon /> Takvime ekle
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => navigate(`/r/${booked.manageToken}`)}>
          Randevumu gör ya da iptal et
        </button>
        <button type="button" className="link-btn" onClick={onNew}>
          Yeni randevu al
        </button>
      </div>
    </div>
  );
}
