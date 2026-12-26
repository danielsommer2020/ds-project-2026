import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const appCode = page.match(/<script>([\s\S]*?)<\/script>/)[1];

function fakeElement() {
  return {
    innerHTML: '',
    textContent: '',
    value: '',
    style: {},
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener() {},
    appendChild() {},
    replaceChildren() {},
    insertAdjacentHTML() {},
    removeAttribute() {},
    focus() {},
    attributes: {},
    setAttribute(name, value) {
      this.attributes[name] = String(value);
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    getContext: () => ({ clearRect() {} }),
  };
}

// Runs the app's real script against a stand-in page and records the HTML it writes.
export function loadApp({ database = {}, movies = [], shows = [], globals = {} } = {}) {
  const stored = structuredClone(database);
  const byId = new Map();
  const created = [];
  const app = vm.createContext({
    addEventListener() {},
    AbortSignal,
    URL,
    URLSearchParams,
    crypto,
    location: { href: 'https://moviematch.example/', search: '', pathname: '/' },
    history: { state: null, pushState() {}, replaceState() {}, go() {} },
    navigator: { userAgent: '' },
    clearTimeout() {},
    setTimeout() {},
    requestAnimationFrame() {},
    fetch: () => new Promise(() => {}),
    document: {
      addEventListener() {},
      createElement() {
        created.push(fakeElement());
        return created.at(-1);
      },
      getElementById(id) {
        if (!byId.has(id)) byId.set(id, fakeElement());
        return byId.get(id);
      },
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    _fbDb: {
      get: async (path) => structuredClone(stored[path] ?? null),
      set: async () => true,
      // Joining a session is the one change that later reads have to see
      update: async (path, data) => {
        const [, uid] = Object.keys(data)[0].match(/^users\/(.+)/) ?? [];
        if (uid) stored[path].users[uid] = data[`users/${uid}`];
        return true;
      },
    },
    ...globals,
  });
  app.window = app;
  vm.runInContext(appCode, app);
  app.testMovies = movies;
  app.testShows = shows;
  vm.runInContext('MOVIES.push(...testMovies); TV_SHOWS.push(...testShows); nameTitles()', app);
  vm.runInContext("AUTH = { uid: 'me', email: 'me@example.com' }", app);
  return {
    run: (code) => vm.runInContext(code, app),
    html: () => [...byId.values(), ...created].map((element) => element.innerHTML).join('\n'),
  };
}
