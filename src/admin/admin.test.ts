// Süper Admin'in saf fonksiyonları: doğrulama kodu, abonelik tarihleri, dükkân adresi, deneme sınırı.
import test from 'node:test';
import assert from 'node:assert/strict';
import { base32Decode, base32Encode, codeAt, generateSecret, otpauthUrl, verifyCode } from './totp.ts';
import { GRACE_DAYS, addMonths, applyPayment, canExtendTrial, coverageStart, endOf, resumeStatus } from './billing.ts';
import { randomShortCode, slugProblem, slugify, temporaryPassword } from './slug.ts';
import { Limiter } from '../api/ratelimit.ts';
import { effectiveStatus } from '../api/subscription.ts';

test('TOTP: RFC 6238 test vektörleri ve doğrulama penceresi', () => {
  const key = Buffer.from('12345678901234567890');
  // RFC 6238 Ek B (SHA1, 8 hane): T=59 → 94287082, T=1111111109 → 07081804, T=2000000000 → 69279037
  assert.equal(codeAt(key, Math.floor(59 / 30), 8), '94287082');
  assert.equal(codeAt(key, Math.floor(1111111109 / 30), 8), '07081804');
  assert.equal(codeAt(key, Math.floor(2000000000 / 30), 8), '69279037');
  assert.equal(base32Encode(key), 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.deepEqual(base32Decode('gezd gnbv-gy3tqojqgezdgnbvgy3tqojq'), key);

  const secret = generateSecret();
  assert.match(secret, /^[A-Z2-7]{32}$/);
  const now = 1_800_000_000_000;
  const step = Math.floor(now / 30_000);
  assert.equal(verifyCode(secret, codeAt(secret, step), now), step);
  assert.equal(verifyCode(secret, codeAt(secret, step - 1), now), step - 1, 'telefon 30 sn geride');
  assert.equal(verifyCode(secret, codeAt(secret, step + 1), now), step + 1, 'telefon 30 sn ileride');
  assert.equal(verifyCode(secret, codeAt(secret, step - 2), now), null, '1 dakikadan eski kod');
  assert.equal(verifyCode(secret, '12345', now), null);
  assert.equal(verifyCode(secret, 'abcdef', now), null);
  const u = new URL(otpauthUrl(secret, 'yonetici@ornek.test'));
  assert.equal(u.protocol, 'otpauth:');
  assert.equal(u.searchParams.get('secret'), secret);
  assert.equal(u.searchParams.get('issuer'), 'oleumsrandevu');
});

test('Abonelik: ay ekleme, ödemenin başladığı an, askı ve deneme kuralları', () => {
  const d = (s: string) => new Date(s);
  assert.equal(addMonths(d('2027-01-31T09:00:00Z'), 1).toISOString(), '2027-02-28T09:00:00.000Z');
  assert.equal(addMonths(d('2028-01-31T09:00:00Z'), 1).toISOString(), '2028-02-29T09:00:00.000Z');
  assert.equal(addMonths(d('2026-12-15T21:00:00Z'), 12).toISOString(), '2027-12-15T21:00:00.000Z');

  const now = d('2026-12-17T10:00:00Z');
  const base = { status: 'TRIAL' as const, trialEndsAt: null, currentPeriodStart: null, currentPeriodEnd: null, graceEndsAt: null };
  // Deneme sürerken ödeyen deneme günlerini kaybetmez
  const trial = { ...base, trialEndsAt: d('2026-12-24T10:00:00Z') };
  assert.equal(coverageStart(trial, now).toISOString(), '2026-12-24T10:00:00.000Z');
  // Deneme bitmişse şimdiden
  assert.equal(coverageStart({ ...base, trialEndsAt: d('2026-12-01T00:00:00Z') }, now), now);
  // Aktif dönem sürüyorsa dönem sonundan
  const active = { ...base, status: 'ACTIVE' as const, currentPeriodStart: d('2026-11-20T00:00:00Z'), currentPeriodEnd: d('2026-12-20T00:00:00Z'), graceEndsAt: d('2026-12-27T00:00:00Z') };
  const p = applyPayment(active, now, 1);
  assert.equal(p.periodStart.toISOString(), '2026-12-20T00:00:00.000Z');
  assert.equal(p.periodEnd.toISOString(), '2027-01-20T00:00:00.000Z');
  assert.equal(p.subscription.currentPeriodStart.toISOString(), '2026-11-20T00:00:00.000Z', 'kesintisiz dönem başlangıcı korunur');
  assert.equal(p.subscription.graceEndsAt.getTime() - p.periodEnd.getTime(), GRACE_DAYS * 86_400_000);
  // Ödeme gecikmiş ama ek süre bitmemişse yine dönem sonundan (arada kullanılan günler bedava olmaz)
  const pastDue = { ...active, currentPeriodEnd: d('2026-12-14T00:00:00Z'), graceEndsAt: d('2026-12-21T00:00:00Z') };
  assert.equal(effectiveStatus(pastDue, now), 'PAST_DUE');
  assert.equal(applyPayment(pastDue, now, 1).periodStart.toISOString(), '2026-12-14T00:00:00.000Z');
  // Ek süre de bittiyse şimdiden
  const lapsed = { ...active, currentPeriodEnd: d('2026-11-01T00:00:00Z'), graceEndsAt: d('2026-11-08T00:00:00Z') };
  assert.equal(effectiveStatus(lapsed, now), 'PASSIVE');
  assert.equal(applyPayment(lapsed, now, 3).periodStart, now);
  assert.throws(() => applyPayment(active, now, 0), RangeError);

  // Askıya alınan dükkân, dönemi sürse de pasiftir
  const suspended = { ...active, status: 'PASSIVE' as const };
  assert.equal(effectiveStatus(suspended, now), 'PASSIVE');
  assert.equal(resumeStatus(suspended, now), 'ACTIVE');
  assert.equal(resumeStatus({ ...trial, status: 'PASSIVE' }, now), 'TRIAL');
  assert.equal(resumeStatus({ ...lapsed, status: 'PASSIVE' }, now), null);
  assert.equal(canExtendTrial(active, now), false);
  assert.equal(canExtendTrial(lapsed, now), true);
  assert.equal(canExtendTrial(pastDue, now), false, 'ödeme gecikmişse deneme değil ek süre verilir');

  assert.deepEqual(endOf(trial, 'TRIAL'), { kind: 'TRIAL_END', at: trial.trialEndsAt });
  assert.deepEqual(endOf(active, 'ACTIVE'), { kind: 'PERIOD_END', at: active.currentPeriodEnd });
  assert.deepEqual(endOf(pastDue, 'PAST_DUE'), { kind: 'GRACE_END', at: pastDue.graceEndsAt });
  assert.deepEqual(endOf(lapsed, 'PASSIVE'), { kind: 'ENDED', at: lapsed.currentPeriodEnd });
  assert.equal(endOf(suspended, 'PASSIVE').kind, 'SUSPENDED');
});

test('Dükkân adresi, QR kodu ve geçici şifre', () => {
  assert.equal(slugify('Berber Mehmet Çağlar'), 'berber-mehmet-caglar');
  assert.equal(slugify('  IŞIK Kuaför & Güzellik!! '), 'isik-kuafor-guzellik');
  assert.equal(slugify('İstanbul Şube 2'), 'istanbul-sube-2');
  assert.equal(slugProblem('berber-mehmet'), null);
  assert.ok(slugProblem('ab'));
  assert.ok(slugProblem('panel'));
  assert.ok(slugProblem('admin'));
  assert.ok(slugProblem('-berber'));
  assert.ok(slugProblem('Berber'));
  assert.match(randomShortCode(), /^[A-HJ-NP-Z2-9]{6}$/);
  assert.match(temporaryPassword(), /^[a-z]{4}-\d{4}-[a-z]{2}\d{2}$/);
});

test('Deneme sınırı: pencere içinde sayar, süre dolunca açılır', () => {
  let t = 0;
  const l = new Limiter(3, 60_000, () => t);
  for (let i = 0; i < 3; i++) {
    assert.equal(l.check('a'), 0);
    l.hit('a');
  }
  assert.equal(l.check('a'), 60);
  assert.equal(l.check('b'), 0);
  t = 30_000;
  assert.equal(l.check('a'), 30);
  t = 60_001;
  assert.equal(l.check('a'), 0);
  l.hit('a');
  l.reset('a');
  assert.equal(l.check('a'), 0);
});
