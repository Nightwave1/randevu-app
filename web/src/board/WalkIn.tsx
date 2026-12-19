// Tezgâh: kapıdan gelen müşteri, boş koltuğa alma ve koltuk ekleme pencereleri.
import { useEffect, useRef, useState } from 'react';
import { ApiError, errorText } from '../api';
import { addChair, addWalkIn, moveToChair } from './api';
import type { BoardData, BoardService, QueueRow } from './api';
import { hm } from './common';

const MIN = 60_000;

/** Hizmeti bu çalışan veriyor mu (staffIds null = herkes). */
export const offers = (s: BoardService | undefined, staffId: string) => !s || s.staffIds === null || s.staffIds.includes(staffId);

/**
 * Boş koltuğa alınabilecek gelmiş müşteri: başka çalışanı bekleyen, hizmeti bu çalışanın da verdiği ve
 * bu çalışanın bir sonraki randevusuna yetişen. Koltuğu dolu olan çalışanı bekleyenler önce.
 */
export function takeCandidate(data: BoardData, staffId: string, now: number): QueueRow | null {
  const own = data.queue.filter((q) => q.staffId === staffId);
  if (own[0]?.status === 'CHECKED_IN') return null; // kendi müşterisi geldiyse önce o
  const limit = own.length ? Date.parse(own[0].startsAt) : Infinity;
  const busy = new Set(data.inChair.map((c) => c.staffId));
  const svc = (id?: string) => data.services?.find((s) => s.id === id);
  const fits = data.queue.filter(
    (q) => q.staffId !== staffId && q.status === 'CHECKED_IN' && offers(svc(q.serviceId), staffId) && now + q.durationMin * MIN <= limit,
  );
  return fits.find((q) => busy.has(q.staffId)) ?? fits[0] ?? null;
}

function useEscape(onClose: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
}

// ───────────────────────── kapıdan gelen müşteri ─────────────────────────

export function WalkInDialog(p: {
  token: string;
  data: BoardData;
  staffId: string | null;
  onClose: () => void;
  onDone: (text: string) => void;
  onUnpaired: () => void;
}) {
  const { data } = p;
  const services = data.services ?? [];
  const tz = data.shop.timezone;
  const busyBy = (id: string) => data.inChair.find((c) => c.staffId === id)?.customerName ?? null;
  // Varsayılan koltuk: verilen, yoksa ilk boş, yoksa ilk koltuk
  const [staffId, setStaffId] = useState(p.staffId ?? data.staff.find((s) => !busyBy(s.id))?.id ?? data.staff[0]?.id ?? '');
  const [serviceId, setServiceId] = useState(services.find((s) => offers(s, staffId))?.id ?? '');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState<'now' | 'queue' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  useEscape(p.onClose);
  useEffect(() => nameRef.current?.focus(), []);

  const service = services.find((s) => s.id === serviceId);
  const pickStaff = (id: string) => {
    setStaffId(id);
    setError(null);
    if (!offers(service, id)) setServiceId(services.find((s) => offers(s, id))?.id ?? '');
  };
  const staffName = data.staff.find((s) => s.id === staffId)?.name ?? '';
  const chairBusy = staffId ? busyBy(staffId) : null;

  const submit = async (start: 'now' | 'queue') => {
    if (busy) return;
    if (name.trim().length < 2) return setError('Müşterinin adını yaz.');
    if (!staffId || !serviceId) return setError('Koltuk ve hizmet seç.');
    setBusy(start);
    setError(null);
    try {
      const r = await addWalkIn(p.token, { name: name.trim(), phone: phone.trim(), serviceId, staffId, start });
      p.onDone(r.status === 'IN_PROGRESS' ? `${r.customerName} koltuğa alındı · ${r.staffName}` : `${r.customerName} sıraya eklendi · ${r.staffName} · tahmini ${hm(r.startsAt, tz)}`);
    } catch (e) {
      const b = e instanceof ApiError ? (e.body as Record<string, unknown> | null) : null;
      if (e instanceof ApiError && e.status === 401) return p.onUnpaired();
      setError(
        !(e instanceof ApiError)
          ? errorText(e)
          : e.code === 'CHAIR_BUSY'
            ? `${staffName} şu an ${String(b?.customerName ?? '')} ile işlemde. Sıraya ekleyebilir ya da boş bir koltuk seçebilirsin.`
            : e.code === 'OVERLAPS_BOOKING'
              ? `Sıradaki randevu ${hm(String(b?.startsAt), tz)} · ${String(b?.customerName ?? '')}. Şimdi başlarsa yetişmez${Number(b?.freeMin) > 0 ? ` (${String(b?.freeMin)} dk boş)` : ''}. Sıraya ekle ya da başka koltuk seç.`
              : e.code === 'SERVICE_NOT_OFFERED'
                ? `${staffName} bu hizmeti vermiyor. Başka koltuk ya da hizmet seç.`
                : e.code === 'INVALID_PHONE'
                  ? 'Telefon numarası geçersiz. 05xx xxx xx xx biçiminde yaz ya da boş bırak.'
                  : e.code === 'STAFF_NOT_FOUND' || e.code === 'SERVICE_NOT_FOUND'
                    ? 'Koltuk ya da hizmet bu arada değişmiş. Pencereyi kapatıp yeniden dene.'
                    : e.code === 'VALIDATION'
                      ? 'Bilgileri kontrol et: ad en az 2 harf olmalı.'
                      : errorText(e),
      );
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="b-modal" role="dialog" aria-modal="true" aria-labelledby="walk-title" onClick={(e) => e.target === e.currentTarget && p.onClose()}>
      <form
        className="b-modal-box b-walk"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(chairBusy ? 'queue' : 'now');
        }}
      >
        <div className="b-menu-head">
          <h2 id="walk-title">Kapıdan gelen müşteri</h2>
          <button type="button" className="b-icon-btn" aria-label="Kapat" onClick={p.onClose}>
            ✕
          </button>
        </div>
        {services.length === 0 || data.staff.length === 0 ? (
          <p>Önce panelden {data.staff.length === 0 ? 'çalışan' : 'hizmet'} eklenmeli.</p>
        ) : (
          <>
            <div className="b-walk-row">
              <label className="b-field">
                <span>Adı</span>
                <input ref={nameRef} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="off" placeholder="Örn. Ali" />
              </label>
              <label className="b-field">
                <span>
                  Telefon <em className="b-opt">isteğe bağlı</em>
                </span>
                <input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" autoComplete="off" maxLength={20} placeholder="05xx xxx xx xx" />
              </label>
            </div>

            <fieldset className="b-pick">
              <legend>Koltuk</legend>
              <div className="b-pick-list">
                {data.staff.map((s) => {
                  const who = busyBy(s.id);
                  return (
                    <button key={s.id} type="button" className={`b-pick-btn${s.id === staffId ? ' on' : ''}`} aria-pressed={s.id === staffId} onClick={() => pickStaff(s.id)}>
                      <strong>{s.name}</strong>
                      <span className={who ? 'b-pick-busy' : 'b-pick-free'}>{who ? 'dolu' : 'boş'}</span>
                    </button>
                  );
                })}
              </div>
            </fieldset>

            <fieldset className="b-pick">
              <legend>Hizmet</legend>
              <div className="b-pick-list">
                {services.map((s) => {
                  const ok = offers(s, staffId);
                  return (
                    <button
                      key={s.id}
                      type="button"
                      className={`b-pick-btn${s.id === serviceId ? ' on' : ''}`}
                      aria-pressed={s.id === serviceId}
                      disabled={!ok}
                      title={ok ? undefined : `${staffName} bu hizmeti vermiyor`}
                      onClick={() => {
                        setServiceId(s.id);
                        setError(null);
                      }}
                    >
                      <strong>{s.name}</strong>
                      <span>{s.durationMin} dk</span>
                    </button>
                  );
                })}
              </div>
            </fieldset>

            <p className="b-muted b-walk-note">
              {chairBusy ? `${staffName} şu an ${chairBusy} ile işlemde: müşteri sıraya eklenir.` : 'Telefon yazılırsa müşteri kaydına eklenir. Müşteri karşında olduğu için mesaj gönderilmez.'}
            </p>
            {error && (
              <p className="b-error" role="alert">
                {error}
              </p>
            )}
            <div className="b-modal-actions">
              <button type="button" className="b-btn b-btn-secondary" disabled={busy !== null} onClick={() => void submit('queue')}>
                {busy === 'queue' ? 'Ekleniyor…' : 'Sıraya ekle'}
              </button>
              <button type="submit" className="b-btn b-btn-start" disabled={busy !== null || chairBusy !== null}>
                {busy === 'now' ? 'Başlatılıyor…' : 'Hemen başla'}
              </button>
            </div>
          </>
        )}
      </form>
    </div>
  );
}

// ───────────────────────── gelmiş müşteriyi boş koltuğa al ─────────────────────────

export function MoveDialog(p: { token: string; row: QueueRow; toStaff: { id: string; name: string }; fromName: string; onClose: () => void; onDone: (text: string) => void; onUnpaired: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEscape(p.onClose);

  const go = async () => {
    if (busy || p.row.revision === undefined) return;
    setBusy(true);
    setError(null);
    try {
      await moveToChair(p.token, p.row.id, { staffId: p.toStaff.id, revision: p.row.revision });
      p.onDone(`${p.row.customerName} işleme alındı · ${p.toStaff.name}`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return p.onUnpaired();
      setError(
        e instanceof ApiError && (e.code === 'STALE_REVISION' || e.code === 'NOT_ARRIVED' || e.code === 'NOT_FOUND')
          ? 'Bu randevu bu arada değişmiş. Pencereyi kapatıp listeye yeniden bak.'
          : e instanceof ApiError && e.code === 'CHAIR_BUSY'
            ? `${p.toStaff.name} koltuğu bu arada doldu.`
            : e instanceof ApiError && e.code === 'OVERLAPS_BOOKING'
              ? `${p.toStaff.name} için sıradaki randevuya yetişmez.`
              : e instanceof ApiError && e.code === 'SERVICE_NOT_OFFERED'
                ? `${p.toStaff.name} bu hizmeti vermiyor.`
                : errorText(e),
      );
      setBusy(false);
    }
  };

  return (
    <div className="b-modal" role="dialog" aria-modal="true" aria-labelledby="move-title" onClick={(e) => e.target === e.currentTarget && p.onClose()}>
      <div className="b-modal-box">
        <h2 id="move-title">Boş koltuğa al</h2>
        <p>
          <b>{p.row.customerName}</b> ({p.row.serviceName}, {p.row.durationMin} dk) {p.fromName} sırasında bekliyor. <b>{p.toStaff.name}</b> koltuğuna alınıp işlem hemen başlasın mı?
        </p>
        <p className="b-muted">Randevu {p.fromName} sırasından çıkar; o saat yeni müşteriye açılır.</p>
        {error && (
          <p className="b-error" role="alert">
            {error}
          </p>
        )}
        <div className="b-modal-actions">
          <button type="button" className="b-btn b-btn-secondary" onClick={p.onClose}>
            Vazgeç
          </button>
          <button type="button" className="b-btn b-btn-start" disabled={busy} onClick={() => void go()}>
            {busy ? '…' : 'Koltuğa al ve başlat'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ───────────────────────── koltuk ekle ─────────────────────────

export function AddChairDialog(p: { token: string; onClose: () => void; onDone: (text: string) => void; onUnpaired: () => void }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLInputElement>(null);
  useEscape(p.onClose);
  useEffect(() => ref.current?.focus(), []);

  const save = async () => {
    if (busy) return;
    if (name.trim().length < 2) return setError('Koltuktaki çalışanın adını yaz.');
    setBusy(true);
    setError(null);
    try {
      const r = await addChair(p.token, name.trim());
      p.onDone(`Yeni koltuk eklendi · ${r.name}`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return p.onUnpaired();
      const b = e instanceof ApiError ? (e.body as { maxStaff?: number; plan?: string } | null) : null;
      setError(
        e instanceof ApiError && e.code === 'STAFF_LIMIT'
          ? `${b?.plan ?? 'Paket'} en çok ${b?.maxStaff ?? ''} koltuk içeriyor. Daha fazlası için paketi yükselt ya da panelden bir çalışanı pasife al.`
          : e instanceof ApiError && e.code === 'OWNER_REQUIRED'
            ? 'Koltuk eklemek için dükkân sahibinin girişi gerekir.'
            : errorText(e),
      );
      setBusy(false);
    }
  };

  return (
    <div className="b-modal" role="dialog" aria-modal="true" aria-labelledby="chair-title" onClick={(e) => e.target === e.currentTarget && p.onClose()}>
      <form
        className="b-modal-box"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="b-menu-head">
          <h2 id="chair-title">Koltuk ekle</h2>
          <button type="button" className="b-icon-btn" aria-label="Kapat" onClick={p.onClose}>
            ✕
          </button>
        </div>
        <label className="b-field">
          <span>Koltuktaki çalışanın adı</span>
          <input ref={ref} value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoComplete="off" placeholder="Örn. Yusuf" />
        </label>
        <p className="b-muted">Yeni koltuk bütün hizmetleri verir ve dükkân saatlerinde online randevu da alır. Hizmetlerini, saatlerini ve panel girişini panelden değiştirebilirsin.</p>
        {error && (
          <p className="b-error" role="alert">
            {error}
          </p>
        )}
        <div className="b-modal-actions">
          <button type="button" className="b-btn b-btn-secondary" onClick={p.onClose}>
            Vazgeç
          </button>
          <button type="submit" className="b-btn b-btn-start" disabled={busy}>
            {busy ? 'Ekleniyor…' : 'Koltuğu ekle'}
          </button>
        </div>
      </form>
    </div>
  );
}
