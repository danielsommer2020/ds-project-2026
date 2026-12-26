// Sends MovieMatch's notifications. Cloudflare Pages serves this file at /push.
//   GET   the public key a phone needs before it can receive notifications
//   POST  {event, code, to}: tells the other people in a session what just happened
// Needs one secret, PUSH_KEY: an elliptic curve key written as "x.y.d".
// The words come from the session itself, never from the caller, so nobody can write their own message.

const DATABASE = 'https://moviematchds-default-rtdb.firebaseio.com';
const TIMEOUT_MS = 8000;
const MAX_DEVICES = 10; // per person
const MESSAGE_LIFE_S = 12 * 60 * 60;
const TOKEN_LIFE_S = 12 * 60 * 60;
const INVITE_AGAIN_MS = 60 * 1000; // someone who missed an invite can be invited again
// Apple, Chrome and Android, Firefox, Edge. Anything else is refused, so this cannot be aimed at other servers.
const PUSH_HOSTS = /^([\w-]+\.)*(push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/;
const KEY_PART = /^[\w-]{43}$/;

const bytes = (text) => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
const base64url = (data) =>
  btoa(String.fromCharCode(...new Uint8Array(data))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
const utf8 = (text) => new TextEncoder().encode(text);
const joined = (...parts) => new Uint8Array(parts.flatMap((part) => [...part]));
const reply = (status, body, headers = {}) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store', ...headers } });

// ── Web push: encryption (RFC 8291) and the sender's signature (RFC 8292) ──
export function readKey(secret) {
  const [x, y, d, ...rest] = (secret ?? '').trim().split('.');
  return [x, y, d].every((part) => KEY_PART.test(part)) && !rest.length ? { x, y, d } : null;
}
const publicKey = ({ x, y }) => base64url(joined([4], bytes(x), bytes(y)));

async function derive(secret, salt, info, length) {
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

export async function encrypt(message, device, { salt, sender } = {}) {
  const curve = { name: 'ECDH', namedCurve: 'P-256' };
  salt ??= crypto.getRandomValues(new Uint8Array(16));
  sender ??= await crypto.subtle.generateKey(curve, true, ['deriveBits']);
  const theirs = bytes(device.p256dh);
  const ours = new Uint8Array(await crypto.subtle.exportKey('raw', sender.publicKey));
  const receiver = await crypto.subtle.importKey('raw', theirs, curve, false, []);
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: receiver }, sender.privateKey, 256);

  const secret = await derive(shared, bytes(device.auth), joined(utf8('WebPush: info\0'), theirs, ours), 32);
  const contentKey = await derive(secret, salt, utf8('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await derive(secret, salt, utf8('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', contentKey, 'AES-GCM', false, ['encrypt']);
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, joined(utf8(message), [2]));
  return joined(salt, [0, 0, 16, 0, ours.length], ours, new Uint8Array(sealed));
}

// Apple asks senders to reuse a signature for at least an hour, so each one is kept for half its life
const signatures = new Map();
async function authorization(key, endpoint, site) {
  const audience = new URL(endpoint).origin;
  const now = Math.floor(Date.now() / 1000);
  const kept = signatures.get(audience);
  if (kept?.expires > now + TOKEN_LIFE_S / 2) return kept.header;
  const expires = now + TOKEN_LIFE_S;
  const part = (data) => base64url(utf8(JSON.stringify(data)));
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: audience, exp: expires, sub: site })}`;
  const algorithm = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
  const signer = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', ...key }, algorithm, false, ['sign']);
  const signature = base64url(await crypto.subtle.sign(algorithm, signer, utf8(unsigned)));
  const header = `vapid t=${unsigned}.${signature}, k=${publicKey(key)}`;
  signatures.set(audience, { header, expires });
  return header;
}

async function send(device, message, key, site) {
  const { protocol, host } = new URL(device.endpoint);
  if (protocol !== 'https:' || !PUSH_HOSTS.test(host)) throw new Error('Not a push service');
  const response = await fetch(device.endpoint, {
    method: 'POST',
    redirect: 'manual',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: {
      authorization: await authorization(key, device.endpoint, site),
      'content-encoding': 'aes128gcm',
      'content-type': 'application/octet-stream',
      ttl: String(MESSAGE_LIFE_S),
      urgency: 'high',
    },
    body: await encrypt(JSON.stringify(message), device),
  });
  if (!response.ok) throw new Error(`Push service answered ${response.status}`);
}

// ── The session, read and written as the person who called ─────────────────
// Firebase checks the sign-in and applies the app's own database rules to every one of these.
async function database(path, token, data) {
  const response = await fetch(`${DATABASE}${path}.json?auth=${encodeURIComponent(token)}`, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
    ...(data !== undefined && { method: 'PUT', body: JSON.stringify(data) }),
  });
  if (response.status === 401 || response.status === 403) throw new RangeError('Not allowed');
  if (!response.ok) throw new Error(`Firebase answered ${response.status}`);
  return response.json();
}

// Titles are stored the way encodeKeys() in index.html writes them
const titleKey = (title) => title.replace(/[.#$/[\]]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// Who hears about an event and in which words, or null when it has not really happened
export function messagesFor(event, session, me, to) {
  const { users = {}, picks = [], swipes = {} } = session;
  const others = Object.keys(users).filter((uid) => uid !== me);
  const name = String(users[me]?.name ?? '').slice(0, 30);
  if (!name) return null;
  const tv = session.contentType === 'tv';

  if (event === 'invite') {
    const body = `Open MovieMatch to pick a ${tv ? 'TV show' : 'movie'} together.`;
    return to && !users[to] ? { once: `invite-${to}`, send: [[to, { title: `${name} invited you`, body }]] } : null;
  }
  if (event === 'tonight') {
    // Once a day, however often the choice changes
    const message = { title: `${name} picked something for tonight`, body: 'Open MovieMatch to see what it is.' };
    const once = `tonight-${new Date(session.tonight?.at || 0).toISOString().slice(0, 10)}`;
    return session.tonight?.by === me && others.length ? { once, send: others.map((uid) => [uid, message]) } : null;
  }
  if (!picks.length || !others.length) return null;

  if (event === 'list') {
    const body = `${count(picks.length, tv ? 'TV show' : 'movie', tv ? 'TV shows' : 'movies')} to swipe, whenever you have time.`;
    const message = { title: `${name}'s list is ready`, body };
    return users[me].role === 'host' ? { once: `list-${picks.length}`, send: others.map((uid) => [uid, message]) } : null;
  }

  const left = (uid) => picks.filter((title) => !swipes[uid]?.[titleKey(title)]).length;
  if (event !== 'done' || left(me)) return null;
  const family = session.mode === 'family';
  const waiting = others.some(left);
  if (family && waiting) return null; // a group hears once, when the last person finishes
  const everyone = Object.keys(users);
  const likes = (title) => everyone.filter((uid) => swipes[uid]?.[titleKey(title)] === 'right').length;
  const matches = picks.filter((title) => likes(title) >= 2 && (!family || likes(title) > everyone.length / 2)).length;
  const result = matches ? `You have ${count(matches, 'match', 'matches')}.` : 'No matches this time.';
  const body = (uid) => (left(uid) ? `You have ${left(uid)} left to swipe.` : result);
  const title = family ? 'Everyone is done' : `${name} is done`;
  return { once: `done-${picks.length}`, send: others.map((uid) => [uid, { title, body: body(uid) }]) };
}

export function onRequestGet({ env }) {
  const key = readKey(env.PUSH_KEY);
  return key ? reply(200, { key: publicKey(key) }) : reply(503, { error: 'Notifications are not set up' });
}

export async function onRequestPost({ request, env }) {
  const key = readKey(env.PUSH_KEY);
  if (!key) return reply(503, { error: 'Notifications are not set up' });
  const token = request.headers.get('authorization')?.match(/^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/)?.[1];
  if (!token) return reply(401, { error: 'Sign in first' });
  const { event, code, to } = (await request.json().catch(() => null)) ?? {};
  if (!/^(\d{6}|\d{4})$/.test(code) || !['invite', 'list', 'done', 'tonight'].includes(event) || !/^[\w-]{0,128}$/.test(to ?? ''))
    return reply(400, { error: 'Bad request' });

  try {
    const session = await database(`/sessions/${code}`, token);
    // Firebase has just accepted this token, so the name inside it is genuine
    const me = JSON.parse(new TextDecoder().decode(bytes(token.split('.')[1]))).sub;
    const news = session && messagesFor(event, session, me, to);
    if (!news) return reply(200, { sent: 0 });
    const told = session.notified?.[me]?.[news.once];
    if (told && !(event === 'invite' && Date.now() - told > INVITE_AGAIN_MS)) return reply(200, { sent: 0, told: true });
    await database(`/sessions/${code}/notified/${me}/${news.once}`, token, Date.now());

    const results = await Promise.allSettled(news.send.map(async ([uid, message]) => {
      const devices = Object.values((await database(`/push/${encodeURIComponent(uid)}`, token)) ?? {})
        .sort((a, b) => b.at - a.at).slice(0, MAX_DEVICES);
      const { origin } = new URL(request.url);
      return Promise.allSettled(devices.map((device) => send(device, { ...message, tag: code }, key, origin)));
    }));
    const sent = results.flatMap((r) => r.value ?? []).filter((r) => r.status === 'fulfilled').length;
    return reply(200, { sent });
  } catch (error) {
    return error instanceof RangeError ? reply(403, { error: 'Not allowed' }) : reply(502, { error: 'Try again later' });
  }
}
