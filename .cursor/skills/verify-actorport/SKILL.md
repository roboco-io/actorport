---
name: verify-actorport
description: Verify ActorPort SDK and CLI changes through a newly installed npm archive with isolated SQLite, replay and offline signature checks.
---

## Launch

At the repository root use Node 24 and npm. Run `npm ci && npm run build`. Use a new scratch directory for each run. No server or AWS profile is required. Each CLI call is a separate process.

## Doctor

Run `node dist/cli.js --version` and check against package.json. Verify that the packaged command reports the same version before driving it.

## Drive

Read [the feature map](features/README.md). From the project root run the following in a shell that stops on errors.

```sh
set -e
scratch=$(mktemp -d)
evidence=$(mktemp -d)
echo "$evidence"
npm pack --silent --pack-destination "$scratch"
npm install --prefix "$scratch" "$scratch"/*.tgz
export ACTORPORT_BIN="$scratch/node_modules/.bin/actorport"
"$ACTORPORT_BIN" --version
node --test test/cli.test.cjs > "$evidence/cli.tap"
node --test test/actor.test.cjs test/cdk.test.cjs > "$evidence/sdk.tap"
cat "$evidence"/*.tap
```

## Evidence

Require zero failures in both files. The CLI test uses the installed archive, drives a real project and removes access to SQLite before offline verification. SDK tests run against the local build. The CDK test only synthesizes a template. Never claim a cloud run from these tests.

## Cleanup

Tests clean up their own temporary projects. After success or failure remove only the scratch directory created above with `node -e 'require("node:fs").rmSync(process.argv[1],{recursive:true})' "$scratch"`. Unset ACTORPORT_BIN. Keep the separate evidence directory and check that the transcripts are readable.
