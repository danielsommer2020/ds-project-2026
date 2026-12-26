import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { loadApp } from './load_app.mjs';

const POSTER = 'https://image.tmdb.org/t/p/w500/';
const film = (title, genre, score, votes, director = '') => [
  title, 1995, genre, score, director, '', '', `${POSTER}${title}.jpg`, 100, '', { AU: [8] }, {}, votes,
]; // fmt: skip
const movies = [
  film('Heat', 'Thriller', 8.3, 9000, 'Michael Mann'),
  film('Unknown', 'Thriller', 10, 1),
  film('Up <3', 'Family', 8, 9000),
];

function openApp() {
  const app = loadApp({ movies });
  app.run(`
    var tiles = [], opened = [];
    document.createElement = () => {
      const tile = { style: {}, querySelector: () => null, addEventListener(name, tap) { this.tap = tap; }, appendChild() {} };
      tiles.push(tile);
      return tile;
    };
  `);
  const tiles = () => JSON.parse(app.run("JSON.stringify(tiles.filter((t) => /^title-tile/.test(t.className)).map((t) => t.innerHTML))"));
  return { ...app, tiles };
}
const titles = (tiles) => tiles.map((html) => html.match(/card-title">([^<]*)</)[1]);

test('matches, history, people and Discover all show the same card as the swipe screen', () => {
  const lists = {
    matches: "S.together = [{ code: '1234', mine: { partnerName: 'Kate', matches: ['Heat'] }, live: null }]; renderMatchesList()",
    history: "_historyData = { mode: 'couples', matches: ['Heat'], mySwipes: {} }; showHistoryTab('matches')",
    liked: "_historyData = { mode: 'solo', mySwipes: { Heat: 'right', 'Up <3': 'left' } }; showHistoryTab('liked')",
    person: "openPerson('Michael Mann', 'director')",
  };
  for (const [name, code] of Object.entries(lists)) {
    const app = openApp();
    app.run(code);
    const [tile, ...others] = app.tiles();
    assert.equal(others.length, 0, name);
    assert.match(tile, /card-img" src="https:\/\/image\.tmdb\.org.*Heat\.jpg.*class="rating">★ 8\.3.*1995.*alt="Netflix"/s, name);
  }
});

test('a tap on a tile opens that title, with the same front as the swipe card', () => {
  const app = openApp();
  app.run("S.together = [{ code: '1234', mine: { partnerName: 'Kate', matches: ['Up <3'] }, live: null }]; renderMatchesList(); tiles[0].tap()");
  const front = app.run("document.getElementById('match-front').innerHTML");
  assert.equal(front, app.run('bigFace(MOVIES[2])'));
  assert.match(front, /Up &lt;3/);
});

test('Discover puts well-known titles first, not a perfect score from one vote', () => {
  const app = openApp();
  app.run('openDiscover()');
  const genres = app.tiles();
  assert.deepEqual(titles(genres), ['Family', 'Thriller']);
  assert.match(genres[1], /Heat\.jpg.*2 unseen/s);
  app.run("tiles = []; openDiscoverGenre('Thriller')");
  assert.deepEqual(titles(app.tiles()), ['Heat', 'Unknown']);
});

test('a genre shows its chosen picture, even after that title was swiped', () => {
  const app = loadApp({ movies: [film('Best Rated', 'Action', 9.5, 9000), film('Die Hard', 'Action', 8, 9000)] });
  app.run("S.mySwipes = { 'Die Hard': 'right' }; openDiscover()");
  assert.match(app.html(), /Die Hard\.jpg.*Action.*1 unseen/s);
});

test('every genre in the library has a picture from that genre, and at least 50 titles', () => {
  const library = (file) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
  const app = loadApp({ movies: library('movies.json'), shows: library('tvshows.json') });
  const problems = app.run(`JSON.stringify(['movies', 'tv'].flatMap((type) => {
    S.contentType = type;
    return getGenres().filter((genre) => {
      const cover = BY_KEY[type].get(GENRE_COVERS[type][genre]);
      return cover?.[2] !== genre || !cover[7] || getActiveContent().filter((m) => m[2] === genre).length < 50;
    }).map((genre) => type + ' ' + genre);
  }))`);
  assert.deepEqual(JSON.parse(problems), []);
});

test('a genre lists up to 100 titles', () => {
  const app = loadApp({ movies: Array.from({ length: 120 }, (_, i) => film(`Film ${i}`, 'Drama', 8, 500)) });
  app.run("var shown = 0; titleTile = () => { shown++; return {}; }; openDiscoverGenre('Drama')");
  assert.equal(app.run('shown'), 100);
});

test('a title with no poster yet looks one up', async () => {
  const app = openApp();
  app.run(`
    var gap = {};
    getPoster = async () => '${POSTER}found.jpg';
    findPoster({ querySelector: () => gap }, MOVIES[0]);
  `);
  await new Promise(setImmediate);
  assert.match(app.run('gap.outerHTML'), /card-img" src="[^"]*found\.jpg"/);
  const plain = [...movies[0]];
  plain[7] = '';
  assert.match(app.run(`bigFace(${JSON.stringify(plain)})`), /card-no-img/);
});
