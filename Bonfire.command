#!/bin/sh
set -eu
here=$(CDPATH='' cd -- "$(dirname "$0")" && pwd)
bundled="$here/dist/Bonfire.app/Contents/Helpers/node"
if [ -x "$bundled" ]; then
  exec "$bundled" "$here/bonfire.mjs" "$@"
fi
exec node "$here/bonfire.mjs" "$@"
