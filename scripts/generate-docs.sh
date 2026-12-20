#!/usr/bin/env bash
# Generate the JSDoc HTML API documentation into docs/api/.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

if [[ ! -x node_modules/.bin/jsdoc ]]; then
    echo "error: JSDoc is not installed." >&2
    echo "Run 'npm install' in $repo_root first." >&2
    exit 1
fi

exec node_modules/.bin/jsdoc -c jsdoc.json
