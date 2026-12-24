import assert from 'node:assert/strict';
import test from 'node:test';

import { loadApp } from './load_app.mjs';

const TAG = '"><img src=x onerror=attack()>';
const SCRIPT_BREAKOUT = "');attack();('";

function movie(fields = {}) {
  const row = ['Heat', 1995, 'Thriller', 8.3, 'Michael Mann', 'Al Pacino', 'A heist.', '', 170, '', {}, {}];
  return Object.assign(row, fields);
}

function assertSafe(html, marker) {
  assert.ok(html.includes(marker), `expected the page to show ${marker}`);
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /\son\w+="[^"]*attack/);
}

test('a player name cannot inject HTML into the list of people to invite', async () => {
  const users = { me: { name: 'Me' }, eve: { name: `Eve${TAG}` } };
  const app = loadApp({
    database: { '/pairings/me': { 1111: { code: '1111' } }, '/sessions/1111/users': users },
  });
  await app.run('loadInvitePeople()');
  assertSafe(app.html(), 'Eve');
});

test('an invite cannot inject HTML into the home screen', () => {
  const app = loadApp();
  const invite = { from: `Eve${TAG}`, contentType: TAG, at: Date.now() };
  app.run('(invites) => { _fbDb.listen = (path, callback) => { callback(invites); return () => {}; }; }')({
    1111: invite,
    [`2${TAG}`]: invite,
  });
  app.run("listenForInvites('me')");
  assertSafe(app.html(), 'Eve');
});

test('saved partner names and genres cannot inject HTML into history', async () => {
  const pairing = {
    partnerName: `Eve${TAG}`,
    genre: `Noir${TAG}`,
    mode: 'couples',
    code: 'AB12',
    lastPlayed: 1,
  };
  const app = loadApp({ database: { '/pairings/me': { AB12: pairing } } });
  await app.run("loadPairings('me')");
  app.run("openPartnerFolder(Object.keys(window).find(k => k.startsWith('_folder_')).slice(8))");
  assertSafe(app.html(), 'Eve');
  assertSafe(app.html(), 'Noir');
  app.run(`openHistory('AB12', ${JSON.stringify(pairing)})`);
  assertSafe(app.run("document.getElementById('history-title').innerHTML"), 'Eve');
});

test('the shared streaming cache cannot inject HTML or unsafe links', () => {
  const app = loadApp();
  const cached = {
    link: 'javascript:attack()',
    flatrate: [{ provider_name: `Stan${TAG}`, logo_path: `/a.jpg${TAG}` }],
  };
  app.run(`renderStreamingHTML(${JSON.stringify(cached)}, document.getElementById('mb-streaming'))`);
  assertSafe(app.html(), 'Stan');
  assert.doesNotMatch(app.html(), /javascript:/);
  cached.link = `https://www.themoviedb.org/${TAG}`;
  app.run(`renderStreamingHTML(${JSON.stringify(cached)}, document.getElementById('mb-streaming'))`);
  assertSafe(app.html(), 'themoviedb');
});

test('a title without a poster cannot inject HTML', () => {
  const app = loadApp({ movies: [movie({ 0: `Heat${TAG}` })] });
  app.run('S.queue = [0]; renderSwipe()');
  assertSafe(app.html(), '<div class="card-title">Heat');
});

test('the streaming panel still links to TMDB', () => {
  const app = loadApp();
  const cached = {
    link: 'https://www.themoviedb.org/movie/949-heat/watch?locale=AU',
    flatrate: [{ provider_name: 'Stan', logo_path: '/a.jpg' }],
  };
  app.run(`renderStreamingHTML(${JSON.stringify(cached)}, document.getElementById('mb-streaming'))`);
  assert.match(app.html(), /href="https:\/\/www\.themoviedb\.org\/movie\/949-heat\/watch\?locale=AU"/);
});

test('a session content type cannot inject code into the match buttons', () => {
  const app = loadApp({ movies: [movie()] });
  app.run(`S.contentType = ${JSON.stringify(SCRIPT_BREAKOUT)}; showMatchPopup('Heat')`);
  assertSafe(app.html(), 'startGenreSession');
});

for (const payload of [TAG, SCRIPT_BREAKOUT, `\\${SCRIPT_BREAKOUT}`]) {
  test(`movie data cannot inject HTML or code: ${payload}`, () => {
    const hostile = movie({
      0: `Heat${payload}`,
      4: `Mann${payload}`,
      5: `Pacino${payload}`,
      6: `Plot${payload}`,
      7: `https://image.tmdb.org/p.jpg${payload}`,
      9: `trailer${payload}`,
      11: { AU: `MA15+${payload}` },
    });
    const app = loadApp({ movies: [hostile] });
    app.run('S.queue = [0]; renderSwipe()');
    app.run('S.matches = [MOVIES[0][0]]; renderMatchesList()');
    app.run("openHistory('x', { matches: [MOVIES[0][0]] })");
    app.run("showTitles('Drama', '', MOVIES, 's-recommendations')");
    app.run("setPerson('mann')");
    assertSafe(app.html(), 'Mann');
    app.run("setPerson('pacino')");
    app.run('showMatchPopup(MOVIES[0][0])');
    app.run("openPerson(MOVIES[0][4], 'director')");
    for (const marker of ['Heat', 'Mann', 'Pacino', 'Plot', 'p.jpg', 'trailer', 'MA15+']) {
      assertSafe(app.html(), marker);
    }
  });
}

test('names with quotes and ampersands display as written', () => {
  const app = loadApp({ movies: [movie({ 0: 'Thelma & Louise', 5: 'Juan "Doc" Restrepo' })] });
  app.run('S.queue = [0]; renderSwipe()');
  assert.match(app.html(), /<div class="card-title">Thelma &amp; Louise<\/div>/);
  assert.match(app.html(), /data-name="Juan &quot;Doc&quot; Restrepo"/);
});
