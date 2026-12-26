#!/bin/sh
# Puts the launcher's source at launcher/: the commit of https://github.com/Dittobyte/launcher that launcher.pin names. The builds run
# this; locally run it once after a checkout and again when launcher.pin changed. launcher/ is not in git here: change the launcher in
# its own repository, then put the new commit into launcher.pin.
#
#   sh tools/scripts/fetch-launcher.sh
set -eu
cd "$(dirname "$0")/../.."
pin=$(tr -d ' \r\n' < launcher.pin)
case "$pin" in *[!0-9a-f]*|'') echo "launcher.pin is not a commit: $pin" >&2; exit 1 ;; esac
[ ${#pin} -eq 40 ] || { echo "launcher.pin must be the full 40-character commit: $pin" >&2; exit 1; }

list=launcher/.fetched   # line 1: the commit, then every file it put here
if [ -f "$list" ]; then
  [ "$(head -n 1 "$list")" = "$pin" ] && { echo "launcher/ is at $pin"; exit 0; }
elif [ -e launcher/package.json ]; then
  echo "launcher/ holds files this script did not put there: move them away first" >&2
  exit 1
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# to standard output: a Windows curl does not know the shell's /tmp
n=1
until curl -fsSL "https://codeload.github.com/Dittobyte/launcher/tar.gz/$pin" > "$tmp/launcher.tar.gz"; do
  [ $n -lt 4 ] || { echo "could not download the launcher at $pin" >&2; exit 1; }
  sleep $((n * 3)); n=$((n + 1))
done
mkdir "$tmp/src"
# read from stdin: a Windows path in -f looks like a host name to GNU tar
tar -xzf - -C "$tmp/src" --strip-components=1 < "$tmp/launcher.tar.gz"
[ -f "$tmp/src/launcher/package.json" ] || { echo "no launcher/ in $pin" >&2; exit 1; }

# only the files of the last fetch go: node_modules, the build folders and the save editor build stay
if [ -f "$list" ]; then
  tail -n +2 "$list" | while IFS= read -r f; do rm -f "launcher/$f"; done
  rm -f "$list"
fi
mkdir -p launcher
cp -R "$tmp/src/launcher/." launcher/
{ echo "$pin"; (cd "$tmp/src/launcher" && find . -type f | sed 's|^\./||'); } > "$list"
echo "launcher/ is at $pin now"
