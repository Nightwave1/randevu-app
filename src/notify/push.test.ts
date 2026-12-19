// Çalıştırma: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { PUSH_HOSTS, pushConfigFromEnv, shortAgent, subscriptionProblem } from './push.ts';

const keys = () => {
  const e = createECDH('prime256v1');
  e.generateKeys();
  return { p256dh: e.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') };
};

test('bildirim aboneliği: yalnızca tarayıcıların push sunucuları (https), geçerli anahtarlar', () => {
  const k = keys();
  for (const endpoint of [
    'https://fcm.googleapis.com/fcm/send/abc:APA91b',
    'https://updates.push.services.mozilla.com/wpush/v2/gAAAA',
    'https://web.push.apple.com/QGuQyavXutnMH',
    'https://wns2-par02p.notify.windows.com/w/?token=BQYAAA',
  ]) {
    assert.equal(subscriptionProblem({ endpoint, keys: k }), null, endpoint);
  }
  for (const endpoint of [
    'http://fcm.googleapis.com/fcm/send/x', // https değil
    'https://fcm.googleapis.com:8443/x', // başka kapı
    'https://evilfcm.googleapis.com.saldirgan.com/x',
    'https://notfcm.googleapis.co/x',
    'https://169.254.169.254/latest/meta-data',
    'http://127.0.0.1:3000/panel/settings',
    'https://user:pw@fcm.googleapis.com/x',
  ]) {
    assert.notEqual(subscriptionProblem({ endpoint, keys: k }), null, endpoint);
  }
  assert.equal(subscriptionProblem({ endpoint: 'bozuk adres', keys: k }), 'INVALID_SUBSCRIPTION');
  assert.equal(subscriptionProblem({ endpoint: 'http://127.0.0.1:4555/ok/1', keys: k }, ['127.0.0.1:4555']), null, 'testte ek sunucu');
  assert.equal(subscriptionProblem({ endpoint: 'http://127.0.0.1:4556/ok/1', keys: k }, ['127.0.0.1:4555']), 'PUSH_HOST_NOT_ALLOWED');
  const fcm = 'https://fcm.googleapis.com/fcm/send/x';
  assert.equal(subscriptionProblem({ endpoint: fcm, keys: { ...k, p256dh: Buffer.alloc(65, 1).toString('base64url') } }), 'INVALID_SUBSCRIPTION', 'sıkıştırılmamış nokta 0x04 ile başlar');
  assert.equal(subscriptionProblem({ endpoint: fcm, keys: { ...k, auth: randomBytes(12).toString('base64url') } }), 'INVALID_SUBSCRIPTION');
  assert.equal(subscriptionProblem({ endpoint: fcm, keys: { ...k, auth: 'ab+c/d==' } }), 'INVALID_SUBSCRIPTION', 'base64url olmalı');
  assert.ok(PUSH_HOSTS.length >= 4);
});

test('bildirim: tarayıcı kısa adı ve .env ayarı', () => {
  assert.equal(shortAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'), 'iPhone · Safari');
  assert.equal(shortAgent('Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0 Mobile Safari/537.36'), 'Android · Samsung Internet');
  assert.equal(shortAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0'), 'Windows · Edge');
  assert.equal(shortAgent(undefined), null);
  assert.equal(pushConfigFromEnv({}), null);
  assert.equal(pushConfigFromEnv({ VAPID_PUBLIC_KEY: 'x', VAPID_PRIVATE_KEY: '  ' }), null);
  const c = pushConfigFromEnv({ VAPID_PUBLIC_KEY: ' A ', VAPID_PRIVATE_KEY: 'B', PUSH_ALLOWED_HOSTS: '127.0.0.1:4555, Localhost:9 ' });
  assert.deepEqual(c, { publicKey: 'A', privateKey: 'B', subject: 'mailto:destek@ornek.com', extraHosts: ['127.0.0.1:4555', 'localhost:9'] });
});
