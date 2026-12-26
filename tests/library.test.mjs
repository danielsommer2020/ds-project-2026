import assert from 'node:assert/strict';
import test from 'node:test';

import { loadApp } from './load_app.mjs';

const GITHUB = 'https://raw.githubusercontent.com/danielsommer2020/ds-project-2026/main/';
const page = '<!DOCTYPE html>';
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

// Opens the app with a server that answers each address with the given text, or not at all
async function open(answers) {
  const asked = [];
  const app = loadApp({
    globals: {
      console: { warn() {} },
      fetch: async (address) => {
        asked.push(address);
        if (!(address in answers)) throw new TypeError('Failed to fetch');
        return new Response(answers[address]);
      },
    },
  });
  app.run(`
    var started = false;
    init = initAuth = () => { started = true; };
    document.getElementById('s-loading').lastElementChild = document.getElementById('message');
  `);
  await settle();
  return { asked, started: app.run('started'), titles: app.run('[MOVIES.length, TV_SHOWS.length].join()'), html: app.html() };
}

test('the library comes from the app itself', async () => {
  const { asked, started, titles } = await open({ 'movies.json': '[["Heat"]]', 'tvshows.json': '[["Lost"]]' });
  assert.deepEqual([asked, started, titles], [['movies.json', 'tvshows.json'], true, '1,1']);
});

test('a list that fails to load comes from the copy on GitHub', async () => {
  const { started, titles } = await open({
    'movies.json': page,
    [`${GITHUB}movies.json`]: '[["Heat"]]',
    'tvshows.json': '[["Lost"]]',
  });
  assert.deepEqual([started, titles], [true, '1,1']);
});

test('without its library the app offers to try again instead of showing empty screens', async () => {
  const { started, html } = await open({ 'tvshows.json': '[["Lost"]]' });
  assert.equal(started, false);
  assert.match(html, /didn't load.*Try again/s);
});
