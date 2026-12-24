import js from '@eslint/js';
import globals from 'globals';

const SCRIPT = /<script(?<attrs>[^>]*)>(?<code>[\s\S]*?)<\/script>/g;
const HANDLER = /\bon[a-z]+=(?<quote>["'])(?<code>.*?)\k<quote>/g;
const CALL = /\b[A-Za-z_$][\w$]*(?=\()/g;

// Lints the inline scripts of an HTML file. Blank lines keep the reported line
// numbers true, and functions called from onclick-style attributes count as used.
const inlineScripts = {
  meta: { name: 'inline-scripts', version: '1.0.0' },
  preprocess(html) {
    const called = new Set(
      [...html.matchAll(HANDLER)].flatMap(({ groups }) => groups.code.match(CALL) ?? []),
    );
    return [...html.matchAll(SCRIPT)].map(({ index, groups }, i) => {
      const linesBefore = html.slice(0, index).split('\n').length - 1;
      const isModule = groups.attrs.includes('type="module"');
      return {
        filename: `${i}.${isModule ? 'mjs' : 'js'}`,
        text: `/* exported ${[...called].join(', ')} */${'\n'.repeat(linesBefore)}${groups.code}`,
      };
    });
  },
  postprocess: (messages) => messages.flat(),
};

export default [
  { files: ['**/*.html'], processor: inlineScripts },
  {
    files: ['**/*.html/*.js', '**/*.html/*.mjs'],
    ...js.configs.recommended,
  },
  {
    files: ['**/*.html/*.js', '**/*.html/*.mjs'],
    languageOptions: { globals: globals.browser },
    rules: {
      'no-console': ['error', { allow: ['warn'] }],
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-unused-vars': ['error', { caughtErrors: 'none' }],
    },
  },
  { files: ['**/*.html/*.js'], languageOptions: { sourceType: 'script' } },
  {
    files: ['functions/*.js', 'sw.js'],
    ...js.configs.recommended,
    languageOptions: { globals: globals.serviceworker },
  },
];
