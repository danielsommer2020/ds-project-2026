import assert from 'node:assert/strict';
import test from 'node:test';

import { loadApp } from './load_app.mjs';

const row = (title) => [title, 1995, 'Drama', 8, '', '', '', '', 100, '', {}, {}];

function openSolo(type) {
  const app = loadApp({ movies: [row('Heat')], shows: [row('Lost')] });
  app.run(`toast = () => {}; S.contentType = '${type}'; pickWith({ dataset: { who: 'me' } })`);
  return app;
}

test('solo mode swipes the kind of title that was picked, without a session', () => {
  for (const [type, title] of [['movies', 'Heat'], ['tv', 'Lost']]) {
    const app = openSolo(type);
    assert.equal(app.run('S.soloMode'), true);
    assert.equal(app.run('S.code'), '');
    assert.equal(app.run('getFilteredMovies()[0][0]'), title);
  }
});

test('a genre session started after solo mode is for two people', async () => {
  const app = openSolo('movies');
  app.run('var created; _fbDb.set = async (path, session) => { if (path.startsWith("/sessions/")) created = session; return true; }');
  await app.run("startGenreSession('Drama', 'movies')");
  assert.equal(app.run('created.mode'), 'couples');
});
