import assert from 'node:assert/strict';
import test from 'node:test';

import { loadApp } from './load_app.mjs';

const HOUR = 60 * 60 * 1000;
const film = (title, score, minutes, services = [8]) => [title, 1995, 'Drama', score, '', '', '', '', minutes, '', { AU: services }, {}, 5000];
const movies = [film('Heat', 8.3, 170), film('Mr. Bean', 7.1, 89), film('Up', 8.0, 96), film('Jaws', 9.1, 110, [])];
const show = ['Lost', 2004, 'Drama', 8, '', '', '', '', 45, '', { AU: [8] }, 6, 'Ended', {}, 1, 5000];
const likes = (...titles) => Object.fromEntries(titles.map((title) => [title, 'right']));

function openApp({ session = {}, pairing = {}, database = {} } = {}) {
  const everything = likes('Heat', 'Mr%2E Bean', 'Up', 'Jaws');
  const db = {
    '/pairings/me': { 1234: { partnerName: 'Kate Jones', mode: 'couples', contentType: 'movies', lastPlayed: 5, matches: [], ...pairing } },
    '/sessions/1234': {
      mode: 'couples', contentType: 'movies', users: { me: { name: 'Dan' }, kate: { name: 'Kate Jones' } },
      swipes: { me: everything, kate: everything }, ...session,
    },
    ...database,
  }; // fmt: skip
  const app = loadApp({ movies, shows: [show], database: db });
  app.run(`
    var messages = [], writes = {};
    toast = (message) => messages.push(message);
    _fbDb.set = async (path, data) => { writes[path] = data; return true; };
    _fbDb.update = async (path, data) => { writes[path] = data; };
    var match = (title) => matchGroups().flatMap((g) => [...g.movies, ...g.tv]).find((m) => m.title === title);
  `);
  const json = (code) => JSON.parse(app.run(`JSON.stringify(${code}) ?? 'null'`));
  const pick = () => app.run('_pick.titles[_pick.at].title');
  return { ...app, json, pick };
}

test('matches with the same person come together, newest first and each title once', async () => {
  const older = { partnerName: 'Kate Jones', mode: 'couples', lastPlayed: 1, matches: ['Up', 'Heat'] };
  const pairings = { 1234: { partnerName: 'Kate Jones', lastPlayed: 5 }, 1111: older, solo_1: { mode: 'solo', partnerName: 'Solo' } };
  const app = openApp({ session: { swipes: { me: likes('Up'), kate: likes('Up') } }, database: { '/pairings/me': pairings } });
  await app.run('loadTogether()');
  assert.deepEqual(app.json('matchGroups().map((g) => [namesOf(g.people), g.movies.map((m) => [m.title, m.record.code])])'), [
    ['Kate', [['Up', '1234'], ['Heat', '1111']]],
  ]);
});

test('Pick for us starts with the best rated match I can stream, within the length I chose', async () => {
  const app = openApp();
  await app.run('loadTogether()');
  app.run('pickForUs()');
  assert.equal(app.pick(), 'Heat');
  app.run('S.pickLength = 120; pickForUs()');
  assert.equal(app.pick(), 'Up');
  app.run('pickAnother()');
  assert.equal(app.pick(), 'Mr. Bean');
  app.run('pickAnother()');
  assert.equal(app.pick(), 'Jaws');
  app.run('pickAnother()');
  assert.equal(app.pick(), 'Up');
});

test('Pick for us says so when nothing is short enough', async () => {
  const app = openApp({ session: { swipes: { me: likes('Heat', 'Up'), kate: likes('Heat', 'Up') } } });
  await app.run('loadTogether()');
  app.run("S.screen = 's-matches'; S.pickLength = 90; pickForUs()");
  assert.deepEqual([app.run('S.screen'), app.json('messages')], ['s-matches', ['None of your matches are under 90 minutes']]);
});

test("tonight's title is saved for both of us and announced", async () => {
  const app = openApp();
  await app.run('loadTogether()');
  app.run("var told = []; tellOthers = (...event) => told.push(event); pickForUs()");
  await app.run('watchTonight(_pick.titles[0])');
  const saved = app.json("writes['/sessions/1234/tonight']");
  assert.deepEqual([saved.title, saved.by], ['Heat', 'me']);
  assert.deepEqual(app.json('told'), [['tonight', '', '1234']]);
  assert.match(app.run('tonightHTML(tonightIn(matchGroups()[0]))'), /Tonight with Kate.*Heat.*You picked it today/s);
});

async function reopenAfter(hours) {
  const app = openApp({ session: { tonight: { title: 'Mr. Bean', by: 'kate', at: Date.now() - hours * HOUR } } });
  await app.run('loadTogether()');
  app.run("var asked = ''; openWatchedSheet = (match, { title }) => { asked = title; }; askIfWatched()");
  return app;
}

test('it asks whether we watched it, once, and not while the movie is still on', async () => {
  assert.equal((await reopenAfter(1)).run('asked'), '');
  const app = await reopenAfter(20);
  assert.equal(app.run('asked'), 'Did you watch Mr. Bean?');
  app.run("asked = ''; askIfWatched()");
  assert.equal(app.run('asked'), '');
});

test('a watched title leaves the list for everyone, keeps both ratings and can be put back', async () => {
  const app = openApp({ session: { tonight: { title: 'Mr. Bean', by: 'kate', at: 1 }, stars: { kate: { 'Mr%2E Bean': 4.5 } } } });
  await app.run('loadTogether()');
  app.run("rateMatched(match('Mr. Bean'), 2); setWatched(match('Mr. Bean'), true)");
  assert.ok(app.run("writes['/sessions/1234/watched']['Mr%2E Bean']") > Date.now() - HOUR);
  assert.deepEqual(app.json("writes['/sessions/1234/stars/me']"), { 'Mr%2E Bean': 2 });
  assert.equal(app.run("writes['/sessions/1234/tonight']"), null);
  assert.equal(app.run("writes['/users/me/seen/movies']['Mr%2E Bean']"), true);
  assert.deepEqual(app.json("[match('Mr. Bean').stars('me'), match('Mr. Bean').stars('kate')]"), [2, 4.5]);
  app.run('pickForUs()');
  assert.equal(app.json('_pick.titles.map((m) => m.title)').includes('Mr. Bean'), false);

  app.run("setWatched(match('Mr. Bean'), false)");
  assert.equal(app.run("match('Mr. Bean').watched"), 0);
  assert.deepEqual(app.json("writes['/sessions/1234/watched']"), { 'Mr%2E Bean': null });
});

test('what we watched is copied to me, and still works once the session code went to other people', async () => {
  const app = openApp({ session: { watched: { Up: 7 }, stars: { kate: { Up: 5 } } } });
  await app.run('loadTogether()');
  assert.deepEqual(app.json("writes['/pairings/me/1234']"), { watched: { Up: 7 }, stars: { kate: { Up: 5 } } });

  const strangers = { users: { eve: { name: 'Eve' } }, watched: { Heat: 9 } };
  const later = openApp({ session: strangers, pairing: { matches: ['Heat', 'Up'], watched: { Up: 7 } } });
  await later.run('loadTogether()');
  assert.deepEqual(later.json("[match('Heat').watched, match('Up').watched]"), [0, 7]);
  later.run("setWatched(match('Heat'), true)");
  assert.ok(later.run("writes['/pairings/me/1234/watched'].Heat"));
  assert.equal(later.run("'/sessions/1234/watched' in writes"), false);
});

test('stars given after watching count more than the swipe when the next list is picked', async () => {
  const recent = { lastPlayed: Date.now(), mySwipes: likes('Heat', 'Up'), stars: { me: { Heat: 1, Up: 5 }, kate: { Heat: 4 } } };
  const swipes = { me: likes('Heat', 'Up'), kate: likes('Heat', 'Up') };
  const app = openApp({ pairing: recent, database: { '/sessions/1234/swipes': swipes } });
  app.run("S.code = '5678'; S.mode = 'couples'; S.members = { me: {}, kate: {} }");
  const history = JSON.parse(await app.run('loadHistory().then(JSON.stringify)'));
  assert.deepEqual(history, { me: { Heat: 'left', Up: 'right' }, kate: { Heat: 'right', Up: 'right' } });
});

test('the badge counts matches found since I last looked', async () => {
  const app = openApp();
  app.run('var stored = {}; storeGet = (key) => stored[key]; storeSet = (key, value) => { stored[key] = value; }');
  await app.run('loadTogether()');
  const badge = () => app.run("document.getElementById('matches-badge').textContent");
  app.run('drawHome()');
  assert.equal(badge(), '');
  app.run('stored.matches_looked.total = 1; drawHome()');
  assert.equal(badge(), 3);
  app.run('renderMatchesList(); drawHome()');
  assert.equal(badge(), '');
});

test("shared names and titles cannot inject HTML into Matches or tonight's card", async () => {
  const users = { me: { name: 'Dan' }, eve: { name: '<img/src=x/onerror=attack()>' } };
  const swipes = { me: likes('Heat'), eve: likes('Heat') };
  const tonight = { title: 'Heat', by: 'eve', at: '<b>' };
  const app = openApp({ session: { users, swipes, tonight, watched: { Up: '<b>' }, stars: { eve: { Heat: '<b>' } } } });
  await app.run('loadTogether()');
  app.run("drawHome(); renderMatchesList(); watchedRow(match('Heat'))");
  assert.match(app.html(), /&lt;img\/src=x/);
  assert.doesNotMatch(app.html(), /<img\/src|<b>/);
});
