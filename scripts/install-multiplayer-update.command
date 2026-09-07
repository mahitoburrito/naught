#!/bin/zsh
set -euo pipefail
script_dir=${0:A:h}
fresh="$script_dir/../release-current-next/mac-arm64/OpenUI.app"
live="/Applications/OpenUI.app"
if [[ ! -d "$fresh" ]]; then
  print 'The staged OpenUI update is missing. Build it before installing.'
  exit 1
fi
if /usr/bin/pgrep -f '^/Applications/OpenUI.app/Contents/MacOS/OpenUI($| )' >/dev/null; then
  print 'Quit OpenUI first. Quitting stops its live agents. Then run this file again.'
  exit 1
fi
stamp=$(date +%Y%m%d-%H%M%S)
backup="/Applications/OpenUI.backup-multiplayer-$stamp.app"
staged="/Applications/.OpenUI-multiplayer-stage-$stamp.app"
/usr/bin/ditto "$fresh" "$staged"
[[ ! -e "$live" ]] || /bin/mv "$live" "$backup"
if ! /bin/mv "$staged" "$live"; then
  [[ ! -e "$backup" ]] || /bin/mv "$backup" "$live"
  print 'Install failed. The previous app was restored.'
  exit 1
fi
/usr/bin/open "$live"
print "OpenUI updated. The old app is saved at $backup"
