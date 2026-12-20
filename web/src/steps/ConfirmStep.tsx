import { useState } from 'react';
import { ApiError, book, errorText } from '../api';
import type { Booked, MsgChannel, Service, Shop, StaffMember } from '../api';
import { dateTimeLong, money, prettyPhone } from '../format';
import type { CustomerSession } from '../storage';
import { Notice } from '../ui';

export function ConfirmStep(p: {
  shop: Shop;
  service: Service;
  staff: StaffMember[];
  staffId: string | null;
  time: string;
  session: CustomerSession;
  onBooked: (b: Booked) => void;
  onSlotTaken: () => void;
  /** codeRequired: oturum kodsuz açılmıştı ama Süper Admin doğrulama kodunu açtı */
  onNeedVerify: (codeRequired?: boolean) => void;
  onChangeTime: () => void;
}) {
  const { shop, service, session } = p;
  const [note, setNote] = useState('');
  // Mesajlar nereden gelsin: doğrularken seçtiği (eski oturumda bilinmiyorsa WhatsApp)
  const [channel, setChannel] = useState<MsgChannel>(session.channel ?? 'WHATSAPP');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const staffName = p.staffId ? (p.staff.find((m) => m.id === p.staffId)?.name ?? '') : 'İlk müsait berber';

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const b = await book(shop.slug, session.token, {
        serviceId: service.id,
        staffId: p.staffId,
        startsAt: p.time,
        note: note.trim() || undefined,
        notifyChannel: shop.whatsapp ? channel : undefined,
      });
      p.onBooked(b);
    } catch (e) {
      if (e instanceof ApiError && (e.status === 401 || e.code === 'WRONG_SHOP')) return p.onNeedVerify(e.code === 'VERIFICATION_REQUIRED');
      if (e instanceof ApiError && e.code === 'SLOT_UNAVAILABLE') return p.onSlotTaken();
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="body">
        <div className="intro">
          <h2>Her şey doğru mu?</h2>
        </div>
        <dl className="details">
          <div>
            <dt>Hizmet</dt>
            <dd>
              {service.name} <span className="muted">· {service.durationMin} dk</span>
            </dd>
          </div>
          <div>
            <dt>Berber</dt>
            <dd>{staffName}</dd>
          </div>
          <div>
            <dt>Zaman</dt>
            <dd>
              {dateTimeLong(p.time, shop.timezone)}{' '}
              <button type="button" className="link-btn inline" onClick={p.onChangeTime}>
                Değiştir
              </button>
            </dd>
          </div>
          <div>
            <dt>Ücret</dt>
            <dd>
              {money(service.priceMinor, shop.currency)} <span className="muted">· ödeme dükkânda</span>
            </dd>
          </div>
          {shop.address && (
            <div>
              <dt>Adres</dt>
              <dd>{shop.address}</dd>
            </div>
          )}
          <div>
            <dt>Sen</dt>
            <dd>
              {session.name} <span className="muted">· {prettyPhone(session.phone)}</span>{' '}
              <button type="button" className="link-btn inline" onClick={() => p.onNeedVerify()}>
                Değiştir
              </button>
            </dd>
          </div>
          {shop.whatsapp && (
            <div>
              <dt>Mesajlar</dt>
              <dd>
                {channel === 'WHATSAPP' ? "WhatsApp'tan" : 'SMS ile'}{' '}
                <button type="button" className="link-btn inline" onClick={() => setChannel(channel === 'WHATSAPP' ? 'SMS' : 'WHATSAPP')}>
                  {channel === 'WHATSAPP' ? "SMS'e geç" : "WhatsApp'a geç"}
                </button>
              </dd>
            </div>
          )}
        </dl>
        <label className="field">
          <span>Berbere not (isteğe bağlı)</span>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={300} placeholder="Örneğin: yanlar kısa olsun" />
        </label>
        {error && <Notice tone="error">{error}</Notice>}
      </div>
      <footer className="bottom">
        <button type="button" className="btn" disabled={busy} onClick={() => void submit()}>
          {busy ? 'Randevu alınıyor…' : 'Randevuyu onayla'}
        </button>
      </footer>
    </>
  );
}
