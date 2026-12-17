# History exports and read limits

The development AWS CLI automatically pages history and replay requests. It checks each continuation against the original actor and terminal version, then validates the complete chain and command IDs before printing JSON. An older worker may ignore the page field and return the original array. The CLI accepts that format only on the first response. Large exports need the upgraded worker.

## Direct worker requests

Send this JSON to the worker with the same access credentials as an ordinary history read. A retained deployment also requires a fresh valid token with the actor's history permission on every request.

```json
{"op":"history","actor":"counter","page":true}
```

The response contains `head`, `entries` and `next`. For an empty history, the head and next cursor are null. Otherwise keep the original head and pass the entire next cursor as the page field on each subsequent request. Stop when next is null. Keep the same unqualified request actor. The cursor carries the qualified actor, pinned version, terminal digest, last returned version and previous digest. It is a read position, never an authorization grant. Check checkpoint freshness independently.

The initial read pins a version. Concurrent appends appear in the next export. A page has up to 32 entries and a 1 MiB JSON budget. Point reads trade additional database calls for bounded worker memory. The worker checks version keys, actor, chain links and hashes. Save each page with its continuation atomically before requesting the next one. On a missing version, bad hash or inconsistent cursor, stop and investigate before starting over. The CLI assembles the full result in client memory and does not persist its cursor. Use a direct client with durable page storage to resume interrupted exports.

## Aggregate limits

Without a page field, the existing history operation returns an array. Full CloudStore.list reads, including receipt and migration checks, reject a prefix above 4,096 records or a conservative 4 MiB data budget. The attempts operation also rejects a merged response above 4,096 rows or 4 MiB. No partial result represents a successful export. Large attempt and migration inspections require separate offline access to the source. Keep writers paused for those inspections. These limits do not certify end-to-end performance under load.

Run `npm run build && node --test test/history-pages.test.cjs` for the local checks. The tests use SQLite and a simulated DynamoDB transport. Live Lambda response limits and request latency still need deployment evidence.
