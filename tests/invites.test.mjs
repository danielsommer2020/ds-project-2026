import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import { loadApp } from './load_app.mjs';

const text = (app, id) => app.run(`document.getElementById('${id}').textContent`);
const users = { dan: { name: 'Daniel', role: 'host' } };
const session = { mode: 'couples', contentType: 'movies', maxMembers: 2, users, created: 1, open: 'couples' };

function openApp({ search = '', userAgent = '', database = { '/sessions/2275': session, '/sessions/2275/open': 'couples' } } = {}) {
  const app = loadApp({ database });
  app.run('(page) => { Object.assign(globalThis, page); }')({
    location: { href: `https://moviematch.example/${search}`, search, pathname: '/' },
    navigator: { userAgent },
    history: { state: null, pushState() {}, go() {}, replaceState: (_state, _title, url) => app.run('(url) => { address = url; }')(url) },
  });
  app.run(`
    var address = '', messages = [], writes = {};
    toast = (message) => messages.push(message);
    _fbDb.set = async (path, data) => { writes[path] = data; return true; };
    readInviteLink();
  `);
  return app;
}

test('the invite link opens the right session and names the host', () => {
  const app = openApp();
  app.run("S.code = '2275'; AUTH.displayName = 'Zoë Smith'");
  const link = app.run('inviteLink({ from: firstName(AUTH.displayName) })');
  assert.equal(new URL(link).origin, 'https://moviematch.example');
  const partner = openApp({ search: new URL(link).search });
  assert.equal(partner.run('S.inviteCode'), '2275');
  assert.equal(text(partner, 'invite-title'), 'Zoë wants to pick something to watch with you');
});

test('once signed in, the partner lands in the session and a reload does not join again', async () => {
  const app = openApp({ search: '?join=2275&from=Daniel' });
  app.run("S.screen = 's-invite'; startSync = () => {}");
  await app.run('openInviteLink()');
  assert.equal(app.run('S.code'), '2275');
  assert.equal(app.run('S.screen'), 's-filters');
  assert.equal(text(app, 'f-title'), 'Daniel is choosing the filters');
  assert.equal(app.run('address'), '/');
  assert.equal(app.run('S.inviteCode'), '');
});

test('a link cannot put its own message on the page', () => {
  const title = (search) => text(openApp({ search }), 'invite-title');
  for (const from of ['<img src=x>', 'call:0400', 'a.com', 'x'.repeat(21)]) {
    assert.equal(title(`?join=2275&from=${encodeURIComponent(from)}`), "You're invited to pick something to watch");
  }
  assert.equal(title('?join=22/75&from=Daniel'), '');
  assert.equal(title('?join=..'), '');
});

test('iPhone partners are pointed to their home screen app', () => {
  const app = openApp({ search: '?join=2275', userAgent: 'Mozilla/5.0 (iPhone) Safari' });
  assert.match(text(app, 'invite-note'), /home screen\? Open it there and enter code 2275/);
});

test('inside Instagram, where Google refuses to sign in, only email is offered', () => {
  const app = openApp({ search: '?join=2275', userAgent: 'Mozilla/5.0 (iPhone) Instagram 300' });
  assert.equal(app.run("document.getElementById('invite-google-btn').style.display"), 'none');
});

test('only people I have shared a session with can be invited in the app', async () => {
  const database = {
    '/pairings/me': { 1111: { code: '1111' }, 2222: { code: '2222' }, solo_1: { code: 'solo_1' } },
    '/sessions/1111/users': { me: { name: 'Me' }, kate: { name: 'Kate' } },
    '/sessions/2222/users': { eve: { name: 'Eve' }, leo: { name: 'Leo' } },
  };
  const app = openApp({ database });
  await app.run('loadInvitePeople()');
  assert.match(app.html(), /Invite Kate/);
  assert.doesNotMatch(app.html(), /Eve|Leo/);
});

test('an app invite reaches the partner, and joining clears it', async () => {
  const host = openApp();
  host.run("S.code = '2275'; S.myName = 'Daniel'; S.contentType = 'tv'");
  await host.run("inviteInApp({ dataset: { uid: 'kate', name: 'Kate' } })");
  const sent = host.run("writes['/invites/kate/2275']");
  assert.deepEqual([sent.by, sent.from, sent.contentType], ['me', 'Daniel', 'tv']);

  const partner = openApp();
  const day = 24 * 60 * 60 * 1000;
  partner.run('(invites) => { _fbDb.listen = (path, callback) => { callback(invites); return () => {}; }; }')({
    2275: { ...sent },
    1111: { ...sent, at: Date.now() - 2 * day },
  });
  partner.run("listenForInvites('me')");
  assert.equal(partner.run('S.invites.map((i) => i.code).join()'), '2275');
  await partner.run("joinSession('2275')");
  assert.equal(partner.run('S.code'), '2275');
  assert.equal(partner.run("writes['/invites/me/2275']"), null);
});

test('a refused invite says so instead of claiming it was sent', async () => {
  const app = openApp();
  app.run('_fbDb.set = async () => false');
  await app.run("inviteInApp({ dataset: { uid: 'kate', name: 'Kate' } })");
  assert.match(app.run('messages.at(-1)'), /Send the invite link instead/);
});

test('the QR code is unchanged from the one checked with a real decoder', () => {
  const grid = openApp().run("JSON.stringify(qrGrid('https://moviematch-e9f.pages.dev/?join=2275'))");
  const expected = '9caa89d4cbc95bb7cf1edea759c7f6109e0a5dcaba5b726c7f96b9ea37fa3900';
  assert.equal(createHash('sha256').update(grid).digest('hex'), expected);
});

test('a link too long for the QR code shows no code rather than a broken one', () => {
  assert.equal(openApp().run("qrSvg('x'.repeat(79))"), '');
});
