#!/bin/bash
# Build the two disposable ARM64 workers. Run from the repository root.
set -euo pipefail
: "${TRIAL_ASSETS:?Set TRIAL_ASSETS to a new absolute directory under .actorport}"
case "$TRIAL_ASSETS" in "$PWD"/.actorport/*) ;; *) exit 2;; esac
mkdir "$TRIAL_ASSETS"
mkdir "$TRIAL_ASSETS"/{Rust,Node,release}
docker run --rm --platform linux/arm64 -v "$PWD/rust:/source:ro" -v "$TRIAL_ASSETS/Rust:/out" \
  -w /source/aws rust@sha256:b8769b1979dc43609b76fbdedeef1cf9eab05958d18dea18cf8a73e6f50a4ba8 \
  sh -ec 'apk add --no-cache musl-dev cmake make g++ perl
  CARGO_TARGET_DIR=/tmp/build cargo build -j4 --release --locked
  cp /tmp/build/release/actorport-dynamo-trial /out/bootstrap'
archive="$TRIAL_ASSETS/roboco-actorport-0.1.0.tgz"
npm pack @roboco/actorport@0.1.0 --ignore-scripts --silent --pack-destination "$TRIAL_ASSETS"
test "$(openssl dgst -sha512 -binary "$archive" | openssl base64 -A)" = 'r8CS14vLXFPrvQxqXxTr1m7L48ATuvMJyNsgXwb06MNKzRE5giRlqFS4lFuEsqJ4lrLqQ6DZRk02QKEBSmgfng=='
tar -xzf "$archive" --strip-components 2 -C "$TRIAL_ASSETS/release" package/dist/index.js package/dist/aws.js
cp protocol/rollout/reference.cjs "$TRIAL_ASSETS/"
node_modules/.bin/esbuild "$TRIAL_ASSETS/reference.cjs" --platform=node --target=node24 --bundle --outfile="$TRIAL_ASSETS/Node/index.js"
