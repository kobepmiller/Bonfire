#!/bin/sh
set -eu
here=$(CDPATH='' cd -- "$(dirname "$0")" && pwd)
exec "$here/../Helpers/node" "$here/bonfire.mjs" "$@"
