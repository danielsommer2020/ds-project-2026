import assert from 'node:assert/strict';
import test from 'node:test';

import { loadApp } from './load_app.mjs';

const day = 24 * 60 * 60 * 1000;

// Codes are handed out in the order given, against sessions that already exist. Like the real database, this one refuses
// to show or replace a session I'm not in, until it has expired.
function openApp({ codes, sessions = {}, offline = false }) {
  const app = loadApp();
  const database = { ...sessions };
  app.run('(codes, set) => { genCode = () => codes.shift(); _fbDb.get = async () => null; _fbDb.set = set; }')(codes, async (path, data) => {
    if (offline) throw new Error('no connection');
    const code = path.split('/').pop();
    if (database[code]?.created > Date.now() - 185 * day) return false;
    database[code] = JSON.parse(JSON.stringify(data));
    return true;
  });
  app.run('var messages = []; toast = (message) => messages.push(message)');
  return { app, database };
}

test('a new session never replaces one that is in use', async () => {
  const inUse = { created: Date.now() - 100 * day, users: { kate: { name: 'Kate' } } };
  const { app, database } = openApp({ codes: ['1111', '2222'], sessions: { 1111: inUse } });
  await app.run("createSession('couples')");
  assert.equal(app.run('S.code'), '2222');
  assert.deepEqual(database[1111], inUse);
  assert.equal(database[2222].users.me.role, 'host');
});

test('a code from a session that expired long ago can be used again', async () => {
  const { app } = openApp({ codes: ['1111'], sessions: { 1111: { created: Date.now() - 200 * day } } });
  await app.run("createSession('couples')");
  assert.equal(app.run('S.code'), '1111');
});

test('a genre session also needs a free code', async () => {
  const { app } = openApp({ codes: ['1111', '2222'], sessions: { 1111: { created: Date.now() } } });
  await app.run("startGenreSession('Drama', 'tv')");
  assert.equal(app.run('S.code'), '2222');
  assert.equal(app.run('S.filters.genres.join()'), 'Drama');
});

test('without a connection the host is told and no session starts', async () => {
  const { app } = openApp({ codes: ['1111'], offline: true });
  await app.run("createSession('couples')");
  assert.equal(app.run('S.code'), '');
  assert.match(app.run('messages.at(-1)'), /connection/);
});
