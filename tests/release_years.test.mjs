import assert from 'node:assert/strict';
import test from 'node:test';

import { loadApp } from './load_app.mjs';

const years = [1955, 1961, 1979, 1999, 2024, 2025, 2026, 2027];
const movies = [...years, ...years].map((year, i) => [`${year} ${i}`, year, 'Drama', 8, '', '', '', '', 100, '', {}, {}]);
const yearsShown = (app) => [...new Set(app.run('getFilteredMovies().map((m) => m[1])'))].join();

test('by default every title from 1961 to 2027 can come up', () => {
  assert.equal(yearsShown(loadApp({ movies })), '1961,1979,1999,2024,2025,2026,2027');
});

test('New Releases deals 2025 onwards, newest year first, for everyone in the session', () => {
  const app = loadApp({ movies });
  app.run('setNewest(true); buildQueue(7)');
  const deck = app.run('S.queue.map((i) => MOVIES[i][1]).join()');
  assert.equal(deck, '2027,2027,2026,2026,2025,2025');
  const guest = loadApp({ movies });
  guest.run(`receiveFilters(${app.run('JSON.stringify(sessionFilters())')}); buildQueue(7)`);
  assert.equal(guest.run('S.queue.join()'), app.run('S.queue.join()'));
});

test('switching New Releases off brings every year back', () => {
  const app = loadApp({ movies });
  app.run('setNewest(true); setNewest(false)');
  assert.equal(yearsShown(app), '1961,1979,1999,2024,2025,2026,2027');
});

test('picking years by hand switches New Releases off', () => {
  const app = loadApp({ movies });
  app.run(`
    setNewest(true);
    document.getElementById('yr-from').value = '1999';
    document.getElementById('yr-to').value = '2026';
    setYears(document.getElementById('yr-from'));
  `);
  assert.equal(app.run('S.filters.newest'), false);
  assert.equal(yearsShown(app), '1999,2024,2025,2026');
});
