# Inspect a local actor

## Sub-features

Read a local snapshot, inspect attempt outcomes and compare two versions offline.

## How to get to it (user POV)

Use the [operations walkthrough](../../../../docs/operations.md) to produce a report in a disposable project. Keep the export private.

## Driving it with the CLI harness

Run the installed CLI tests. Open the report in a browser offline. Verify that two versions and three attempts appear, that values start masked and that revealing versions 1 and 2 shows 3 and 7. Selecting the same version twice reports no changes. Run the [restore drill](../../../../docs/runbook.md) separately.

## Gotchas

The HTML contains unencrypted state. The viewer requires local JavaScript. A structural check alone cannot verify an independent checkpoint. This path does not query AWS.
