// Çalıştırma: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeShopPhone, normalizeTrMobile } from './phone.ts';
import { effectiveStatus } from './subscription.ts';
import { DUMMY_HASH, Tokens, bearer, hashPassword, verifyPassword } from './auth.ts';

test('telefon: farklı yazımlar aynı E.164 numaraya çevrilir', () => {
  for (const v of ['0532 123 45 67', '5321234567', '+90 (532) 123-45-67', '00905321234567', '905321234567']) {
    assert.equal(normalizeTrMobile(v), '+905321234567', v);
  }
  for (const v of ['0212 123 45 67', '532123456', '05321234567890', 'abc', '+1 555 123 4567']) {
    assert.equal(normalizeTrMobile(v), null, v);
  }
});

test('abonelik: deneme, aktif, ek süre ve pasif', () => {
  const now = new Date('2026-12-17T12:00:00Z');
  const later = new Date('2026-12-20T00:00:00Z');
  const earlier = new Date('2026-12-10T00:00:00Z');
  const base = { trialEndsAt: null, currentPeriodEnd: null, graceEndsAt: null };
  assert.equal(effectiveStatus(null, now), 'PASSIVE');
  assert.equal(effectiveStatus({ ...base, status: 'TRIAL', trialEndsAt: later }, now), 'TRIAL');
  assert.equal(effectiveStatus({ ...base, status: 'TRIAL', trialEndsAt: earlier }, now), 'PASSIVE');
  assert.equal(effectiveStatus({ ...base, status: 'ACTIVE', currentPeriodEnd: later }, now), 'ACTIVE');
  assert.equal(effectiveStatus({ ...base, status: 'ACTIVE', currentPeriodEnd: earlier, graceEndsAt: later }, now), 'PAST_DUE');
  assert.equal(effectiveStatus({ ...base, status: 'PAST_DUE', currentPeriodEnd: earlier, graceEndsAt: earlier }, now), 'PASSIVE');
  assert.equal(effectiveStatus({ ...base, status: 'PASSIVE', currentPeriodEnd: earlier }, now), 'PASSIVE');
});

test('şifre: özetlenir, doğrulanır, yanlış şifre ve sahte özet reddedilir', async () => {
  const h = await hashPassword('mehmet123');
  assert.match(h, /^scrypt\$16384\$8\$1\$/);
  assert.equal(await verifyPassword('mehmet123', h), true);
  assert.equal(await verifyPassword('mehmet124', h), false);
  assert.equal(await verifyPassword('mehmet123', DUMMY_HASH), false);
  assert.equal(await verifyPassword('x', 'bozuk'), false);
  await assert.rejects(hashPassword('kisa'), RangeError);
});

test('belirteç: imzalanır, doğrulanır; başka anahtar ve bozuk belirteç reddedilir', async () => {
  const t = new Tokens('a'.repeat(32));
  const token = await t.sign({ typ: 'staff', sub: 'u1', shopId: 's1', role: 'OWNER' }, '1h');
  assert.deepEqual(await t.verify(token), { typ: 'staff', sub: 'u1', shopId: 's1', role: 'OWNER' });
  assert.equal(await new Tokens('b'.repeat(32)).verify(token), null);
  assert.equal(await t.verify(token + 'x'), null);
  assert.throws(() => new Tokens('kisa'));
  assert.equal(bearer('Bearer abc'), 'abc');
  assert.equal(bearer('Basic abc'), null);
});

test('dükkân telefonu: cep, sabit hat, 444 ve yurt dışı', () => {
  const ok: [string, string][] = [
    ['0532 111 22 33', '+905321112233'],
    ['0212 555 66 77', '+902125556677'],
    ['(0216) 444-12-34', '+902164441234'],
    ['+90 312 555 66 77', '+903125556677'],
    ['444 1 234', '+904441234'],
    ['0850 222 33 44', '+908502223344'],
    ['+49 30 1234567', '+49301234567'],
  ];
  for (const [input, want] of ok) assert.equal(normalizeShopPhone(input), want, input);
  for (const bad of ['123', '0612 555 66 77', '05321112233x', '+90 532', '']) assert.equal(normalizeShopPhone(bad), null, bad);
});
