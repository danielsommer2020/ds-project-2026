import assert from 'node:assert/strict';
import test from 'node:test';

import { loadApp } from './load_app.mjs';

const titles = ['Mr. Bean', 'Face/Off', '[REC]', '$9.99', '#Alive', '100% Wolf', 'Heat'];
const movies = titles.map((title) => [title, 1997, 'Action', 8, '', '', '', '', 100, '', {}, {}]);

const everyKey = (data) =>
  data && typeof data === 'object'
    ? Object.entries(data).flatMap(([key, value]) => [...(Array.isArray(data) ? [] : [key]), ...everyKey(value)])
    : [];

// A database that refuses a write holding a key Firebase refuses, as the real one does.
function openApp() {
  const app = loadApp({ movies });
  const database = {};
  const put = (path, data) => {
    const refused = everyKey(data).find((key) => /[.#$/[\]]/.test(key));
    if (refused) throw new Error(`invalid key ${refused}`);
    database[path] = { ...database[path], ...JSON.parse(JSON.stringify(data)) };
  };
  app.run('(db) => { _fbDb = db; }')({
    get: async (path) => structuredClone(database[path] ?? null),
    set: async (path, data) => put(path, data),
    update: async (path, data) => put(path, data),
    listen: (path, callback) => callback(structuredClone(database[path])),
  });
  return { app, database };
}

test('every title can be saved and read back under its own name', async () => {
  const { app } = openApp();
  const swipes = Object.fromEntries(titles.map((title) => [title, 'right']));
  await app.run(`fbPatch('/sessions/1234/swipes/me', ${JSON.stringify(swipes)})`);
  assert.deepEqual({ ...(await app.run("fbGet('/sessions/1234/swipes/me')")) }, swipes);
  app.run("fbListen('/sessions/1234/swipes/me', (data) => { heard = JSON.stringify(data); }); var heard");
  assert.deepEqual(JSON.parse(app.run('heard')), swipes);
});

test('swiping past one of those titles does not stop the history saving', async () => {
  const { app, database } = openApp();
  app.run("S.code = '1234'; S.mode = 'couples'; S.partnerName = 'Kate'; S.matches = ['Heat']");
  app.run("S.mySwipes = { Heat: 'right', 'Mr. Bean': 'left' }");
  await app.run('savePairingData()');
  assert.deepEqual(database['/pairings/me/1234']?.matches, ['Heat']);
});

test('both people liking one of those titles is a match', async () => {
  const { app } = openApp();
  await app.run("fbPatch('/sessions/1234/swipes/kate', { 'Face/Off': 'right' })");
  app.run(`
    var popups = []; showMatchPopup = (title) => popups.push(title);
    S.code = '1234'; S.mode = 'couples'; S.members = { me: {}, kate: {} }; S.queue = [1];
  `);
  app.run("fbListen('/sessions/1234/swipes/kate', (kate) => { S.allSwipes = { kate }; }); doSwipe('right')");
  assert.deepEqual([...app.run('popups')], ['Face/Off']);
});
