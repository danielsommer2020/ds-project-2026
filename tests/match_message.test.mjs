import assert from 'node:assert/strict';
import test from 'node:test';

import { loadApp } from './load_app.mjs';

const movie = (title) => [title, 1995, 'Drama', 8, '', '', '', '', 100, '', {}, {}];

// My phone in a live session. "me" is the uid that loadApp signs in with.
function joinSession(mode, others) {
  const app = loadApp({ movies: ['Heat', 'Alien', 'Up'].map(movie) });
  const users = Object.fromEntries(['me', ...others].map((uid) => [uid, { name: uid }]));
  app.run(`
    var popups = [], messages = [], saved = [];
    showMatchPopup = (title) => popups.push(title);
    toast = (message) => messages.push(message);
    fbPatch = async (path, data) => { if (data.matches) saved.push([...data.matches].join()); };
    S.mode = '${mode}'; S.code = '1234'; S.queue = [0, 1, 2]; S.screen = 's-swipe';
  `);
  const sync = (likes) => {
    const swipes = { me: app.run('({ ...S.mySwipes })') };
    for (const [uid, titles] of Object.entries(likes)) {
      swipes[uid] = Object.fromEntries(titles.map((title) => [title, 'right']));
    }
    app.run(`handleSync(${JSON.stringify({ mode, users, swipes })})`);
  };
  const seen = () => JSON.parse(app.run('JSON.stringify({ popups, messages, matches: S.matches })'));
  return { swipe: (direction) => app.run(`doSwipe('${direction}')`), sync, seen, app };
}

test('couples: the person who completes the match gets the celebration once', () => {
  const phone = joinSession('couples', ['kate']);
  phone.sync({ kate: ['Heat'] });
  phone.swipe('right');
  phone.sync({ kate: ['Heat'] });
  assert.deepEqual(phone.seen(), { popups: ['Heat'], messages: [], matches: ['Heat'] });
});

test('couples: the other person gets a short message and the match still saves', () => {
  const phone = joinSession('couples', ['kate']);
  phone.swipe('right');
  phone.sync({ kate: ['Heat'] });
  phone.sync({ kate: ['Heat'] });
  assert.deepEqual(phone.seen(), {
    popups: [],
    messages: ['🎉 New match: Heat'],
    matches: ['Heat'],
  });
  assert.ok(phone.app.run('saved').includes('Heat'));
});

test('no match message covers the filters screen, but the match still saves', () => {
  const phone = joinSession('couples', ['kate']);
  phone.swipe('right');
  phone.app.run("S.screen = 's-filters'");
  phone.sync({ kate: ['Heat'] });
  assert.deepEqual(phone.seen(), { popups: [], messages: [], matches: ['Heat'] });
});

test('several matches arriving together share one message', () => {
  const phone = joinSession('couples', ['kate']);
  phone.swipe('right');
  phone.swipe('right');
  phone.sync({ kate: ['Heat', 'Alien'] });
  assert.deepEqual(phone.seen(), {
    popups: [],
    messages: ['🎉 2 new matches'],
    matches: ['Heat', 'Alien'],
  });
});

test('family: the person who completes the majority gets the celebration once', () => {
  const phone = joinSession('family', ['kate', 'leo']);
  phone.sync({ kate: ['Heat'] });
  phone.swipe('right');
  phone.sync({ kate: ['Heat'] });
  assert.deepEqual(phone.seen(), { popups: ['Heat'], messages: [], matches: ['Heat'] });
});

test('family: everyone else gets the short message', () => {
  const phone = joinSession('family', ['kate', 'leo']);
  phone.sync({});
  phone.swipe('right');
  assert.deepEqual(phone.seen().matches, []);
  phone.sync({ kate: ['Heat'] });
  assert.deepEqual(phone.seen(), {
    popups: [],
    messages: ['🎉 New match: Heat'],
    matches: ['Heat'],
  });
});

test('family: half the group is not a match', () => {
  const phone = joinSession('family', ['kate', 'leo', 'mia']);
  phone.sync({ kate: ['Heat'] });
  phone.swipe('right');
  phone.sync({ kate: ['Heat'] });
  assert.deepEqual(phone.seen(), { popups: [], messages: [], matches: [] });
});

test('passing on a title never makes a match', () => {
  const phone = joinSession('couples', ['kate']);
  phone.sync({ kate: ['Heat'] });
  phone.swipe('left');
  phone.sync({ kate: ['Heat'] });
  assert.deepEqual(phone.seen(), { popups: [], messages: [], matches: [] });
});

test('solo mode never checks for matches', () => {
  const phone = joinSession('couples', ['kate']);
  phone.sync({ kate: ['Heat'] });
  phone.app.run("S.code = ''; S.soloMode = true");
  phone.swipe('right');
  assert.deepEqual(phone.seen(), { popups: [], messages: [], matches: [] });
});

test('family: one like is not a match while nobody else has joined', () => {
  const phone = joinSession('family', []);
  phone.sync({});
  phone.swipe('right');
  phone.sync({});
  assert.deepEqual(phone.seen(), { popups: [], messages: [], matches: [] });
});

// Four people joined, two have swiped so far, and both like Heat.
const halfLiked = {
  mode: 'family',
  created: Date.now(),
  users: { me: {}, kate: {}, leo: {}, mia: {} },
  swipes: { me: { Heat: 'right' }, kate: { Heat: 'right' } },
};

test('family: history counts everyone who joined, not just who has swiped', async () => {
  const refresh = (session) =>
    loadApp({ database: { '/sessions/1234': session } }).run("refreshPairingMatches('1234')");
  assert.equal(await refresh(halfLiked), 0);
  const leoLikesIt = { ...halfLiked.swipes, leo: { Heat: 'right' } };
  assert.equal(await refresh({ ...halfLiked, swipes: leoLikesIt }), 1);
});

test('family: saving a session does not add a match the group has not made', async () => {
  const app = loadApp({ database: { '/sessions/1234': halfLiked } });
  app.run("S.mode = 'family'; S.code = '1234'; S.mySwipes = { Heat: 'right' }");
  await app.run('savePairingData()');
  assert.equal(app.run('S.matches.length'), 0);
});

test('a match message already showing goes away when Filters opens', () => {
  const app = loadApp();
  app.run("var removed = 0; document.getElementById('toast').classList.remove = () => removed++");
  app.run("toast('🎉 New match: Heat'); go('s-filters')");
  assert.equal(app.run('removed'), 1);
});
