import assert from 'node:assert/strict';
import test from 'node:test';

import { loadApp } from './load_app.mjs';

const text = (app, id) => app.run(`document.getElementById('${id}').textContent`);

function openFilters(state) {
  const movies = ['Heat', 'Alien'].map((title) => [title, 1995, 'Drama', 8, '', '', '', '', 100, '', {}, {}]);
  const app = loadApp({ movies });
  app.run(`var ended = 0; leaveSession = () => ended++; ${state}; syncFilters()`);
  return app;
}

const shown = (app, id) => app.run(`document.getElementById('${id}').style.display`) !== 'none';

test('while swiping, Filters offers a way back to the same card', () => {
  const app = openFilters("S.code = '1234'; S.role = 'member'; buildQueue(MOVIES.map(titleKey)); S.myIdx = 1");
  assert.equal(shown(app, 'filters-nav'), true);
  assert.equal(shown(app, 'filters-close-btn'), false);
  app.run("go('s-swipe')");
  assert.equal(app.run('S.screen'), 's-swipe');
  assert.equal(app.run('S.myIdx'), 1);
  assert.equal(app.run('ended'), 0);
});

test('ending a session asks first', () => {
  const app = openFilters("S.code = '1234'; S.role = 'host'");
  assert.equal(shown(app, 'filters-nav'), false);
  assert.equal(shown(app, 'filters-close-btn'), true);
  app.run('confirmEndSession()');
  assert.equal(app.run('ended'), 0);
  assert.equal(text(app, 'delete-sheet-title'), 'End this session?');
  assert.equal(text(app, 'delete-sheet-confirm'), 'End Session');
  app.run("document.getElementById('delete-sheet-confirm').onclick()");
  assert.equal(app.run('ended'), 1);
});

test('leaving solo mode before swiping has nothing to confirm', () => {
  const app = openFilters('S.soloMode = true');
  app.run('confirmEndSession()');
  assert.equal(app.run('ended'), 1);
});

test('deleting history still says Delete after an end-session prompt', () => {
  const app = openFilters("S.code = '1234'");
  app.run("confirmEndSession(); showDeleteSheet('Delete Kate?', '', () => {})");
  assert.equal(text(app, 'delete-sheet-confirm'), '🗑 Delete');
});
