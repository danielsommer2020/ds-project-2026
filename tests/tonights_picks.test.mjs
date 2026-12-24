import assert from 'node:assert/strict';
import test from 'node:test';

import { loadApp } from './load_app.mjs';

const GENRES = ['Comedy', 'Drama', 'Horror', 'Action', 'Family', 'Thriller'];
// 600 films, 100 in each genre, scored 6.0 to 8.9, each with its own director
const movies = Array.from({ length: 600 }, (_, n) => [
  `Film ${n}`, 1990 + (n % 30), GENRES[n % 6], 6 + (n % 30) / 10, `Director ${n}`, `Actor ${n}`, '', '', 100, '', {}, {}, 5000,
]); // fmt: skip
const row = (key) => movies.find((m) => m[0] === key);

function openApp({ database = {}, films = movies, setup = '' } = {}) {
  const app = loadApp({ movies: films, database });
  app.run(`
    var writes = [], messages = [];
    fbPatch = async (path, data) => { writes.push({ path, data: JSON.parse(JSON.stringify(data)) }); };
    toast = (message) => messages.push(message);
    S.code = '1234'; S.role = 'host'; S.mode = 'couples';
    S.members = { me: { name: 'Dan', role: 'host' }, kate: { name: 'Kate', role: 'member' } };
    ${setup}
  `);
  const json = (code) => JSON.parse(app.run(`JSON.stringify(${code})`));
  const pick = (history, skip = []) => json(`pickTitles(${JSON.stringify(history)}, ${JSON.stringify(skip)})`);
  return { ...app, json, pick };
}
const votes = (keep, dir) => Object.fromEntries(movies.filter(keep).map((m) => [m[0], dir]));
const count = (keys, keep) => keys.filter((key) => keep(row(key))).length;

test('fifty different titles rated 7 and up are picked, with no genre taking over', () => {
  const picks = openApp().pick({ me: {}, kate: {} });
  assert.equal(new Set(picks).size, 50);
  assert.equal(count(picks, (m) => m[3] < 7), 0);
  for (const genre of GENRES) assert.ok(count(picks, (m) => m[2] === genre) <= 21, genre);
});

test('a title either person turned down, or both have liked, does not come back', () => {
  const app = openApp();
  const history = {
    me: { ...votes((m, n) => n % 5 === 0, 'left'), ...votes((m, n) => n % 5 === 1, 'right') },
    kate: { ...votes((m, n) => n % 5 === 2, 'left'), ...votes((m, n) => n % 5 === 1, 'right') },
  };
  const answered = new Set(Object.keys({ ...history.me, ...history.kate }));
  const picks = app.pick(history);
  assert.equal(picks.length, 50);
  assert.deepEqual(picks.filter((key) => answered.has(key)), []);
});

test('a title only one of them has liked comes up for the other', () => {
  const liked = movies.filter((m) => m[3] >= 7).slice(0, 5).map((m) => m[0]);
  const picks = openApp().pick({ me: {}, kate: Object.fromEntries(liked.map((key) => [key, 'right'])) });
  assert.deepEqual(liked.filter((key) => !picks.includes(key)), []);
});

test('picks lean towards what both like and still leave room for surprises', () => {
  const taste = (likes) => {
    const seen = movies.filter((m, n) => n % 4 === 0);
    return Object.fromEntries(seen.map((m) => [m[0], likes.includes(m[2]) ? 'right' : 'left']));
  };
  const picks = openApp().pick({ me: taste(['Comedy', 'Horror']), kate: taste(['Comedy', 'Family']) });
  const share = (genre) => count(picks, (m) => m[2] === genre);
  assert.ok(share('Comedy') > share('Horror') && share('Comedy') > share('Family'));
  assert.ok(count(picks, (m) => ['Drama', 'Action', 'Thriller'].includes(m[2])) >= 10);
});

test('a perfect score from a few votes does not beat a high one from thousands', () => {
  const film = (title, score, voted) => [title, 2000, 'Drama', score, '', '', '', '', 100, '', {}, {}, voted];
  const app = openApp({ films: [film('Obscure', 10, 3), film('Classic', 8.7, 20000)] });
  assert.ok(app.run('fairScore(MOVIES[0]) < fairScore(MOVIES[1])'));
});

test('one no in a family does not rule a title out while a majority can still like it', () => {
  const app = openApp({ setup: "S.mode = 'family'" });
  const everything = votes(() => true, 'left');
  assert.equal(app.pick({ me: everything, kate: {}, leo: {}, mia: {} }).length, 50);
  assert.equal(app.pick({ me: everything, kate: everything, leo: {}, mia: {} }).length, 0);
});

test('history joins my own past swipes with those of the people I swiped with', async () => {
  const now = Date.now();
  const past = (fields) => ({ mode: 'couples', contentType: 'movies', lastPlayed: now, ...fields });
  const database = {
    '/pairings/me': {
      1111: past({ mySwipes: { 'Film 1': 'left' } }),
      2222: past({ mySwipes: { 'Film 2': 'right' }, contentType: 'tv' }),
      3333: past({ mySwipes: { 'Film 3': 'left' }, lastPlayed: now - 200 * 24 * 60 * 60 * 1000 }),
      4444: past({ mySwipes: { 'Film 4': 'right' } }),
      solo_1: past({ mySwipes: { 'Film 5': 'left' }, mode: 'solo' }),
    },
    '/sessions/1111/swipes': { me: { 'Film 1': 'left' }, kate: { 'Film 6': 'left' }, stranger: { 'Film 7': 'left' } },
    '/sessions/4444/swipes': { kate: { 'Film 8': 'left' } }, // the code went to other people since
  };
  const app = openApp({ database, setup: "S.allSwipes = { kate: { 'Film 9': 'right' } }" });
  assert.deepEqual(JSON.parse(await app.run('loadHistory().then(JSON.stringify)')), {
    me: { 'Film 1': 'left', 'Film 4': 'right', 'Film 5': 'left' },
    kate: { 'Film 6': 'left', 'Film 9': 'right' },
  });
});

test('the host shares the picks and the guest swipes them in the same order', async () => {
  const host = openApp();
  await host.run('new Promise((done) => { setTimeout = (run) => run(); lockFiltersAndStart().then(done); })');
  const [{ data }] = host.json('writes');
  assert.equal(data.picks.length, 50);
  const guest = openApp({ setup: "S.role = 'member'; S.screen = 's-filters'" });
  guest.run(`handleSync(${JSON.stringify({ ...data, users: host.json('S.members') })})`);
  assert.equal(guest.run('S.screen'), 's-swipe');
  assert.deepEqual(guest.json('S.queue'), host.json('S.queue'));
});

test('unknown titles in a shared list are ignored', () => {
  const app = openApp();
  app.run("buildQueue(['Film 1', '<img src=x>', 'Film 2'])");
  assert.deepEqual(app.json('S.queue'), [1, 2]);
});

test('after the last pick the host can add fifty more for everyone', async () => {
  const app = openApp({ setup: "buildQueue(['Film 28', 'Film 29']); S.screen = 's-swipe'" });
  app.run("doSwipe('left'); doSwipe('left'); writes.length = 0; renderSwipe()");
  assert.match(app.html(), /That's all 2!.*No matches yet.*Kate has 2 to go.*50 more titles/s);
  await app.run('morePicks({})');
  const [{ data }] = app.json('writes');
  assert.equal(data.picks.length, 52);
  assert.equal(new Set(data.picks).size, 52);
  assert.equal(app.run('S.myIdx'), 2);

  const guest = openApp({ setup: "S.role = 'member'; buildQueue(['Film 28', 'Film 29']); S.screen = 's-swipe'" });
  guest.run("doSwipe('left'); renderSwipe()");
  const users = { me: { name: 'Kate', role: 'member' }, dan: { name: 'Dan', role: 'host' } };
  guest.run(`handleSync(${JSON.stringify({ users, filtersLocked: true, picks: data.picks })})`);
  assert.equal(guest.run('MOVIES[S.queue[S.myIdx]][0]'), 'Film 29');
  assert.equal(guest.run('S.queue.length'), 52);
  assert.deepEqual(guest.json('messages'), ['More titles added']);
});

test('a guest at the end is told who can add more', () => {
  const app = openApp({ setup: "S.role = 'member'; S.members = { me: {}, dan: { name: 'Dan', role: 'host' } }" });
  app.run("buildQueue(['Film 1']); doSwipe('left'); renderSwipe()");
  assert.match(app.html(), /Dan can add 50 more/);
  assert.doesNotMatch(app.html(), /morePicks/);
});
