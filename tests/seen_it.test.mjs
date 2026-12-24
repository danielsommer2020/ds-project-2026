import assert from 'node:assert/strict';
import test from 'node:test';

import { loadApp } from './load_app.mjs';

const film = (title, genre = 'Drama') => [title, 1995, genre, 8, '', '', '', '', 100, '', {}, {}, 5000];
const movies = [film('Heat'), film('Mr. Bean', 'Comedy'), film('Up'), film('Jaws')];

function openApp({ database = {}, mode = 'couples' } = {}) {
  const app = loadApp({ movies, database });
  app.run(`
    var writes = [], popups = [];
    fbPatch = async (path, data) => { writes.push([path, JSON.parse(JSON.stringify(data))]); };
    showMatchPopup = (key) => popups.push(key);
    S.mode = '${mode}'; S.code = '1234'; S.role = 'host';
    S.members = { me: { name: 'Dan', role: 'host' }, kate: { name: 'Kate', role: 'member' } };
    buildQueue(['Heat', 'Mr. Bean', 'Up', 'Jaws']);
  `);
  const json = (code) => JSON.parse(app.run(`JSON.stringify(${code})`));
  return { ...app, json };
}

test('Seen it moves on, is remembered for good, and never makes a match', () => {
  const app = openApp();
  app.run("S.allSwipes = { kate: { Heat: 'right' } }; doSwipe('seen')");
  assert.equal(app.run('S.myIdx'), 1);
  assert.deepEqual(app.json('popups'), []);
  assert.deepEqual(app.json('writes').slice(0, 2), [
    ['/users/me/seen/movies', { Heat: true }],
    ['/sessions/1234/swipes/me', { Heat: 'seen' }],
  ]);
});

test('Undo takes Seen it back', () => {
  const app = openApp();
  app.run("doSwipe('seen'); undoSwipe()");
  assert.equal(app.run('S.myIdx'), 0);
  assert.deepEqual(app.json('S.mySwipes'), {});
  assert.deepEqual(app.json('writes.at(-1)'), ['/users/me/seen/movies', { Heat: null }]);
});

test('a title someone has seen is not picked again, alone or together', async () => {
  const seen = { '/users/me/seen/movies': { Heat: true } };
  for (const setup of ['', "S.soloMode = true; S.code = ''"]) {
    const app = openApp({ database: seen });
    app.run(setup);
    const picks = JSON.parse(await app.run('loadHistory().then((history) => JSON.stringify(pickTitles(history)))'));
    assert.deepEqual(picks.sort(), ['Jaws', 'Mr. Bean', 'Up']);
  }
  const partner = openApp().json("pickTitles({ me: {}, kate: { Up: 'seen' } })");
  assert.deepEqual(partner.sort(), ['Heat', 'Jaws', 'Mr. Bean']);
});

test('Seen it does not change what the app thinks I like', () => {
  const app = openApp();
  const score = (swipes) => app.run(`tasteOf(${JSON.stringify(swipes)})(MOVIES[1])`);
  assert.equal(score({ Heat: 'right', 'Mr. Bean': 'seen' }), score({ Heat: 'right' }));
  assert.ok(score({ Heat: 'right', 'Mr. Bean': 'left' }) < score({ Heat: 'right' }));
});
