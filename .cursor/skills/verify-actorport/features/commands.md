# Durable commands

## Sub-features

Scaffold an app, run a smoke check and submit commands from separate processes.

## How to get to it (user POV)

Run actorport init app, then cd app and run actorport dev.

## Driving it with the CLI harness

Run the [packaged CLI test](../SKILL.md). A 256 MiB command returns the same hash on retry. Four more writers produce five versions across six attempts.

## Gotchas

Use a new directory. An existing app is never overwritten.
