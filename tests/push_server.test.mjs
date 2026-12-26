import assert from 'node:assert/strict';
import { createPublicKey, verify, webcrypto } from 'node:crypto';
import test from 'node:test';

import { encrypt, messagesFor, onRequestGet, onRequestPost, readKey } from '../functions/push.js';

const curve = { name: 'ECDH', namedCurve: 'P-256' };
const site = 'https://moviematch.example';
const jwt = (uid) => `e30.${Buffer.from(JSON.stringify({ sub: uid })).toString('base64url')}.sig`;
const yes = (...keys) => Object.fromEntries(keys.map((key) => [key, 'right']));

const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
const jwk = await webcrypto.subtle.exportKey('jwk', pair.privateKey);
const env = { PUSH_KEY: `${jwk.x}.${jwk.y}.${jwk.d}` };

// The worked example in RFC 8291, section 5
const rfcDevice = {
  p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
};

const session = (overrides) => ({
  mode: 'couples',
  contentType: 'movies',
  picks: ['Heat', 'Mr. Bean'],
  users: { dan: { name: 'Daniel', role: 'host' }, kate: { name: 'Kate', role: 'member' } },
  ...overrides,
});
const device = (overrides) => ({ endpoint: 'https://web.push.apple.com/abc', ...rfcDevice, at: 1, ...overrides });

// Stands in for Firebase and the push services
async function post(t, body, { db = {}, uid = 'dan', headers, refuse } = {}) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    const { host, pathname } = new URL(url);
    calls.push({ url, host, pathname, options });
    if (!host.includes('firebaseio')) return new Response(null, { status: 201 });
    if (refuse) return Response.json({ error: 'Permission denied' }, { status: 401 });
    if (options.method === 'PUT') return Response.json(1);
    return Response.json(db[pathname.replace('.json', '')] ?? null);
  });
  const request = new Request(`${site}/push`, {
    method: 'POST',
    headers: headers ?? { authorization: `Bearer ${jwt(uid)}` },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const response = await onRequestPost({ request, env });
  const pushed = calls.filter(({ host }) => !host.includes('firebaseio'));
  return { status: response.status, body: await response.json(), calls, pushed };
}

test('encryption matches the published example', async () => {
  const point = Buffer.from('BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8', 'base64url');
  const publicPart = {
    kty: 'EC',
    crv: 'P-256',
    x: point.subarray(1, 33).toString('base64url'),
    y: point.subarray(33).toString('base64url'),
  };
  const d = 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw';
  const sender = {
    publicKey: await webcrypto.subtle.importKey('jwk', publicPart, curve, true, []),
    privateKey: await webcrypto.subtle.importKey('jwk', { ...publicPart, d }, curve, false, ['deriveBits']),
  };
  const salt = Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url');
  const sealed = await encrypt('When I grow up, I want to be a watermelon', rfcDevice, { salt, sender });
  assert.equal(
    Buffer.from(sealed).toString('base64url'),
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
  );
});

test('the public key is handed out, and never the private part', async () => {
  const { key } = await onRequestGet({ env }).json();
  assert.equal(Buffer.from(key, 'base64url').length, 65);
  assert.ok(!key.includes(jwk.d));
  assert.equal(onRequestGet({ env: {} }).status, 503);
  for (const bad of ['', 'x.y.d', `${env.PUSH_KEY}.extra`]) assert.equal(readKey(bad), null);
});

test('finishing tells the other person what is left, then how many matches there are', () => {
  const mine = session({ swipes: { dan: yes('Heat', 'Mr%2E Bean') } });
  assert.deepEqual(messagesFor('done', mine, 'dan').send, [
    ['kate', { title: 'Daniel is done', body: 'You have 2 left to swipe.' }],
  ]);
  const both = session({ swipes: { dan: yes('Heat', 'Mr%2E Bean'), kate: { Heat: 'left', 'Mr%2E Bean': 'right' } } });
  assert.deepEqual(messagesFor('done', both, 'kate').send, [['dan', { title: 'Kate is done', body: 'You have 1 match.' }]]);
  assert.equal(messagesFor('done', mine, 'kate'), null);
});

test('a group hears once, when the last person finishes', () => {
  const users = { ...session().users, eve: { name: 'Eve', role: 'member' } };
  const all = yes('Heat', 'Mr%2E Bean');
  const some = session({ mode: 'family', users, swipes: { dan: all, kate: all } });
  assert.equal(messagesFor('done', some, 'kate'), null);
  const { send } = messagesFor('done', { ...some, swipes: { ...some.swipes, eve: all } }, 'eve');
  assert.deepEqual(send.map(([uid]) => uid), ['dan', 'kate']);
  assert.deepEqual(send[0][1], { title: 'Everyone is done', body: 'You have 2 matches.' });
});

test('only the host announces a list, and only people outside the session are invited', () => {
  assert.equal(messagesFor('list', session({ contentType: 'tv' }), 'dan').send[0][1].body, '2 TV shows to swipe, whenever you have time.');
  assert.equal(messagesFor('list', session(), 'kate'), null);
  assert.equal(messagesFor('invite', session(), 'dan', 'eve').send[0][1].title, 'Daniel invited you');
  assert.equal(messagesFor('invite', session(), 'dan', 'kate'), null);
  assert.equal(messagesFor('invite', session(), 'stranger', 'eve'), null);
});

test('a pick for tonight is announced once a day, by the person who made it', () => {
  const picked = session({ tonight: { title: 'Heat', by: 'dan', at: Date.UTC(2026, 11, 25, 9) } });
  const { once, send } = messagesFor('tonight', picked, 'dan');
  assert.equal(once, 'tonight-2026-12-25');
  assert.deepEqual(send, [['kate', { title: 'Daniel picked something for tonight', body: 'Open MovieMatch to see what it is.' }]]);
  assert.equal(messagesFor('tonight', picked, 'kate'), null);
  assert.equal(messagesFor('tonight', session(), 'dan'), null);
});

test('a notification is signed for the push service and sent once', async (t) => {
  const db = { '/sessions/1234': session(), '/push/kate': { phone: device() } };
  const { body, pushed, calls } = await post(t, { event: 'list', code: '1234' }, { db });
  assert.deepEqual(body, { sent: 1 });
  const [, unsigned, signature, key] = pushed[0].options.headers.authorization.match(/^vapid t=(\S+)\.([\w-]+), k=([\w-]+)$/);
  assert.equal(key, (await onRequestGet({ env }).json()).key);
  const publicKey = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }, format: 'jwk' });
  const signed = { key: publicKey, dsaEncoding: 'ieee-p1363' };
  assert.ok(verify('sha256', Buffer.from(unsigned), signed, Buffer.from(signature, 'base64url')));
  const claims = JSON.parse(Buffer.from(unsigned.split('.')[1], 'base64url'));
  assert.equal(claims.aud, 'https://web.push.apple.com');
  assert.equal(claims.sub, site);
  assert.ok(claims.exp - Date.now() / 1000 < 24 * 60 * 60);
  assert.equal(calls.find(({ options }) => options.method === 'PUT').pathname, '/sessions/1234/notified/dan/list-2.json');

  t.mock.reset();
  db['/sessions/1234'].notified = { dan: { 'list-2': 1 } };
  const again = await post(t, { event: 'list', code: '1234' }, { db });
  assert.deepEqual([again.body.sent, again.pushed.length], [0, 0]);
});

test('someone who missed an invite can be invited again a minute later', async (t) => {
  const db = { '/sessions/1234': session({ users: { dan: { name: 'Daniel', role: 'host' } } }), '/push/kate': { phone: device() } };
  const invite = async (minutesAgo) => {
    t.mock.reset();
    db['/sessions/1234'].notified = { dan: { 'invite-kate': Date.now() - minutesAgo * 60_000 } };
    return (await post(t, { event: 'invite', code: '1234', to: 'kate' }, { db })).body;
  };
  assert.deepEqual(await invite(0.5), { sent: 0, told: true });
  assert.deepEqual(await invite(2), { sent: 1 });
});

test('it only ever contacts real push services', async (t) => {
  const bad = ['http://web.push.apple.com/a', 'https://push.apple.com.evil.example/a', 'https://evilpush.apple.com/a', 'https://169.254.169.254/', 'nonsense'];
  const devices = Object.fromEntries(bad.map((endpoint, i) => [i, device({ endpoint })]));
  const db = { '/sessions/1234': session(), '/push/kate': { ...devices, ok: device({ endpoint: 'https://fcm.googleapis.com/fcm/send/a' }) } };
  const { body, pushed } = await post(t, { event: 'list', code: '1234' }, { db });
  assert.equal(body.sent, 1);
  assert.deepEqual(pushed.map(({ host }) => host), ['fcm.googleapis.com']);
});

test('strangers and bad requests get nowhere', async (t) => {
  const db = { '/sessions/1234': session(), '/push/kate': { phone: device() } };
  const good = { event: 'list', code: '1234' };
  const status = async (...args) => {
    const { status: code, pushed } = await post(t, ...args);
    assert.equal(pushed.length, 0);
    t.mock.reset();
    return code;
  };
  assert.equal(await status(good, { db, headers: {} }), 401);
  assert.equal(await status(good, { db, refuse: true }), 403);
  assert.equal(await status(good, { db, uid: 'stranger' }), 200);
  assert.equal(await status({ event: 'list', code: '9999' }, { db }), 200);
  for (const body of ['', '{', 'null', { ...good, code: '1/../2' }, { ...good, event: 'hello' }, { event: 'invite', code: '1234', to: 'a/b' }]) {
    assert.equal(await status(body, { db }), 400);
  }
});
