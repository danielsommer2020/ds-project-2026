import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { loadApp } from './load_app.mjs';

const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
const day = 24 * 60 * 60 * 1000;
const host = { dan: { name: 'Dan', role: 'host' } };
const plain = (value) => JSON.parse(JSON.stringify(value));

function openApp(database = {}) {
  const app = loadApp({ database });
  app.run(`
    var stored = {}, writes = [], updates = [], reloads = 0, unsubscribed = 0, closed = 0;
    localStorage = {
      getItem: (key) => stored[key] ?? null,
      setItem: (key, value) => { stored[key] = value; },
      clear: () => { stored = {}; },
    };
    location.reload = () => { reloads++; };
    toast = () => {}; startSync = () => {};
    _fbDb.set = async (path, data) => { writes.push([path, data]); return true; };
    var update = _fbDb.update;
    _fbDb.update = async (path, data) => { updates.push([path, data]); return update(path, data); };
    navigator.serviceWorker = { getRegistration: async () => ({
      pushManager: { getSubscription: async () => ({ unsubscribe: async () => { unsubscribed++; } }) },
      getNotifications: async () => [{ close: () => { closed++; } }],
    }) };
  `);
  return app;
}
const session = (fields) => ({ mode: 'couples', contentType: 'movies', maxMembers: 2, created: Date.now(), users: host, ...fields });
const open = (value, fields) => ({ '/sessions/1234': session({ open: value, ...fields }), '/sessions/1234/open': value });

test('joining a couple closes it for everyone else in the same step', async () => {
  const app = openApp(open('couples'));
  await app.run("joinSession('1234')");
  assert.deepEqual(plain(app.run('updates[0]')), ['/sessions/1234', { 'users/me': { name: 'me', role: 'member' }, open: false }]);
  assert.equal(app.run('S.role'), 'member');
});

test('a family stays open until the sixth person is in', async () => {
  const users = Object.fromEntries(['a', 'b', 'c', 'd'].map((uid) => [uid, { name: uid, role: 'member' }]));
  for (const [people, closes] of [[users, false], [{ ...users, ...host }, true]]) {
    const app = openApp(open('family', { mode: 'family', maxMembers: 6, users: people }));
    await app.run("joinSession('1234')");
    assert.equal(app.run('updates.some(([, data]) => data.open === false)'), closes);
  }
});

test('a refused join leaves me outside', async () => {
  const app = openApp(open('couples'));
  app.run('_fbDb.update = async () => false');
  await app.run("joinSession('1234')");
  assert.equal(app.run('S.code'), '');
});

// Runs the app's sign-in listener and returns what Firebase would call
function listener(app) {
  app.run('var signedIn; _fbAuth = { onAuthStateChanged: (callback) => { signedIn = callback; } }; loadPush = () => {}; initAuth()');
  return (uid) => app.run(`signedIn(${uid ? `{ uid: '${uid}', email: '${uid}@example.com' }` : 'null'})`);
}
const settled = () => new Promise(setImmediate);

test('nothing of one person stays on the phone for the next', async () => {
  for (const next of [null, 'eve']) {
    const app = openApp();
    app.run("storeSet('home_people', { uid: 'me', people: [{ name: 'Kate' }] })");
    listener(app)(next);
    await settled();
    assert.deepEqual(plain(app.run('[stored, reloads, unsubscribed, closed, AUTH]')), [{}, 1, 1, 1, null]);
  }
});

test('someone who signed out while the app was closed is forgotten too, and nobody else is', async () => {
  const app = openApp();
  app.run("AUTH = null; storeSet('owner', 'dan'); storeSet('solo_list', {})");
  listener(app)(null);
  await settled();
  assert.deepEqual(plain(app.run('[stored, reloads]')), [{}, 1]);

  const same = openApp();
  same.run("AUTH = null; storeSet('owner', 'me'); storeSet('solo_list', { uid: 'me' })");
  listener(same)('me');
  await settled();
  assert.deepEqual(plain(same.run("[reloads, storeGet('solo_list')]")), [0, { uid: 'me' }]);
});

test('phones I stopped using are taken off my list', async () => {
  const phone = (endpoint, age) => ({ endpoint, p256dh: 'p', auth: 'a', at: Date.now() - age * day });
  const mine = { old: phone('https://x/1', 90), copy: phone('https://x/now', 1), tablet: phone('https://x/2', 3) };
  const app = openApp({ '/push/me': mine });
  app.run(`
    crypto = { randomUUID: () => 'new' };
    const subscription = { toJSON: () => ({ endpoint: 'https://x/now', keys: { p256dh: 'p', auth: 'a' } }) };
    navigator.serviceWorker = { register: async () => {}, ready: Promise.resolve({ pushManager: { subscribe: async () => subscription } }) };
  `);
  assert.equal(await app.run('savePushDevice()'), true);
  const removed = plain(app.run('writes.filter(([, data]) => data === null).map(([path]) => path)'));
  assert.deepEqual(removed.toSorted(), ['/push/me/copy', '/push/me/old']);
});

test('the people I had a session with are the ones who may invite me', () => {
  const app = openApp();
  app.run("addMates('1234', { me: {}, kate: {} }); addMates('5678', { me: {}, kate: {}, tom: {} })");
  assert.deepEqual(plain(app.run('writes')), [['/mates/me/kate', '1234'], ['/mates/me/tom', '5678']]);
});

test('every database rule asks for a signed-in person, and unknown places are closed', () => {
  const { rules } = JSON.parse(read('firebase-rules.json'));
  let checked = 0;
  (function walk(node) {
    for (const [key, value] of Object.entries(node)) {
      if (key === '.read' || key === '.write') {
        assert.match(value, /^auth != null( && |$)/);
        checked++;
      } else if (key !== '.validate') walk(value);
    }
  })(rules);
  assert.ok(checked > 20);
  assert.deepEqual(Object.keys(rules).toSorted(), ['admins', 'feedback', 'invites', 'mates', 'pairings', 'push', 'ratings', 'sessions', 'users']);
});

test('the security headers allow every place the app uses', () => {
  const policy = read('_headers').match(/Content-Security-Policy: (.*)/)[1];
  const page = read('index.html').replace(/href="https:[^"]*"/g, '');
  const hosts = new Set([...page.matchAll(/https:\/\/([\w.-]+)/g)].map(([, name]) => name));
  const links = new Set(['www.themoviedb.org', 'www.youtube.com']); // only ever opened as links
  for (const name of hosts) {
    if (links.has(name)) continue;
    assert.ok(policy.includes(`https://${name}`) || policy.includes(`https://*.${name.split('.').slice(-2).join('.')}`), name);
  }
  assert.match(policy, /default-src 'none'.*frame-ancestors 'none'/);
});

test('new codes have 6 digits, and older 4-digit sessions still open', async () => {
  const app = openApp(open('couples'));
  app.run('var said = []; toast = (message) => said.push(message); crypto = { getRandomValues: (list) => list.fill(4294967295) }');
  assert.match(app.run('genCode()'), /^[1-9]\d{5}$/);
  for (const code of ['12345', '1234567', 'abcdef', '']) await app.run(`joinSession('${code}')`);
  assert.deepEqual(plain(app.run('said')), Array(4).fill('Enter the 6-digit code'));
  await app.run("joinSession('1234')");
  assert.equal(app.run('S.code'), '1234');
});

function openAccount({ google = false } = {}) {
  const shared = session({ users: { me: { name: 'Me', role: 'member' }, ...host }, tonight: { title: 'Heat', by: 'me', at: 1 } });
  const app = openApp({
    '/pairings/me': { 1234: {}, solo_1: {} },
    '/users/me': { name: 'Me', sessions: { 567890: true } },
    '/mates/me': { dan: '1234' },
    '/push/me': { phone: {} },
    '/invites/me': { 222222: {} },
    '/sessions/1234': shared,
    '/sessions/567890': session({ users: { me: { name: 'Me', role: 'host' } } }),
  });
  app.run(`
    var said = [], steps = [];
    toast = (message) => said.push(message);
    clearTimeout = () => {};
    AUTH.providerData = [{ providerId: '${google ? 'google.com' : 'password'}' }];
    _fbAuth = {
      reauth: async (email, password) => { if (password !== 'right') throw Object.assign(new Error(), { code: 'auth/wrong-password' }); },
      reauthGoogle: async () => { steps.push('google'); },
      deleteUser: async () => { steps.push('deleted'); },
    };
  `);
  return app;
}

test('deleting my account removes everything about me and leaves the others their part', async () => {
  const app = openAccount();
  await app.run("deleteAccount('right')");
  assert.deepEqual(plain(app.run('steps')), ['deleted']);
  assert.deepEqual(plain(app.run("updates.find(([path]) => path === '/sessions/1234')[1]")), {
    'users/me': null, 'swipes/me': null, 'stars/me': null, 'notified/me': null, tonight: null, open: false,
  }); // fmt: skip
  const erased = plain(app.run('writes.filter(([, data]) => data === null).map(([path]) => path)'));
  assert.deepEqual(erased.slice(-4), ['/feedback/me', '/ratings/me', '/pairings/me', '/users/me']);
  for (const path of ['/mates/me/dan', '/mates/dan/me', '/push/me/phone', '/invites/me/222222', '/invites/dan/567890']) assert.ok(erased.includes(path), path);
  assert.ok(app.run("updates.some(([path]) => path === '/sessions/567890')"));
});

test('a wrong password deletes nothing, and Google accounts confirm with Google', async () => {
  const app = openAccount();
  await app.run("deleteAccount('wrong')");
  assert.deepEqual(plain(app.run('[steps, writes, updates, said]')), [[], [], [], ['That password is not right. Nothing was deleted.']]);
  const google = openAccount({ google: true });
  await google.run("deleteAccount('')");
  assert.deepEqual(plain(google.run('steps')), ['google', 'deleted']);
});

test('the account stays when some data could not be removed, so it can be tried again', async () => {
  const app = openAccount();
  app.run("_fbDb.set = async (path) => path !== '/push/me/phone'");
  await app.run("deleteAccount('right')");
  assert.deepEqual(plain(app.run('steps')), []);
  assert.match(app.run('said.at(-1)'), /try again/);
});

test('my matches with someone who deleted their account stay, under their name', async () => {
  const alone = session({ users: { me: { name: 'Me', role: 'host' } }, open: false, filtersLocked: true, picks: ['Heat'] });
  const movies = [['Heat', 1995, 'Drama', 8, '', '', '', '', 100, '', {}, {}]];
  const database = { '/pairings/me': { 1234: { partnerName: 'Dan Smith', matches: ['Heat'], lastPlayed: 1 } }, '/sessions/1234': alone };
  const app = loadApp({ movies, database });
  app.run("var stored = { open_sessions: JSON.stringify([{ uid: 'me', code: '1234' }]) }; localStorage = { getItem: (key) => stored[key] ?? null, setItem() {} }");
  await app.run('loadTogether()');
  assert.deepEqual(plain(app.run('matchGroups().map((g) => [namesOf(g.people), g.movies.length])')), [['Dan', 1]]);
  assert.equal(app.run("openList('new')"), undefined);
});
