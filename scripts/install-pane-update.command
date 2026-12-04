#!/bin/zsh
# Put a freshly built Pane into /Applications/Pane.app.
#
# Run this from Terminal.app or by double-clicking it in Finder, NOT from a
# chat inside Pane: it quits Pane, and quitting Pane stops every agent in it.
#
# Only the app's code bundle (app.asar) is replaced. The app itself, its
# permissions, your chats, logins and settings are left as they are. The old
# bundle is kept next to it so one command puts it back.
set -e

ROOT="${0:A:h:h}"
NEW="$ROOT/release-rex/mac-arm64/Pane.app/Contents/Resources/app.asar"
[ -f "$NEW" ] || NEW="$ROOT/release-polish/mac-arm64/Pane.app/Contents/Resources/app.asar"
APP="/Applications/Pane.app"
LIVE="$APP/Contents/Resources/app.asar"
BACKUP="$APP/Contents/Resources/app.asar.before-$(date +%Y%m%d-%H%M%S)"

[ -f "$NEW" ] || { echo "No new build at $NEW. Build it first."; exit 1; }
[ -f "$LIVE" ] || { echo "Pane is not installed at $APP."; exit 1; }
if [ -n "$OPENUI_SESSION_ID" ]; then
  echo "This is running inside a Pane chat. Open Terminal.app and run it there:"
  echo "  $0"
  exit 1
fi

echo "Quitting Pane (this stops any agents still running in it)…"
osascript -e 'quit app "Pane"' 2>/dev/null || true
for i in {1..40}; do pgrep -f "$APP/Contents/MacOS/" >/dev/null || break; sleep 0.5; done
if pgrep -f "$APP/Contents/MacOS/" >/dev/null; then
  echo "Pane is still open. Answer its quit question, then run this again."
  exit 1
fi

cp "$LIVE" "$BACKUP"
cp "$NEW" "$LIVE"
echo "Installed. Previous version kept at:"
echo "  $BACKUP"
echo "To go back:  cp \"$BACKUP\" \"$LIVE\""
open "$APP"
