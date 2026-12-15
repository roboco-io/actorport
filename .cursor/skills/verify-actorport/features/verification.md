# Offline verification

## Sub-features

Export, sign and verify the history after disconnecting the database.

## How to get to it (user POV)

Run actorport history x, then actorport keygen, sign and verify using the README arguments.

## Driving it with the CLI harness

Run the [packaged CLI test](../SKILL.md). After moving the SQLite directory, the verifier returns version 5. SDK tests reject changed and truncated exports.

## Gotchas

Only use fresh test keys. Keep the latest signed checkpoint separate from the history.
