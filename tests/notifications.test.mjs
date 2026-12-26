import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

import { loadApp } from './load_app.mjs';

const movies = ['Heat', 'Alien'].map((title) => [title, 1995, 'Drama', 8, '', '', '', '', 100, '', {}, {}, 5000]);

// A signed-in phone. permission: what it has already answered. answer: what it says when asked.
async function openPhone({ key = 'public', permission = 'default', answer = 'granted', device = null, api = true, agent = '' } = {}) {
  const app = loadApp({ movies });
  app.run(`
    var stored = { push_device: JSON.stringify(${JSON.stringify(device)}) }, written = [], posts = [], unsubscribed = 0;
    localStorage = { getItem: (key) => stored[key] ?? null, setItem: (key, value) => { stored[key] = value; } };
    crypto = { randomUUID: () => 'phone-1' };
    _fbDb.set = async (path, data) => { written.push([path, data]); return true; };
    _fbAuth = { token: async () => 'a.b.c' };
    navigator.userAgent = '${agent}';
    fetch = async (url, options) => { if (options) posts.push({ url, ...options }); return { json: async () => ({ key: '${key}' }) }; };
    if (${api}) {
      const subscription = {
        toJSON: () => ({ endpoint: 'https://web.push.apple.com/a', keys: { p256dh: 'p', auth: 'a' } }),
        unsubscribe: async () => { unsubscribed++; },
      };
      const pushManager = { subscribe: async () => subscription, getSubscription: async () => subscription };
      navigator.serviceWorker = { register: async () => {}, ready: Promise.resolve({ pushManager }), getRegistration: async () => ({ pushManager }) };
      var PushManager = {};
      var Notification = { permission: '${permission}', requestPermission: async () => '${answer}' };
    }
  `);
  await app.run('loadPush()');
  const profile = () => app.run("document.getElementById('profile-push').innerHTML");
  return { ...app, profile };
}
const json = (app, code) => JSON.parse(app.run(`JSON.stringify(${code})`));

test('Profile offers notifications, turns them on for this phone, and off again', async () => {
  const app = await openPhone();
  assert.match(app.profile(), /Turn on notifications/);
  await app.run('startPush({})');
  assert.match(app.profile(), /On for this phone.*Turn off/s);
  const [[path, saved]] = json(app, 'written');
  assert.equal(path, '/push/me/phone-1');
  assert.deepEqual(Object.keys(saved), ['endpoint', 'p256dh', 'auth', 'at']);
  await app.run('stopPush()');
  assert.deepEqual(json(app, 'written.at(-1)'), ['/push/me/phone-1', null]);
  assert.equal(app.run('unsubscribed'), 1);
  assert.match(app.profile(), /Turn on notifications/);
});

test('Profile explains what to do when notifications cannot be turned on yet', async () => {
  assert.match((await openPhone({ api: false, agent: 'iPhone' })).profile(), /Add to Home Screen/);
  assert.match((await openPhone({ permission: 'denied' })).profile(), /blocked/);
  assert.equal((await openPhone({ api: false })).profile(), '');
  assert.equal((await openPhone({ key: '' })).profile(), '');
  const refused = await openPhone({ answer: 'denied' });
  await refused.run('startPush({})');
  assert.match(refused.profile(), /blocked/);
  assert.equal(refused.run('written.length'), 0);
});

test('a phone that had them on keeps them, unless someone else has signed in', async () => {
  const mine = await openPhone({ permission: 'granted', device: { uid: 'me', id: 'old' } });
  assert.equal(mine.run('S.push'), 'on');
  assert.equal(json(mine, 'written')[0][0], '/push/me/old');
  const theirs = await openPhone({ permission: 'granted', device: { uid: 'kate', id: 'old' } });
  assert.equal(theirs.run('S.push'), 'off');
  assert.equal(theirs.run('written.length'), 0);
});

test('Home offers notifications until they are on or the card is closed', async () => {
  const card = (app) => app.run("document.getElementById('home-push').innerHTML");
  const app = await openPhone();
  assert.match(card(app), /Notifications are off.*Turn on/s);
  await app.run('startPush({})');
  assert.equal(card(app), '');
  await app.run('stopPush()');
  assert.match(card(app), /Turn on/);
  app.run('hidePushCard()');
  assert.equal(card(app), '');
  assert.equal(card(await openPhone({ permission: 'denied' })), '');
});

test('an invite says whether it reached the other phone', async () => {
  const app = await openPhone();
  const said = async (answer, saved = true) => {
    app.run(`
      S.code = '123456'; S.myName = 'Daniel'; var toasts = [];
      toast = (text) => { toasts.push(text); };
      _fbDb.set = async () => ${saved};
      fetch = async () => ({ json: async () => (${JSON.stringify(answer)}) });
    `);
    await app.run("inviteInApp({ dataset: { uid: 'kate', name: 'Kate Doyle' } })");
    await new Promise((resolve) => setTimeout(resolve, 5));
    return app.run('toasts.join()');
  };
  assert.match(await said({ sent: 1 }), /^Kate got a notification$/);
  assert.match(await said({ sent: 0 }), /no notification reached their phone/);
  assert.match(await said({ sent: 0, told: true }), /will see it/);
  assert.match(await said({ error: 'Try again later' }), /will see it/);
  assert.match(await said({}, false), /needs to open MovieMatch once/);
});

test('only the last swipe of the list tells the others', async () => {
  const app = await openPhone();
  app.run("S.code = '1234'; S.members = { me: { name: 'Dan' }, kate: { name: 'Kate' } }; buildQueue(['Heat', 'Alien'])");
  app.run("doSwipe('left')");
  await new Promise(setImmediate);
  assert.equal(app.run('posts.length'), 0);
  app.run("doSwipe('right')");
  await new Promise(setImmediate);
  const [post] = json(app, 'posts');
  assert.deepEqual([post.url, post.headers.authorization, post.keepalive], ['push', 'Bearer a.b.c', true]);
  assert.deepEqual(JSON.parse(post.body), { event: 'done', code: '1234' });
});

test('the end of the list offers a notification while someone still has titles left', async () => {
  const app = await openPhone();
  app.run("S.code = '1234'; S.members = { me: { name: 'Dan' }, kate: { name: 'Kate' } }; buildQueue(['Heat', 'Alien'])");
  assert.match(app.run('endCard()'), /startPush\(this\)">Notify me when we're done/);
  app.run("S.push = 'on'");
  assert.match(app.run('endCard()'), /You'll get a notification/);
  assert.doesNotMatch(app.run('endCard()'), /startPush/);
  app.run("S.allSwipes = { kate: { Heat: 'left', Alien: 'left' } }; S.push = 'off'");
  assert.doesNotMatch(app.run('endCard()'), /startPush/);
});

test('the background script shows the message, and a tap opens the app', async () => {
  const listeners = {};
  const shown = [];
  let open = [];
  let opened = 0;
  let focused = 0;
  const self = {
    addEventListener: (name, listener) => { listeners[name] = listener; },
    registration: { showNotification: async (...args) => shown.push(args) },
    clients: { matchAll: async () => open, openWindow: async () => opened++ },
  };
  vm.runInNewContext(readFileSync(new URL('../sw.js', import.meta.url), 'utf8'), { self });
  const fire = async (name, event) => {
    let work;
    listeners[name]({ ...event, waitUntil: (promise) => { work = promise; } });
    await work;
  };
  await fire('push', { data: { json: () => ({ title: 'Kate is done', body: 'You have 3 matches.', tag: '1234' }) } });
  assert.equal(shown[0][0], 'Kate is done');
  assert.equal(shown[0][1].tag, '1234');
  await fire('notificationclick', { notification: { close() {} } });
  open = [{ focus: () => focused++ }];
  await fire('notificationclick', { notification: { close() {} } });
  assert.deepEqual([opened, focused], [1, 1]);
});
