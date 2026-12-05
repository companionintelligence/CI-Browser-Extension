#!/usr/bin/env bash
# Builds the Firefox package from the source archive the way Firefox Add-ons
# review does, without credentials, and fails unless the result is identical to
# the package that was built.
#
#   rebuild-from-sources.sh <amo-sources.zip> <firefox.zip>
#
# Needs Node.js with Corepack, unzip and diff. Dependencies that need an account
# to download come from the archive, the rest from the public npm registry.
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "usage: rebuild-from-sources.sh <amo-sources.zip> <firefox.zip>" >&2
  exit 2
fi

absolute() {
  printf '%s/%s' "$(cd "$(dirname "$1")" && pwd)" "$(basename "$1")"
}

sources=$(absolute "$1")
package=$(absolute "$2")
work=$(mktemp -d "${TMPDIR:-/tmp}/rebuild.XXXXXX")
trap 'rm -rf "$work"' EXIT

unzip -q "$sources" -d "$work/sources"
unzip -q "$package" -d "$work/packaged"

# A reviewer has no tokens, and takes build settings from the archive only.
unset NODE_AUTH_TOKEN YARN_NPM_AUTH_TOKEN WXT_SENTRY_DSN

cd "$work/sources"
yarn install --immutable
yarn build:firefox

if ! diff -r "$work/packaged" .output/firefox-mv2; then
  echo "::error::The Firefox package rebuilt from the source archive differs from the built package; review needs them to match."
  exit 1
fi

echo "Rebuilt the Firefox package from the source archive: identical."
