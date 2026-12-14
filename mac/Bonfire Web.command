#!/bin/sh
set -eu
here=$(CDPATH='' cd -- "$(dirname "$0")" && pwd)
app="$here/Bonfire.app"
if [ ! -d "$app" ]; then app=/Applications/Bonfire.app; fi
exec "$app/Contents/Resources/Bonfire.command" --web "$@"
