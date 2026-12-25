import assert from 'node:assert/strict';
import test from 'node:test';

import { loadApp } from './load_app.mjs';

const titles = ['Heat', 'Alien', 'Up', 'Jaws', 'Big', 'Cars'];
const movies = titles.map((title, i) => {
  const genre = i % 2 ? 'Drama' : 'Action';
  return [title, 1995, genre, 8, '', '', '', '', 100, '', { AU: [8], US: [15] }, {}];
});
const noFilters = { yearFrom: 1980, yearTo: 2026, region: 'AU' };

function openApp(session) {
  const app = loadApp({ movies, database: session ? { '/sessions/1234': session, '/sessions/1234/open': session.open ?? null } : {} });
  app.run(`
    var messages = [], writes = [], stored = {};
    localStorage = { getItem: (key) => stored[key] ?? null, setItem: (key, value) => { stored[key] = value; } };
    toast = (message) => messages.push(message);
    fbPatch = async (path, data) => { writes.push({ path, data: JSON.parse(JSON.stringify(data)) }); };
  `);
  const json = (code) => JSON.parse(app.run(`JSON.stringify(${code})`));
  const card = () => app.run('getActiveContent()[S.queue[S.myIdx]]?.[0]');
  return { ...app, json, card };
}

function liveSession(overrides) {
  return {
    mode: 'couples',
    contentType: 'movies',
    maxMembers: 2,
    created: 1,
    filters: noFilters,
    filtersLocked: true,
    picks: titles,
    users: { me: { name: 'Me', role: 'member' }, dan: { name: 'Dan', role: 'host' } },
    ...overrides,
  };
}

test('rejoining a full session puts me back on my card with my role', async () => {
  const fresh = openApp(liveSession());
  await fresh.run("joinSession('1234')");
  const deck = fresh.json('S.queue.map((i) => MOVIES[i][0])');
  const users = { me: { name: 'Me', role: 'host' }, kate: { name: 'Kate', role: 'member' } };
  const swipes = { me: { [deck[0]]: 'left', [deck[1]]: 'right' } };
  const app = openApp(liveSession({ users, swipes }));
  await app.run("joinSession('1234')");
  assert.equal(app.run('S.screen'), 's-swipe');
  assert.equal(app.run('S.role'), 'host');
  assert.equal(app.run('S.partnerName'), 'Kate');
  assert.equal(app.run('S.myIdx'), 2);
  assert.equal(app.card(), deck[2]);
});

test('a stranger still cannot join a full session', async () => {
  const users = { kate: { name: 'Kate', role: 'member' }, dan: { name: 'Dan', role: 'host' } };
  const app = openApp(liveSession({ users, open: false }));
  await app.run("joinSession('1234')");
  assert.equal(app.run('S.code'), '');
  assert.deepEqual(app.json('messages'), ['This session is full or no longer open']);
});

test('home offers to resume until the session is ended', async () => {
  const app = openApp(liveSession());
  const resumeShown = async () => {
    await app.run('loadTogether()');
    return Boolean(app.run("openList('dan')"));
  };
  assert.equal(await resumeShown(), false);
  await app.run("joinSession('1234')");
  assert.equal(await resumeShown(), true);
  await app.run('leaveSession()');
  assert.equal(await resumeShown(), false);
});

test('a guest cannot change the filters for everyone', () => {
  const app = openApp();
  app.run("S.code = '1234'; S.role = 'member'; pushFilters()");
  assert.deepEqual(app.json('writes'), []);
  app.run("S.role = 'host'; pushFilters()");
  assert.equal(app.json('writes').length, 1);
});

test('the guest uses the region the host picked', async () => {
  const filters = { ...noFilters, region: 'US', streamers: [15] };
  const app = openApp(liveSession({ filters }));
  await app.run("joinSession('1234')");
  assert.equal(app.run('S.region'), 'US');
  assert.equal(app.run('S.queue.length'), titles.length);
});

function hostMidSession() {
  const app = openApp();
  app.run("S.code = '1234'; S.role = 'host'; S.mode = 'couples'; buildQueue(MOVIES.map(titleKey)); S.screen = 's-swipe'");
  app.run("doSwipe('left'); doSwipe('left'); syncFilters(); writes.length = 0");
  return app;
}

test('Start Swiping with the same filters returns to the same card', async () => {
  const app = hostMidSession();
  const before = app.card();
  await app.run('lockFiltersAndStart()');
  assert.equal(app.card(), before);
  assert.deepEqual(app.json('writes'), []);
});

test('changed filters deal a new deck without titles already swiped', async () => {
  const app = hostMidSession();
  const swiped = app.json('Object.keys(S.mySwipes)');
  app.run("setTimeout = (run) => run(); S.filters.genres = ['Drama']");
  await app.run('lockFiltersAndStart()');
  const [{ data }] = app.json('writes');
  assert.deepEqual(data.filters.genres, ['Drama']);
  assert.deepEqual(data.picks.filter((title) => swiped.includes(title)), []);
  const left = app.json('S.queue.slice(S.myIdx).map((i) => MOVIES[i][0])');
  assert.deepEqual(left.toSorted(), ['Alien', 'Cars', 'Jaws'].filter((t) => !swiped.includes(t)));
});

test('Keep Swiping drops filter changes that were not applied', () => {
  const app = hostMidSession();
  const before = app.card();
  app.run("S.filters.genres = ['Drama']; go('s-swipe')");
  assert.deepEqual(app.json('S.filters.genres'), []);
  assert.equal(app.card(), before);
});

test('the guest gets the same new deck when the host changes filters', async () => {
  const session = liveSession();
  const app = openApp(session);
  await app.run("joinSession('1234')");
  const next = { ...session, picks: ['Jaws', 'Alien', 'Cars'], filters: { ...noFilters, genres: ['Drama'] } };
  app.run(`handleSync(${JSON.stringify(next)})`);
  assert.deepEqual(app.json('S.queue.map((i) => MOVIES[i][0])'), ['Jaws', 'Alien', 'Cars']);
  assert.deepEqual(app.json('messages'), ['The host changed the filters']);
});
