#!/bin/sh
# Compare the full probe transcript, ignoring clock values and source line numbers.
set -eu
cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

normalize() {
  sed -E 's|^[0-9/]+ [0-9:]+ ||; s/probe_test.go:[0-9]+:/probe_test.go:/; s/[0-9]+\.[0-9]+s\)?$//; s/\($//; s/[[:space:]]+$//' "$1"
}

status=0
sh check.sh >"$tmp/log" 2>&1 || status=$?
if [ "$status" -ne 1 ]; then
  cat "$tmp/log" >&2
  echo "Unexpected probe exit status: $status" >&2
  exit 1
fi
normalize observed.txt >"$tmp/expected"
sed '/^go: downloading /d' "$tmp/log" >"$tmp/output"
normalize "$tmp/output" >"$tmp/actual"
diff -u "$tmp/expected" "$tmp/actual"
echo 'Histrio observations reproduced: 1 control passed, 5 expected failures.'
