import assert from 'node:assert/strict';
import test from 'node:test';

import { loadApp } from './load_app.mjs';

const movie = (title, streaming, director, cast) => [title, 1995, 'Drama', 7.5, director, cast, '', '', 100, '', streaming, { AU: 'M' }];
const movies = [
  movie('Heat', { AU: [8] }, 'Michael Mann', 'Al Pacino'),
  movie('Alien', { AU: [21] }, 'Ridley Scott', 'Sigourney Weaver'),
  movie('Looking for Richard', {}, 'Al Pacino', 'Kevin Spacey'),
];
const text = (app, id) => app.run(`document.getElementById('${id}').textContent`);

function openApp(stored = {}) {
  const app = loadApp({ movies });
  app.run('(stored) => { localStorage = { getItem: (k) => stored[k] ?? null, setItem: (k, v) => { stored[k] = v; } }; }')(stored);
  app.run('resetSession(); syncFilters()');
  return app;
}
const shown = (app) => app.run('getFilteredMovies().map((m) => m[0]).join()');

test('services picked once are already picked next time', () => {
  const stored = {};
  openApp(stored).run("toggleService('Netflix')");
  const next = openApp(stored);
  assert.equal(shown(next), 'Heat');
  next.run("toggleService('Netflix')");
  assert.equal(shown(openApp(stored)), 'Heat,Alien,Looking for Richard');
});

test('joining someone else does not replace my own services', () => {
  const app = openApp();
  app.run("toggleService('Netflix'); S.code = '1234'; S.role = 'member'");
  app.run("receiveFilters({ streamers: [21], region: 'US' }); syncFilters(); resetSession()");
  assert.equal(app.run('S.region'), 'AU');
  assert.equal(shown(app), 'Heat');
});

test('one box finds a person as director or actor', () => {
  const app = openApp();
  app.run("setPerson('al pacino')");
  assert.equal(shown(app), 'Heat,Looking for Richard');
});

test('Reset clears More filters and keeps services and genres', () => {
  const app = openApp();
  app.run("toggleService('Stan'); toggleGenre('Drama'); setMinRating('8'); toggleKids(); setPerson('x')");
  assert.equal(text(app, 'f-more-summary'), 'Any year, rated 8+, x, Kids Mode on');
  app.run('resetMoreFilters()');
  assert.equal(text(app, 'f-more-summary'), 'Any year, any rating');
  assert.equal(shown(app), 'Alien');
});

test('the start button says so when nothing matches', () => {
  const app = openApp();
  app.run("setMinRating('8')");
  assert.equal(app.run("document.getElementById('start-btn').disabled"), true);
  assert.equal(text(app, 'start-btn'), 'Try fewer filters');
});

test('guests see what the host picked, without controls', () => {
  const app = openApp();
  app.run(`
    S.code = '1234'; S.role = 'member'; S.members = { dan: { name: 'Daniel', role: 'host' } };
    receiveFilters({ streamers: [8, 1796], genres: ['Drama'], newest: true, yearFrom: 2025, region: 'AU' });
    syncFilters();
  `);
  const summary = app.run("document.getElementById('filters-summary').innerHTML");
  for (const value of ['Netflix', 'Drama', '2025 to 2027, newest first']) assert.ok(summary.includes(value), value);
  assert.equal(app.run("document.getElementById('filters-host').style.display"), 'none');
  assert.equal(app.run("document.getElementById('start-btn').style.display"), 'none');
});
