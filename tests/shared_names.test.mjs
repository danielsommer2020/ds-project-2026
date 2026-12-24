import assert from 'node:assert/strict';
import test from 'node:test';

import { loadApp } from './load_app.mjs';

const film = (title, year, director) => [title, year, 'Western', 8, director, '', '', '', 100, '', {}, {}];
const movies = [film('True Grit', 2010, 'Coen'), film('Rio Bravo', 1959, 'Hawks'), film('True Grit', 1969, 'Hathaway')];
const shows = [2003, 1978, 2004].map((year) => ['Battlestar Galactica', year, 'Sci-Fi', 8, '', '', '', '', 45, '', {}, 1, '', {}, year]);

// My phone in a couples session, with the given film on top and Kate's swipes already in.
function openSession(card, kate) {
  const app = loadApp({ movies, shows });
  app.run(`
    var popups = [], written = [];
    showMatchPopup = (key) => popups.push(key);
    fbPatch = async (path, data) => { written.push({ path, data }); };
    S.code = '1234'; S.mode = 'couples'; S.members = { me: {}, kate: {} };
    S.queue = [${card}]; S.allSwipes = { kate: ${JSON.stringify(kate)} };
  `);
  return app;
}
const popups = (app) => [...app.run('popups')];

test('liking different films with the same name is not a match', () => {
  const app = openSession(2, { 'True Grit': 'right' });
  app.run("doSwipe('right')");
  assert.deepEqual(popups(app), []);
  assert.equal(app.run("written.find((w) => w.path.includes('/swipes/')).data['True Grit (1969)']"), 'right');
});

test('liking the same one of them is a match and shows that film', () => {
  const app = openSession(2, { 'True Grit (1969)': 'right' });
  app.run("doSwipe('right')");
  assert.deepEqual(popups(app), ['True Grit (1969)']);
  assert.equal(app.run('findTitle(popups[0])[4]'), 'Hathaway');
});

test('a swipe saved before the split still belongs to the first film, and the other one comes up', () => {
  const app = loadApp({ movies });
  app.run("S.mySwipes = { 'True Grit': 'right' }; buildQueue(MOVIES.map(titleKey))");
  assert.equal(app.run("findTitle('True Grit')[1]"), 2010);
  assert.equal(app.run('S.queue[0]'), 0);
  assert.equal(app.run('S.myIdx'), 1);
  assert.ok(app.run('S.queue.slice(S.myIdx)').includes(2));
});

test('star ratings are kept apart', async () => {
  const app = loadApp({ movies });
  app.run('var rated = []; fbSet = async (path) => { rated.push(path); }');
  await app.run('Promise.all([MOVIES[0], MOVIES[2]].map((m) => saveRating(titleKey(m), 4)))');
  assert.equal(new Set(app.run('rated')).size, 2);
});

test('three shows with one name each have their own', () => {
  const app = loadApp({ shows });
  app.run("S.contentType = 'tv'");
  const keys = [...app.run('TV_SHOWS.map(titleKey)')];
  assert.deepEqual(keys, ['Battlestar Galactica', 'Battlestar Galactica (1978)', 'Battlestar Galactica (2004)']);
  assert.deepEqual([...app.run('TV_SHOWS.map((s) => findTitle(titleKey(s))[1])')], [2003, 1978, 2004]);
});
