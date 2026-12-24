import assert from 'node:assert/strict';
import test from 'node:test';

import { loadApp } from './load_app.mjs';

const HOUR = 60 * 60 * 1000;
const film = (n, streaming = {}) => [`Film ${n}`, 2000, 'Drama', 8, '', '', '', '', 100, '', streaming, {}];

function openDeck(size) {
  const app = loadApp({ movies: Array.from({ length: size }, (_, n) => film(n)) });
  app.run("S.soloMode = true; S.soloKey = 'solo_1'; S.queue = MOVIES.map((_, n) => n); renderSwipe()");
  return app;
}
const label = (app) => app.run("document.getElementById('sw-progress').textContent");
const swipe = (app, times) => app.run(`for (let n = 0; n < ${times}; n++) doSwipe('left'); renderSwipe()`);

test('progress counts to twenty, then keeps counting without a goal', () => {
  const app = openDeck(50);
  assert.equal(label(app), '0 of 20 tonight');
  swipe(app, 8);
  assert.equal(label(app), '8 of 20 tonight');
  assert.equal(app.run("document.getElementById('sw-bar').style.width"), '40%');
  app.run('undoSwipe()');
  assert.equal(label(app), '7 of 20 tonight');
  swipe(app, 16);
  assert.equal(label(app), '23 swiped tonight');
});

test('a short deck has a goal that can be reached', () => {
  const app = openDeck(13);
  swipe(app, 13);
  assert.equal(label(app), '13 of 13 tonight');
});

test('the count starts over in another session and after a long break', () => {
  const app = openDeck(50);
  swipe(app, 5);
  app.run(`S.tonight.at -= ${5 * HOUR}; renderSwipe()`);
  assert.equal(label(app), '5 of 20 tonight');
  app.run(`S.tonight.at -= ${2 * HOUR}; renderSwipe()`);
  assert.equal(label(app), '0 of 20 tonight');
  swipe(app, 5);
  app.run("S.soloKey = 'solo_2'; renderSwipe()");
  assert.equal(label(app), '0 of 20 tonight');
});

test('the card lists each service once, with mine first', () => {
  const app = loadApp({ movies: [film(1, { AU: [8, 1796, 21, 337, 385, 99999] }), film(2)] });
  app.run('S.myServices = [385]');
  assert.deepEqual([...app.run('servicesOn(MOVIES[0]).map((p) => p.name)')], ['Binge', 'Netflix', 'Stan', 'Disney+']);
  assert.match(app.run('cardServices(MOVIES[0])'), /alt="Binge".*<b>\+1<\/b>$/s);
  assert.equal(app.run('cardServices(MOVIES[1])'), '');
});
