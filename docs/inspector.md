# Actor Inspector and version comparison

This development CLI opens a local SQLite database in read-only mode. It never loads the project's actor.ts. Stop the local server with Ctrl+C.

```sh
actorport inspect
```

Open the printed loopback URL in a browser on the same machine. It includes a random capability. Keep it private. The directory lists up to 100 actor IDs. Enter any local ID for an exact lookup. Reload for a fresh transactionally consistent snapshot. Each actor report reads its full history into memory. Use this tool on trusted, bounded development databases.

Select two versions to compare their recorded states. The change list shows up to 200 paths. Reveal values only in a private session. Changing the selected version leaves live state untouched. This viewer compares stored values. Use the separate replay command with a trusted reducer to re-execute transitions.

For an offline snapshot, optionally require a trusted Ed25519 checkpoint and public key. The command refuses to produce the report when the checkpoint and current head differ.

```sh
actorport inspect counter checkpoint.json public.pem > .actorport/counter.html
actorport replay counter 1
```

Treat HTML as sensitive plaintext even when values start hidden. The signature check covers the recorded transitions, not attempt rows or the HTML file itself. Confirm checkpoint freshness independently. Verification of a KMS archive requires the separate archive verifier.
