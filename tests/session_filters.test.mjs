import assert from 'node:assert/strict';
import test from 'node:test';

import { loadApp } from './load_app.mjs';

const movie = (title, genre) => [title, 1995, genre, 8, '', '', '', '', 100, '', {}, {}];
const show = (title, genre) => [title, 2008, genre, 8, '', '', '', '', 45, '', {}, 2, 'Ended', {}];

const movies = [movie('Alien', 'Horror'), movie('Heat', 'Thriller')];
const shows = [show('Lost', 'Drama'), show('Dark', 'Thriller')];

function titlesInNewTvSession(genre) {
  const app = loadApp({ movies, shows });
  app.run(`S.contentType = 'movies'; S.filters.genres = ['${genre}']; selectContent('tv')`);
  return app.run('getFilteredMovies().map((title) => title[0]).join()');
}

test('a movie-only genre does not hide every show in a new TV session', () => {
  assert.equal(titlesInNewTvSession('Horror'), 'Lost,Dark');
});

test('a genre TV also has carries over to a new TV session', () => {
  assert.equal(titlesInNewTvSession('Thriller'), 'Dark');
});
