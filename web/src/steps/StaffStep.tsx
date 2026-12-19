import type { Service, Shop, StaffMember } from '../api';
import { money } from '../format';
import { ChevronIcon } from '../ui';

export function StaffStep({
  shop,
  service,
  staff,
  selected,
  onPick,
  onChangeService,
}: {
  shop: Shop;
  service: Service;
  staff: StaffMember[];
  selected: string | null;
  onPick: (staffId: string | null) => void;
  onChangeService: () => void;
}) {
  return (
    <div className="body">
      <ServiceSummary shop={shop} service={service} onChange={onChangeService} />
      <h2 className="section-title">Kim yapsın?</h2>
      <div className="list">
        <button type="button" className={`row-card${selected === null ? ' picked' : ''}`} onClick={() => onPick(null)}>
          <span className="avatar avatar-any" aria-hidden="true">
            ?
          </span>
          <span className="row-main">
            <span className="row-title">Fark etmez</span>
            <span className="row-sub">İlk müsait berbere yazılırsın, daha çok saat görürsün</span>
          </span>
          <ChevronIcon />
        </button>
        {staff.map((m) => (
          <button key={m.id} type="button" className={`row-card${selected === m.id ? ' picked' : ''}`} onClick={() => onPick(m.id)}>
            <span className="avatar" style={{ background: m.color ?? undefined }} aria-hidden="true">
              {m.name.slice(0, 1).toLocaleUpperCase('tr-TR')}
            </span>
            <span className="row-main">
              <span className="row-title">{m.name}</span>
            </span>
            <ChevronIcon />
          </button>
        ))}
      </div>
    </div>
  );
}

export function ServiceSummary({ shop, service, onChange }: { shop: Shop; service: Service; onChange: () => void }) {
  return (
    <div className="summary-card">
      <div className="row-main">
        <span className="row-title">{service.name}</span>
        <span className="row-sub">
          {service.durationMin} dk · {money(service.priceMinor, shop.currency)}
        </span>
      </div>
      <button type="button" className="link-btn" onClick={onChange}>
        Değiştir
      </button>
    </div>
  );
}
