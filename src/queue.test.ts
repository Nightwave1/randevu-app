// Çalıştırma: node --test src/queue.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { TransitionError, actionsFor, buildBoard, canUndo, maskName, maskPhone, nextStatus } from './queue.ts';
import type { BoardAppointment, Status } from './queue.ts';

const MIN = 60_000;
const t = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return Date.UTC(2026, 11, 21, h - 3, m); // İstanbul saati
};
const appt = (id: string, staffId: string, status: Status, at: string, startedAt: string | null = null, durationMin = 30): BoardAppointment => ({
  id,
  staffId,
  status,
  startsAt: t(at),
  durationMin,
  startedAt: startedAt ? t(startedAt) : null,
});

test('geçerli geçişler', () => {
  assert.equal(nextStatus('BOOKED', 'CHECK_IN'), 'CHECKED_IN');
  assert.equal(nextStatus('CHECKED_IN', 'START'), 'IN_PROGRESS');
  assert.equal(nextStatus('BOOKED', 'START'), 'IN_PROGRESS'); // gelir gelmez koltuğa
  assert.equal(nextStatus('IN_PROGRESS', 'COMPLETE'), 'COMPLETED');
  assert.equal(nextStatus('CHECKED_IN', 'NO_SHOW'), 'NO_SHOW');
  assert.equal(nextStatus('BOOKED', 'CANCEL'), 'CANCELED');
});

test('geçersiz geçişler reddedilir', () => {
  assert.throws(() => nextStatus('BOOKED', 'COMPLETE'), TransitionError);
  assert.throws(() => nextStatus('IN_PROGRESS', 'NO_SHOW'), TransitionError);
  assert.throws(() => nextStatus('IN_PROGRESS', 'CHECK_IN'), TransitionError);
  for (const action of ['CHECK_IN', 'START', 'COMPLETE', 'NO_SHOW', 'CANCEL'] as const) {
    assert.throws(() => nextStatus('COMPLETED', action), TransitionError);
    assert.throws(() => nextStatus('CANCELED', action), TransitionError);
  }
});

test('her durumun butonları yalnızca geçerli geçişleri içerir', () => {
  assert.deepEqual(actionsFor('BOOKED'), { primary: 'CHECK_IN', secondary: ['START', 'NO_SHOW'] });
  assert.deepEqual(actionsFor('CHECKED_IN'), { primary: 'START', secondary: ['NO_SHOW'] });
  assert.deepEqual(actionsFor('IN_PROGRESS'), { primary: 'COMPLETE', secondary: [] });
  assert.deepEqual(actionsFor('COMPLETED'), { primary: null, secondary: [] });
  for (const s of ['BOOKED', 'CHECKED_IN', 'IN_PROGRESS'] as const) {
    const { primary, secondary } = actionsFor(s);
    for (const a of [primary!, ...secondary]) assert.doesNotThrow(() => nextStatus(s, a));
  }
});

test('geri al: 10 saniye penceresi, iptal geri alınmaz', () => {
  const now = t('10:00');
  const base = { status: 'COMPLETED' as Status, prevStatus: 'IN_PROGRESS' as Status };
  assert.equal(canUndo({ ...base, statusChangedAt: now - 9_000 }, now), true);
  assert.equal(canUndo({ ...base, statusChangedAt: now - 11_000 }, now), false);
  assert.equal(canUndo({ ...base, prevStatus: null, statusChangedAt: now }, now), false);
  assert.equal(canUndo({ status: 'CANCELED', prevStatus: 'BOOKED', statusChangedAt: now }, now), false);
});

test('ekran düzeni ve zincirleme gecikme', () => {
  const now = t('10:20');
  const board = buildBoard(
    [
      appt('a-in', 'mehmet', 'IN_PROGRESS', '10:00', '10:05'), // 10:35'te bitecek
      appt('a-1030', 'mehmet', 'BOOKED', '10:30'),
      appt('a-1100', 'mehmet', 'CHECKED_IN', '11:00'),
      appt('b-1045', 'emre', 'BOOKED', '10:45'),
      appt('a-0930', 'mehmet', 'COMPLETED', '09:30'),
      appt('a-0900', 'mehmet', 'NO_SHOW', '09:00'),
      appt('x', 'mehmet', 'CANCELED', '12:00'),
    ],
    now,
  );
  assert.deepEqual(board.inChair.map((a) => [a.id, a.estimatedEnd === t('10:35'), a.overrunMin]), [['a-in', true, 0]]);
  assert.deepEqual(
    board.queue.map((r) => [r.id, r.delayMin]),
    [
      ['a-1030', 5], // koltuk 10:35'te boşalır
      ['b-1045', 0], // Emre boşta
      ['a-1100', 5], // 10:35 + 30 dk = 11:05
    ],
  );
  assert.deepEqual(board.done.map((a) => a.id), ['a-0930', 'a-0900']);
});

test('süre aşımı: işlem uzarsa sıradakiler şimdiye göre kayar', () => {
  const now = t('10:40');
  const board = buildBoard([appt('in', 'mehmet', 'IN_PROGRESS', '10:00', '10:00'), appt('next', 'mehmet', 'CHECKED_IN', '10:30')], now);
  assert.equal(board.inChair[0].overrunMin, 10);
  assert.equal(board.queue[0].estimatedStart, now);
  assert.equal(board.queue[0].delayMin, 10);
});

test('salon ekranı için maskeleme', () => {
  assert.equal(maskName('Ahmet Yılmaz'), 'Ahmet Y.');
  assert.equal(maskName('Mehmet Ali İnce'), 'Mehmet İ.');
  assert.equal(maskName('Can'), 'Can');
  assert.equal(maskPhone('+905321234567'), '0532 *** ** 67');
});
