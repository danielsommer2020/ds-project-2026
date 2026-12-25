import assert from 'node:assert/strict';
import test from 'node:test';

import { loadApp } from './load_app.mjs';

const ANDROID = 'Mozilla/5.0 (Linux; Android 15)';
const film = (title, genre = 'Drama') => [title, 1995, genre, 8, 'Michael Mann', 'Al Pacino', '', '', 100, '', {}, {}, 5000];
const movies = [film('Heat'), film('Ali'), film('Up', 'Family')];
const shows = [film('The Wire')];

// A phone with a working history: back() is the button, and closed is true once there was nothing left to go back to
function openPhone({ agent = ANDROID, stored = {}, database = {} } = {}) {
  let popstate;
  const entries = [null];
  let at = 0;
  const phone = { closed: false };
  const arrive = () => popstate({ state: entries[at] });
  const history = {
    get state() { return entries[at]; },
    pushState(state) { entries.length = ++at; entries.push(state); },
    replaceState() {},
    go(by) { at += by; arrive(); },
  }; // fmt: skip
  const timers = [];
  const app = loadApp({
    movies,
    shows,
    database,
    globals: {
      history,
      navigator: { userAgent: agent },
      addEventListener: (name, listener) => { if (name === 'popstate') popstate = listener; },
      setTimeout: (work, ms) => timers.push([work, ms]),
      localStorage: { getItem: (key) => stored[key] ?? null, setItem: (key, value) => { stored[key] = value; } },
    },
  });
  app.run("var said = []; toast = (message) => said.push(message); S.screen = 's-auth'; go('s-home')");
  phone.back = () => {
    if (at === 0) phone.closed = true;
    else { at--; arrive(); }
    return phone.where();
  };
  phone.where = () => app.run("S.screen + (_currentMatch ? ' ' + _currentMatch[0] : '')");
  phone.wait = (ms) => timers.filter((timer) => timer[1] === ms).forEach(([work]) => work());
  return Object.assign(phone, { stored, run: app.run });
}

test('Back retraces every step, reopening the title an actor was opened from', () => {
  const phone = openPhone();
  phone.run("go('s-discover'); openDiscoverGenre('Drama'); showMatchPopup('Heat'); openPerson('Al Pacino', 'actor')");
  phone.run("showMatchPopup('Ali'); openRecommendations('Ali')");
  const steps = ['s-person Ali', 's-person', 's-recommendations Heat', 's-recommendations', 's-discover', 's-home'];
  for (const step of steps) assert.equal(phone.back(), step);
  assert.equal(phone.run("document.getElementById('rec-title').textContent"), 'Drama');
  assert.equal(phone.closed, false);
});

test('Back from any tab goes home, and only Matches opened from a list shows a Back button', () => {
  const phone = openPhone();
  phone.run("go('s-discover'); go('s-profile'); go('s-matches')");
  assert.equal(phone.back(), 's-home');
  phone.run("startSolo(); buildQueue(['Heat', 'Ali']); go('s-swipe'); go('s-matches')");
  assert.equal(phone.back(), 's-swipe');
  phone.run("go('s-matches'); go('s-discover')");
  assert.equal(phone.back(), 's-home');
});

test('at home, Android asks first and closes on the second press', () => {
  const phone = openPhone();
  phone.back();
  assert.deepEqual([phone.closed, phone.run('said.at(-1)')], [false, 'Press back again to close']);
  phone.back();
  assert.equal(phone.closed, true);
});

test('waiting after the first press asks again next time', () => {
  const phone = openPhone();
  phone.back();
  phone.wait(2500);
  phone.back();
  assert.equal(phone.closed, false);
});

test('an iPhone cannot be closed with Back, so home does not ask', () => {
  const phone = openPhone({ agent: 'iPhone' });
  phone.run("go('s-discover')");
  assert.equal(phone.back(), 's-home');
  phone.back();
  assert.deepEqual([phone.closed, phone.run('said.length')], [true, 0]);
});

test('from the swipe screen Back goes to Filters and then home, however I got there', () => {
  const phone = openPhone();
  phone.run("startSolo(); buildQueue(['Heat', 'Ali']); go('s-swipe'); go('s-matches'); openPerson('Al Pacino', 'actor'); go('s-swipe')");
  assert.deepEqual([phone.back(), phone.back()], ['s-filters', 's-home']);
  assert.equal(phone.closed, false);
});

test('opening Filters by hand and pressing Back returns to the card, without unapplied changes', () => {
  const phone = openPhone();
  phone.run("startSolo(); buildQueue(['Heat', 'Ali']); go('s-swipe'); go('s-filters'); S.filters.genres = ['Family']");
  assert.equal(phone.back(), 's-swipe');
  assert.equal(phone.run('S.filters.genres.length'), 0);
});

test("looking at TV history does not mix up tonight's movies", () => {
  const phone = openPhone();
  phone.run("startSolo(); buildQueue(['Heat', 'Ali']); go('s-swipe'); go('s-matches'); go('s-history-list')");
  phone.run("openHistory('x', { mode: 'couples', contentType: 'tv', matches: ['The Wire'], mySwipes: {} })");
  assert.equal(phone.run('S.contentType'), 'tv');
  phone.back();
  assert.equal(phone.back(), 's-matches');
  phone.run("S.contentType = 'tv'; go('s-swipe')");
  assert.equal(phone.run('titleKey(getActiveContent()[S.queue[S.myIdx]])'), 'Heat');
});

test('an unfinished solo list waits on the home screen and carries on at the same card', () => {
  const first = openPhone();
  first.run("startSolo(); S.filters.genres = ['Drama']; buildQueue(['Heat', 'Ali']); go('s-swipe'); doSwipe('right'); renderSwipe(); go('s-home')");
  const later = openPhone({ stored: first.stored });
  assert.match(later.run("document.getElementById('home-people').innerHTML"), /Just me<\/strong><small>Carry on: 1 left/);
  later.run("pickWith({ dataset: { who: 'me' } })");
  assert.deepEqual([later.where(), later.run('S.myIdx'), later.run('S.mySwipes.Heat')], ['s-swipe', 1, 'right']);
  assert.equal(later.run('S.filters.genres[0]'), 'Drama');
  later.run("doSwipe('left'); renderSwipe()");
  assert.equal(later.run('openSoloList()'), null);
});

test('ending a solo list takes it off the home screen, and nobody else sees it', async () => {
  const phone = openPhone();
  phone.run("startSolo(); buildQueue(['Heat', 'Ali']); go('s-swipe')");
  assert.equal(phone.run("AUTH.uid = 'kate'; openSoloList()"), null);
  await phone.run("AUTH.uid = 'me'; leaveSession()");
  assert.equal(phone.run('openSoloList()'), null);
});
