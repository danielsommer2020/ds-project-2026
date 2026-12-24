import assert from 'node:assert/strict';
import test from 'node:test';

import { loadApp } from './load_app.mjs';

const film = (title, genre) => [title, 2001, genre, 8.5, 'Same Director', '', '', '', 100, '', {}, {}, 5000];
const movies = [film('Spirited Away', 'Anime'), film('Heat', 'Drama'), film('Up', 'Animation')];

function shown(filters) {
  const app = loadApp({ movies });
  app.run(`Object.assign(S.filters, ${JSON.stringify(filters)})`);
  return [...app.run('getFilteredMovies().map((m) => m[0])')];
}

test('anime only comes up for people who choose it', () => {
  assert.deepEqual(shown({}), ['Heat', 'Up']);
  assert.deepEqual(shown({ genres: ['Animation'] }), ['Up']);
  assert.deepEqual(shown({ person: 'Same Director' }), ['Heat', 'Up']);
  assert.deepEqual(shown({ genres: ['Anime'] }), ['Spirited Away']);
  assert.deepEqual(shown({ genres: ['Anime', 'Drama'] }), ['Spirited Away', 'Heat']);
});

test('anime is offered as a category of its own', () => {
  assert.ok(loadApp({ movies }).run('getGenres()').includes('Anime'));
});

test('swiping just one person’s titles includes their anime, as the button promises', () => {
  const app = loadApp({ movies });
  app.run("openPerson('Same Director', 'director'); swipeWithPerson()");
  assert.equal(app.run('getFilteredMovies().length'), 3);
});
