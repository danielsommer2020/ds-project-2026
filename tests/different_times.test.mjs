import assert from 'node:assert/strict';
import test from 'node:test';

import { loadApp } from './load_app.mjs';

const titles = ['Heat', 'Alien', 'Up', 'Jaws'];
const movies = titles.map((title) => [title, 1995, 'Drama', 8, '', '', '', '', 100, '', {}, {}, 5000]);
const yes = (...keys) => Object.fromEntries(keys.map((key) => [key, 'right']));

const live = (overrides) => ({
  mode: 'couples',
  contentType: 'movies',
  maxMembers: 2,
  created: 1,
  filters: { minRating: 7, region: 'AU' },
  filtersLocked: true,
  picks: titles,
  users: { me: { name: 'Dan', role: 'host' }, kate: { name: 'Kate', role: 'member' } },
  ...overrides,
});

function openApp({ session, database = {} } = {}) {
  const app = loadApp({ movies, database: { ...database, ...(session && { '/sessions/1234': session }) } });
  app.run(`
    var stored = { active_session: JSON.stringify({ uid: 'me', code: '1234' }) };
    localStorage = { getItem: (key) => stored[key] ?? null, setItem: (key, value) => { stored[key] = value; } };
  `);
  const home = async () => {
    await app.run('loadTogether()');
    app.run('drawHome()');
    return app.run("document.getElementById('home-people').innerHTML");
  };
  return { ...app, home };
}

test('home says who still has to swipe and what has matched so far', async () => {
  const swipes = { me: yes(...titles), kate: { Heat: 'right', Alien: 'left' } };
  const html = await openApp({ session: live({ swipes }) }).home();
  assert.match(html, /who-row open" data-who="kate".*Kate<\/strong><small>You are done, 1 match\. Kate has 2 left\./s);
});

test('home offers a new list with the same person once everyone is done', async () => {
  const kate = { Heat: 'right', Alien: 'left', Up: 'left', Jaws: 'right' };
  const html = await openApp({ session: live({ swipes: { me: yes(...titles), kate } }) }).home();
  assert.match(html, /who-row" data-who="kate".*2 matches last time\. Start a new list/s);
});

test('home offers to carry on while I have titles left', async () => {
  const html = await openApp({ session: live({ swipes: { me: yes('Heat') } }) }).home();
  assert.match(html, /Carry on: 3 left\. Kate has 4 left\./);
});

test('home shows a session nobody else has joined, and one without a list yet', async () => {
  const users = { me: { name: 'Dan', role: 'host' } };
  assert.match(await openApp({ session: live({ users }) }).home(), /data-who="new".*Carry on: 4 left\. Nobody else has joined yet/s);
  const waiting = live({ picks: null, filtersLocked: false });
  assert.match(await openApp({ session: waiting }).home(), /data-who="kate".*Carry on: choose your filters/s);
});

test('an open movie list and an open TV list with the same person stay apart', async () => {
  const app = openApp({ session: live(), database: { '/sessions/5678': live({ contentType: 'tv', swipes: { me: yes('Heat') } }) } });
  app.run("stored.open_sessions = JSON.stringify([{ uid: 'me', code: '1234' }, { uid: 'me', code: '5678' }, { uid: 'eve', code: '9999' }])");
  assert.match(await app.home(), /Carry on: 4 left/);
  app.run("setType('tv')");
  assert.equal(app.run("openList('kate').code"), '5678');
  app.run("forgetSession('5678')");
  assert.equal(app.run("openList('kate')"), undefined);
});

test('home shows people with an open list and the last person, and nobody else', async () => {
  const everything = yes(...titles);
  const done = (uid, created) => live({
    created: Date.now() + created, users: { me: { name: 'Dan', role: 'host' }, [uid]: { name: uid, role: 'member' } }, swipes: { me: everything, [uid]: everything },
  }); // fmt: skip
  const open = { ...done('tom', 1), swipes: {} };
  const database = { '/sessions/1111': open, '/sessions/2222': done('ann', 2), '/sessions/3333': done('leo', 3), '/sessions/4444': done('kate', 4) };
  const app = openApp({ database });
  app.run("stored.open_sessions = JSON.stringify(['1111', '2222', '3333', '4444'].map((code) => ({ uid: 'me', code })))");
  const shown = (html) => [...html.matchAll(/data-who="(\w+)"/g)].map(([, who]) => who);
  assert.deepEqual(shown(await app.home()), ['tom', 'kate', 'me', 'family', 'new']);
  app.run("forgetSession('1111')");
  assert.deepEqual(shown(await app.home()), ['kate', 'me', 'family', 'new']);
});

test('a name on the home screen cannot inject HTML', async () => {
  const users = { me: { name: 'Dan', role: 'host' }, eve: { name: '<img/src=x/onerror=attack()>', role: 'member' } };
  const html = await openApp({ session: live({ users }) }).home();
  assert.match(html, /&lt;img/);
  assert.doesNotMatch(html, /<img/);
});

test('one tap on a person starts a session, invites them and opens Filters', async () => {
  const all = Object.fromEntries(titles.map((title) => [title, 'right']));
  const app = openApp({ session: live({ swipes: { me: all, kate: all } }) });
  app.run(`
    var claimed = 0, writes = {};
    _fbDb.set = async (path, data) => { if (path === '/sessions/7777') claimed++; writes[path] = data; return true; };
    genCode = () => '7777'; startSync = () => {};
  `);
  await app.home();
  await app.run("Promise.all([pickWith({ dataset: { who: 'kate', name: 'Kate' } }), pickWith({ dataset: { who: 'kate', name: 'Kate' } })])");
  assert.deepEqual([app.run('claimed'), app.run('S.screen'), app.run("writes['/invites/kate/7777'].by")], [1, 's-filters', 'me']);
  assert.equal(app.run('openSessions()[0].invited'), 'kate');
});

test('coming back finds the matches made while I was away', async () => {
  const swipes = { me: yes('Heat', 'Up'), kate: yes('Heat', 'Alien') };
  const app = openApp({ session: live({ swipes }) });
  await app.run("joinSession('1234')");
  app.run(`handleSync(${JSON.stringify(live({ swipes }))})`);
  assert.deepEqual([...app.run('S.matches')], ['Heat']);
  assert.equal(app.run('S.myIdx'), 2);
});

const past = (code, swipes, fields) => ({
  '/pairings/me': { [code]: { mode: 'couples', contentType: 'movies', lastPlayed: Date.now(), ...fields } },
  [`/sessions/${code}/swipes`]: swipes,
});
const historyOf = async (app, state) => {
  app.run(`S.code = '1234'; S.mode = 'couples'; S.members = { me: {} }; ${state}`);
  return JSON.parse(await app.run('loadHistory().then(JSON.stringify)'));
};

test('starting alone still uses the taste of the partner I last swiped with', async () => {
  const database = past('1111', { me: yes('Up'), kate: { Heat: 'left' } });
  assert.deepEqual((await historyOf(openApp({ database }), '')).kate, { Heat: 'left' });
});

test('starting alone uses the taste of the person I invited instead', async () => {
  const database = past('1111', { me: yes('Up'), kate: { Heat: 'left' }, leo: yes('Jaws') }, { mode: 'family' });
  const history = await historyOf(openApp({ database }), "S.invited = ['leo']");
  assert.deepEqual(Object.keys(history), ['me', 'leo']);
  assert.deepEqual(history.leo, { Jaws: 'right' });
});

test('the end screen tells the first to finish they can come back later', () => {
  const app = openApp();
  app.run(`
    S.code = '1234'; S.role = 'host'; S.mode = 'couples'; S.picks = MOVIES.map(titleKey); S.queue = [0, 1, 2, 3]; S.myIdx = 4;
    S.members = { me: {}, kate: { name: 'Kate' } }; S.allSwipes = { kate: { Heat: 'left' } };
  `);
  assert.match(app.run('endCard()'), /Kate has 3 to go.*You can close the app/s);
  app.run('S.members = { me: {} }');
  assert.match(app.run('endCard()'), /Nobody has joined yet.*Send invite link/s);
});
