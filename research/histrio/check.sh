#!/bin/sh
set -eu
repo=$(mktemp -d)
trap 'rm -rf "$repo"' EXIT
git clone -q https://github.com/deib-polimi/histrio.git "$repo"
git -C "$repo" checkout -q --detach 9ac5395576ad36450c12599c686993a6cececd73
cp "$(dirname "$0")/probe.go.txt" "$repo/worker/infrastructure/probe_test.go"
cp "$(dirname "$0")/transaction.go.txt" "$repo/worker/dyndao/probe_test.go"
cp "$(dirname "$0")/rollback.go.txt" "$repo/worker/domain/probe_test.go"
cd "$repo"
AWS_EC2_METADATA_DISABLED=true go test -count=1 -v -run '^TestProbe' ./worker/infrastructure ./worker/dyndao ./worker/domain
