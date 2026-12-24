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
    await app.run('showOpenSession()');
    return app.run("document.getElementById('open-session').innerHTML");
  };
  return { ...app, home };
}

test('home says who still has to swipe and what has matched so far', async () => {
  const swipes = { me: yes(...titles), kate: { Heat: 'right', Alien: 'left' } };
  const html = await openApp({ session: live({ swipes }) }).home();
  assert.match(html, /Your session with Kate/);
  assert.match(html, /You are done\. Kate has 2 left\./);
  assert.match(html, /1 match so far/);
  assert.match(html, /resumeSession\(true\)">See your matches/);
});

test('home says when everyone is done', async () => {
  const kate = { Heat: 'right', Alien: 'left', Up: 'left', Jaws: 'right' };
  const html = await openApp({ session: live({ swipes: { me: yes(...titles), kate } }) }).home();
  assert.match(html, /Everyone is done\..*2 matches<\/b>/s);
});

test('home offers to keep swiping while I have titles left', async () => {
  const html = await openApp({ session: live({ swipes: { me: yes('Heat') } }) }).home();
  assert.match(html, /You have 3 left\. Kate has 4 left\./);
  assert.match(html, /resumeSession\(false\)">Keep swiping/);
  assert.doesNotMatch(html, /match/i);
});

test('home shows a session nobody else has joined, and one without a list yet', async () => {
  const users = { me: { name: 'Dan', role: 'host' } };
  assert.match(await openApp({ session: live({ users }) }).home(), /Your session 1234.*Nobody else has joined yet/s);
  const waiting = live({ picks: null, filtersLocked: false });
  assert.match(await openApp({ session: waiting }).home(), /Choose your filters to start.*Open session/s);
});

test('a name on the home card cannot inject HTML', async () => {
  const users = { me: { name: 'Dan', role: 'host' }, eve: { name: '<img src=x onerror=attack()>', role: 'member' } };
  assert.doesNotMatch(await openApp({ session: live({ users }) }).home(), /<img/);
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
