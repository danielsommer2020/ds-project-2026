import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { loadApp } from './load_app.mjs';

const DAY = 24 * 60 * 60 * 1000;
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

// A signed-in phone with a small database. accept: whether Firebase takes what is written
function openApp({ db = {}, accept = true } = {}) {
  const app = loadApp();
  app.run(`
    var db = ${JSON.stringify(db)}, stored = {}, written = [], toasts = [], heard;
    localStorage = { getItem: (key) => stored[key] ?? null, setItem: (key, value) => { stored[key] = value; } };
    fbGet = async (path) => db[path] ?? null;
    fbSet = async (path, data) => { written.push([path, data]); return true; };
    fbListen = (path, callback) => { heard = [path, callback]; return () => {}; };
    _fbDb.set = async (path, data) => { written.push([path, data]); return ${accept}; };
    toast = (text) => { toasts.push(text); };
    navigator.userAgent = 'iPhone';
    S.lastScreen = 'Filters';
  `);
  const json = (code) => JSON.parse(app.run(`JSON.stringify(${code})`));
  return { ...app, json, written: () => json('written') };
}
const type = (app, text) => app.run(`document.getElementById('fb-text').value = ${JSON.stringify(text)}; drawFeedback()`);
const list = (app) => app.run("document.getElementById('inbox-list').innerHTML");

test('feedback goes to the first free place, with what helps to find a problem', async () => {
  const app = openApp({ db: { '/feedback/me': { m0: {}, m2: {} } } });
  app.run("openFeedback(); setFeedbackKind('broken')");
  assert.equal(app.run("document.getElementById('fb-send-btn').disabled"), true);
  type(app, '  The poster stayed grey  ');
  assert.equal(app.run("document.getElementById('fb-send-btn').disabled"), false);
  await app.run('submitFeedback()');
  const [[path, { name, at, ...message }]] = app.written();
  assert.equal(path, '/feedback/me/m1');
  assert.deepEqual(message, { kind: 'broken', phone: 'iPhone', screen: 'Filters', text: 'The poster stayed grey' });
  assert.ok(name && at);
  assert.match(app.run('toasts.at(-1)'), /Thanks/);
  assert.equal(app.run("document.getElementById('fb-text').value"), '');
});

test('text is kept when it could not be sent', async () => {
  const app = openApp({ accept: false });
  app.run('openFeedback()');
  type(app, 'My idea');
  await app.run('submitFeedback()');
  assert.match(app.run('toasts.at(-1)'), /Could not send/);
  assert.equal(app.run("document.getElementById('fb-text').value"), 'My idea');
});

test('a full inbox takes nothing more from the same person', async () => {
  const app = openApp({ db: { '/feedback/me': Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`m${i}`, {}])) } });
  assert.equal(await app.run("sendFeedback('idea', 'One more')"), false);
  assert.deepEqual(app.written(), []);
});

test('a list asks how it was once in two weeks, and never again that evening once answered', () => {
  const app = openApp();
  const asks = () => app.run('rateNightHTML()') !== '';
  const last = (ago, done) => app.run(`storeSet('rate_night', { at: Date.now() - ${ago}, done: ${done} })`);
  assert.equal(asks(), true);
  assert.equal(asks(), true, 'still there when the card is drawn again');
  app.run("rateNight('good')");
  assert.equal(asks(), false);
  last(2 * 60 * 60 * 1000, false);
  assert.equal(asks(), false, 'ignored');
  last(13 * DAY, true);
  assert.equal(asks(), false);
  last(15 * DAY, true);
  assert.equal(asks(), true);
});

test('a good rating is one tap, a poor one asks why and counts without an answer', async () => {
  const good = openApp();
  good.run("rateNight('good')");
  await tick();
  assert.equal(good.written()[0][1].kind, 'good');

  const poor = openApp();
  poor.run("rateNight('bad')");
  type(poor, 'Too many old films');
  await poor.run('submitFeedback()');
  assert.deepEqual(poor.written().map(([, { kind, text }]) => [kind, text]), [['bad', 'Too many old films']]);

  const silent = openApp();
  silent.run("rateNight('ok'); sheetOpen = () => true; closeFeedback()");
  await tick();
  assert.deepEqual(silent.written().map(([, { kind, text }]) => [kind, text]), [['ok', undefined]]);
});

test('only the developer gets an inbox', async () => {
  const friend = openApp();
  await friend.run("loadInbox('me')");
  assert.equal(friend.run('!!heard || !!S.inbox'), false);
  assert.match(readFileSync(new URL('../index.html', import.meta.url), 'utf8'), /id="inbox-btn" style="display:none/);
  const developer = openApp({ db: { '/admins/me': true } });
  await developer.run("loadInbox('me')");
  assert.equal(developer.run('heard[0]'), '/feedback');
});

test('the inbox shows new messages first, marks them as read and shows text as text', async () => {
  const app = openApp({ db: { '/admins/me': true } });
  await app.run("loadInbox('me')");
  const at = Date.now();
  const messages = {
    mia: { m0: { kind: 'idea', name: 'Mia', at, text: '<img src=x onerror=alert(1)>', phone: 'Android', screen: 'Filters' } },
    sam: { m0: { kind: 'broken', name: 'Sam', at: at - DAY, text: 'Grey poster', seen: true } },
  };
  app.run(`heard[1](${JSON.stringify(messages)})`);
  assert.equal(app.run("document.getElementById('feedback-badge').textContent"), 1);
  app.run('openInbox()');
  assert.match(list(app), /Mia.*Idea.*&lt;img.*Filters, Android, today/s);
  assert.doesNotMatch(list(app), /<img|Sam/);
  assert.deepEqual(app.written(), [['/feedback/mia/m0/seen', true]]);
  app.run("setInboxTab('broken')");
  assert.match(list(app), /Sam.*Something broke.*Grey poster.*yesterday/s);
  app.run('openInbox()');
  assert.match(list(app), /Mia.*Sam/s, 'nothing new, so everything');
});
