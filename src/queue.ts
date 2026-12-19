/**
 * Canlı sıra ekranı: saf mantık (durum geçişleri, butonlar, geri alma, ekran düzeni, tahmini saatler).
 * Veritabanı ve saat bağımlılığı yok; "şimdi" parametre olarak gelir.
 */

export type Status = 'BOOKED' | 'CHECKED_IN' | 'IN_PROGRESS' | 'COMPLETED' | 'NO_SHOW' | 'CANCELED';
export type Action = 'CHECK_IN' | 'START' | 'COMPLETE' | 'NO_SHOW' | 'CANCEL';

export const STATUS_LABEL: Record<Status, string> = {
  BOOKED: 'Bekleniyor',
  CHECKED_IN: 'Geldi / Bekliyor',
  IN_PROGRESS: 'İşlemde',
  COMPLETED: 'Tamamlandı',
  NO_SHOW: 'Gelmedi',
  CANCELED: 'İptal',
};

export const ACTION_LABEL: Record<Action, string> = {
  CHECK_IN: 'Geldi',
  START: 'İşleme Al',
  COMPLETE: 'Tamamla',
  NO_SHOW: 'Gelmedi',
  CANCEL: 'İptal Et',
};

const RULES: Record<Action, { from: readonly Status[]; to: Status }> = {
  CHECK_IN: { from: ['BOOKED'], to: 'CHECKED_IN' },
  START: { from: ['BOOKED', 'CHECKED_IN'], to: 'IN_PROGRESS' }, // gelir gelmez koltuğa oturabilir
  COMPLETE: { from: ['IN_PROGRESS'], to: 'COMPLETED' },
  NO_SHOW: { from: ['BOOKED', 'CHECKED_IN'], to: 'NO_SHOW' },
  CANCEL: { from: ['BOOKED', 'CHECKED_IN'], to: 'CANCELED' },
};

export class TransitionError extends Error {
  readonly from: Status;
  readonly action: Action;
  constructor(from: Status, action: Action) {
    super(`"${ACTION_LABEL[action]}", "${STATUS_LABEL[from]}" durumundaki randevuya uygulanamaz`);
    this.from = from;
    this.action = action;
  }
}

export function nextStatus(from: Status, action: Action): Status {
  const rule = RULES[action];
  if (!rule.from.includes(from)) throw new TransitionError(from, action);
  return rule.to;
}

/** Satırda gösterilecek butonlar: bir büyük birincil buton, yanında küçük ikincil butonlar. */
export function actionsFor(status: Status): { primary: Action | null; secondary: Action[] } {
  switch (status) {
    case 'BOOKED':
      return { primary: 'CHECK_IN', secondary: ['START', 'NO_SHOW'] };
    case 'CHECKED_IN':
      return { primary: 'START', secondary: ['NO_SHOW'] };
    case 'IN_PROGRESS':
      return { primary: 'COMPLETE', secondary: [] };
    default:
      return { primary: null, secondary: [] };
  }
}

export const UNDO_WINDOW_MS = 10_000;

/** "Geri Al": son geçiş 10 saniye içindeyse önceki duruma dönülür. İptal geri alınmaz (müşteriye bildirim gitmiş olabilir). */
export function canUndo(
  a: { status: Status; prevStatus: Status | null; statusChangedAt: number | null },
  now: number,
): boolean {
  if (a.prevStatus === null || a.statusChangedAt === null || a.status === 'CANCELED') return false;
  const age = now - a.statusChangedAt;
  return age >= 0 && age <= UNDO_WINDOW_MS;
}

// ───────────────────────── Ekran düzeni ve tahmini saatler ─────────────────────────

const MIN = 60_000;

export interface BoardAppointment {
  id: string;
  staffId: string;
  status: Status;
  startsAt: number; // planlanan başlangıç (epoch ms)
  durationMin: number;
  startedAt: number | null; // "İşleme Al" anı
}

export interface InChair extends BoardAppointment {
  estimatedEnd: number;
  overrunMin: number; // planlanan süreyi kaç dakika aştı
}

export interface QueueRow extends BoardAppointment {
  estimatedStart: number;
  delayMin: number; // tahmini − planlanan, dakika
}

export interface Board {
  inChair: InChair[]; // sol / üst: koltuktakiler (çalışan başına en fazla bir)
  queue: QueueRow[]; // sağ / alt: gelecek ve bekleyenler, randevu saatine göre kronolojik
  done: BoardAppointment[]; // tamamlanan ve gelmeyenler, en yenisi üstte
}

/**
 * Her çalışanın koltuğu ne zaman boşalacaksa sıradaki müşteri o zaman başlar; hiçbir müşteri
 * randevu saatinden önce başlatılmış sayılmaz. Gecikmeler zincirleme ilerler.
 */
export function buildBoard(items: BoardAppointment[], now: number): Board {
  const visible = items.filter((a) => a.status !== 'CANCELED');
  const freeAt = new Map<string, number>();

  const inChair: InChair[] = visible
    .filter((a) => a.status === 'IN_PROGRESS')
    .map((a) => {
      const plannedEnd = (a.startedAt ?? a.startsAt) + a.durationMin * MIN;
      const estimatedEnd = Math.max(now, plannedEnd);
      freeAt.set(a.staffId, estimatedEnd);
      return { ...a, estimatedEnd, overrunMin: Math.max(0, Math.round((now - plannedEnd) / MIN)) };
    });

  const waiting = visible
    .filter((a) => a.status === 'BOOKED' || a.status === 'CHECKED_IN')
    .sort((x, y) => x.startsAt - y.startsAt || x.staffId.localeCompare(y.staffId));

  const queue: QueueRow[] = waiting.map((a) => {
    const estimatedStart = Math.max(a.startsAt, freeAt.get(a.staffId) ?? now);
    freeAt.set(a.staffId, estimatedStart + a.durationMin * MIN);
    return { ...a, estimatedStart, delayMin: Math.round((estimatedStart - a.startsAt) / MIN) };
  });

  const done = visible
    .filter((a) => a.status === 'COMPLETED' || a.status === 'NO_SHOW')
    .sort((x, y) => y.startsAt - x.startsAt);

  return { inChair, queue, done };
}

/** Salona dönük ekran için maskeleme: "Ahmet Yılmaz" → "Ahmet Y.", "+905321234567" → "0532 *** ** 67" */
export function maskName(full: string): string {
  const parts = full.trim().split(/\s+/);
  if (parts.length < 2) return parts[0] ?? '';
  return `${parts[0]} ${parts.at(-1)!.charAt(0).toLocaleUpperCase('tr-TR')}.`;
}

export function maskPhone(e164: string): string {
  const d = e164.replace(/\D/g, '');
  const local = d.startsWith('90') ? `0${d.slice(2)}` : d;
  return local.length < 6 ? '***' : `${local.slice(0, 4)} *** ** ${local.slice(-2)}`;
}
