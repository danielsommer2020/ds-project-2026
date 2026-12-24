#!/usr/bin/env bash
# Runs every project check. First-time setup, from the repo root:
#   python3 -m venv .venv && .venv/bin/pip install -r tools/requirements.txt
#   npm ci --prefix tools --ignore-scripts
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -d .venv ]; then
  export PATH="$PWD/.venv/bin:$PATH"
fi

ruff check --config tools/pyproject.toml .
ruff format --check --config tools/pyproject.toml tests
mypy --config-file tools/pyproject.toml ./*.py tests
pytest -c tools/pyproject.toml --rootdir . tests
node --test tests/*.test.mjs
tools/node_modules/.bin/eslint -c tools/eslint.config.mjs \
  --suppressions-location tools/eslint-suppressions.json index.html functions sw.js
pip-audit -r tools/requirements.txt
npm audit --prefix tools
