# Retained stack identity contract

This branch adds an identity requirement to the retained CDK deployment. The published 0.1.0 API and unauthenticated local preview remain separate. Do not use the disposable CLI deployment for shared workloads.

Configure an access-token issuer with a dedicated ActorPort audience. Supply trusted HTTPS endpoints in the stack, independently of request data.

```ts
const runtime = new ActorPort(stack, "Actors", {
  entry: "actor.ts",
  identity: {
    issuer: "https://id.example.org",
    audience: "actorport",
    jwksUri: "https://id.example.org/.well-known/jwks.json",
  },
});
```

The construct reads `issuer`, `audience` and `jwksUri` once and validates those values. Only those fields enter the worker's `ACTOR_IDENTITY` setting. Extra properties and custom `toJSON` methods are ignored. Before upgrading, compare the previous template's effective values with the new template. Resolve any differences before cutover. An issuer change affects caller digests and can cause retry conflicts. Review earlier templates and worker settings for unintended secrets.

The worker captures all three settings when it creates the authorizer. Changing the input object later cannot change token checks or the caller digest of an in-flight retry. Signing keys can still rotate at the configured endpoint. Deploy a new worker configuration to change endpoints or audience. Existing records need no conversion.

The development worker copies the JSON command before waiting for signing keys. The SDK also copies object and array commands before recording intake. If you reuse an input object while a call is pending, the original values determine the receipt, state and history. Retry with the original values. A changed payload under the same committed ID causes a conflict.

Earlier builds could record a receipt for the original input and commit a later mutation. Before upgrading applications that reuse command objects, pause writes and run `checkReceipts` on each affected actor. Investigate mismatches against independent request logs before resuming. The change preserves 0.1.0 records and cannot repair existing mismatches.

Omit `disposable` or set it to the boolean `false` for a retained stack. This branch rejects strings such as `"false"` before creating resources. Check JavaScript configuration and environment variables before upgrading. Earlier builds treated any nonempty string as true, which allowed a deployment without identity and selected deletion on teardown. Inspect the existing template before assuming that data is protected.

For a disposable stack, omit `identity` or pass `undefined` only if you intend to allow unauthenticated invocation by clients with Lambda invoke access. Earlier development builds also treated `false`, `null`, `0` and an empty string as omitted. The construct now rejects these values before creating resources. Before upgrading, inspect the deployed worker for `ACTOR_IDENTITY`. If authentication was missing, pause traffic and review history and outstanding retries. Supplying valid identity settings selects a separate tenant table. Follow the fresh cutover procedure below.

The construct and worker reject empty or whitespace-only audience settings. They preserve the exact spelling of nonblank audiences. If an earlier stack used a blank audience, configure a dedicated value and issue matching tokens before cutover. The audience does not enter the caller digest.

Before upgrading a retained worker, configure the issuer to send only the ActorPort audience. For the example above, both `"aud": "actorport"` and `"aud": ["actorport"]` work. The worker rejects a mismatched issuer or a missing, mismatched or multiple audience before fetching signing keys for calls, reads and cutover checks. This keeps the refresh available during key rollover. A token with matching claims can still trigger a fetch before signature verification. The worker checks the issuer and dedicated audience again during authorization. Replace shared tokens before cutover. A rejected token creates no attempt. Retrying with a dedicated token preserves the original receipt when the issuer, tenant, subject, actor, command ID and payload match.

Set `issuer` and `jwksUri` to individual HTTPS URL strings. The construct and worker reject arrays. Earlier development builds could accept several issuers from an array and assign the same caller digest to matching tenants and subjects across those issuers when their signatures verified against the configured keys. If you used an issuer array, pause writes and reconcile outstanding requests against independent issuer records before switching. Changing an array to a string changes the caller digest. Old receipts can conflict on retry. Preserve the original history.

Use an explicit host after `https://` in both endpoints. The construct and worker reject missing slashes, an empty host, backslashes, ASCII control characters through U+001F and literal spaces. Earlier builds could interpret `https:///keys` as `https://keys/`. Before upgrading, check the rendered endpoints against the issuer configuration. Correct the host and verify the signing keys before resuming traffic. Preserve the exact issuer string for retries when it is already valid.

Keep user information and fragments out of both endpoints. The construct and worker now reject even empty delimiters such as `https://@id.example.org/keys` and `https://id.example.org#`. An `@` in the path and an encoded `%23` remain valid. Before upgrading, confirm the exact issuer with the token provider. If it must change, reconcile pending retries first. Changing the issuer changes the caller digest and can cause command ID conflicts. Correcting only the JWKS URL leaves receipt matching unchanged.

Grant only the required clients permission to invoke the Lambda. Include the signed JWT in the invocation's token field. Use RS256, an exact issuer and audience, a nonblank subject, an expiration, an issued-at time within the last hour, a tenant slug up to 64 characters and a permissions array. For example, the issuer can grant `["call:counter","history:counter"]`. Reading attempts requires `attempts:counter`. Each permission names an exact actor. The combined tenant: prefix, tenant, slash and actor name must fit 200 characters. Never log tokens.

Before upgrading, check that the issuer emits `permissions` as an array of strings. The retained worker rejects the entire token if any element is a non-string, even when another element grants the requested operation. For calls, reads and cutover checks, the worker rejects missing or malformed permissions and grants that omit the exact operation and actor before fetching signing keys. These requests cannot delay key rollover by restarting the cooldown. The worker checks the same permission again after signature verification. Rejection creates no attempt. Obtain a corrected token and retry with the original identity, command ID and payload. The permissions list does not enter the caller digest.

The worker checks the unqualified actor ID and operation before fetching signing keys. Names longer than 191 characters cannot fit even the shortest prefix (`tenant:a/`). The worker now rejects them before key lookup on every operation. Before key lookup, the worker also rejects invalid tenant slugs, missing or blank subjects, non-string subjects and actor IDs that exceed 200 characters with the claimed tenant prefix. It repeats these checks with verified claims before accessing the actor. For calls, it also validates the command ID before key lookup. Invalid IDs and unknown operations cannot start the 30-second refresh cooldown. Reads and cutover checks require no command ID. Clients that handled `Invalid identifier` for malformed command IDs must now handle `Unauthorized` at retained ingress. Correct the ID before retrying. Neither path records an attempt for an invalid ID. This change requires no record migration or token replacement.

Retained calls must include `command`. The worker returns `Unauthorized` before key lookup for a missing command or a number that overflows during JSON parsing, even inside an array or object. These requests cannot restart the refresh cooldown. Earlier workers could fetch keys and then reject the command during request hashing. Neither path records an attempt. Before upgrading, check clients that omit `undefined` or send numbers outside the finite JavaScript range, such as `1e400`. Correct invalid inputs before retrying. Explicit JSON values such as `null`, `false`, `0` and `""` still reach the reducer on a new authorized call. Reads and cutover checks need no command. Stored records and retry identities are unchanged.

The retained worker rejects whitespace-only subjects on every operation before recording an attempt. It preserves the exact subject for caller digests, including any surrounding spaces. Before upgrading, reconcile pending requests from blank subjects against issuer records. A replacement subject changes the caller digest and can cause a retry conflict.

The worker takes the tenant and subject from verified claims and ignores caller and tenant fields supplied separately. It qualifies the actor ID with the tenant and stores a digest of issuer, tenant and subject as the caller. Retain the identity mapping in the identity system. The identity-enabled construct creates a separate TenantHistory table. Migrate into a new stack and preserve the legacy data before changing traffic. A legacy unqualified ID can collide with a qualified ID, so never switch an existing preview table to shared access in place.

Before pausing preview writes, check clients that use `actorport --aws call`. The development CLI rejects numbers such as `1e400` before loading the stack. Earlier clients could send `null` in their place, even inside nested commands. Compare affected source commands with the original client inputs. A signed history verifies what the worker recorded. It cannot recover the original number. If the command already committed, a corrected payload under the same ID can cause a conflict. Resolve the discrepancy before retrying or switching stacks. Existing records need no conversion.

For a fresh cutover, pause preview writes and resolve outstanding retries on the preview stack. Export history and attempts and verify them against a trusted checkpoint. Inspect the synthesized template and confirm that the new worker references a new table. Check for empty history and attempts before sending a test command. Retry it and confirm one version and one duplicate. Command IDs do not deduplicate across tables. Do not forward old retries or assume that switching traffic back will preserve new writes. This procedure starts fresh actors. It does not transfer existing state.

### Check the source export

Each committed version of an actor must have a distinct attempt ID. Earlier development builds could sign a history that reused an attempt ID across versions. The development SDK now rejects the second occurrence during full history reads, receipt scans, signing, verification and replay. A command ID can still equal an attempt ID.

Before cutover, repeat the full history check with writes paused. Ordinary calls and retries do not scan for reused attempt IDs. On `Invalid history at version N`, preserve the export and compare it with the original outcomes and independent checkpoint. Do not assign replacement IDs. Native 0.1.0 histories need no conversion.

Each history entry must contain both `command` and `state`. Explicit JSON `null` is valid for either field. Earlier development builds could sign an incomplete export if its hashes were recomputed after a field was lost. The development SDK now rejects these entries during history reads, signing, verification and replay. It also rejects an incomplete head on a new call or an incomplete original entry on a matching retry.

The same checks require valid identifiers for the reducer version (`code`), command ID (`id`), caller and attempt ID. The entry time must match the UTC timestamp format that the SDK writes, including milliseconds. Earlier builds could sign a restored entry that lacked this metadata. Recheck exports before upgrading. A valid version label alone cannot establish which reducer ran.

A new call checks the head entry. A matching retry checks the original entry. Both require `previous` to be an empty string at version 1 and a 64-character lowercase hexadecimal SHA-256 digest at later versions. Earlier builds could return or extend a restored entry that pointed to the wrong predecessor.

For each such check after version 1, the development SDK reads the immediate predecessor once. It checks the actor, version and entry integrity and compares the recomputed digest with `previous`. A missing or inconsistent predecessor leaves the intake unresolved. The SDK returns no duplicate and commits no new version. Verify the full history against a trusted checkpoint to detect older gaps or replacement of both entries.

Before appending to a nonempty history, the development SDK reads the head command receipt once and checks its version, entry hash and request hash against the head. If a restore loses that receipt, earlier builds could apply the same command twice. The SDK now reports `Head receipt mismatch` and leaves the intake unresolved. This check costs one extra read per append attempt. It cannot detect missing receipts for older commands. Compare all receipts with a trusted backup before resuming writes. A signed history does not cover the stored receipts.

For a restored actor with committed history, keep writes paused and run the development SDK's `checkReceipts(store, "tenant:red/counter")` before retrying any command. On a retained development worker, grant the operator `check-receipts:counter` and invoke the Lambda with this request.

```json
{"op":"check-receipts","actor":"counter","token":"<signed JWT>"}
```

Compare the returned `actor`, `version` and `hash` with the independently verified head for that same actor. The permission exposes these fields. Remove it after the check. Stop on any discrepancy, `Empty history` or `Receipt mismatch`. Use `check-empty` for a fresh destination. The 0.1.0 worker lacks both operations. Its records need no conversion.

The SDK reads the full history and all command receipts into memory in two separate queries that can span multiple pages. Each command must have exactly one receipt at its expected key with the matching version, entry hash and request hash. Extra receipts fail the check. Custom stores must invoke the `list` callback for every row. The check writes nothing and takes no lock. A matching pair of truncated histories and receipts can pass. Verify the checkpoint and attempts separately with `check-source`. Ordinary history exports remain available for recovery even if receipts are missing.

On failure, pause cutover and compare the original records and receipts with an independent backup. Do not fill missing fields with `null`. After recovery, repeat verification against the trusted checkpoint and reconcile unresolved intakes before resuming traffic. Native 0.1.0 records need no conversion.

The development SDK’s `history(db, actor)` and the worker’s history operation check each storage key against the entry version. New commands check the head key and, after version 1, the preceding version at its expected key. The built-in stores report `History key mismatch` if, for example, version 2 occupies the slot for version 4. Earlier builds could return this chain and append to it. Custom stores must call the optional `list` callback for each returned row to enforce this check.

Pause writes and compare the stored keys and entries with a trusted backup before repair. An export omits storage keys. A failed head check leaves an unresolved intake without a new transition or receipt. After repair, verify history and retry with the same caller, command ID and payload. Existing receipts still use direct lookup. A successful duplicate does not validate the head.

The development worker checks every history entry against the requested actor ID, including the tenant prefix on retained stacks. If a restore put even one entry under the wrong actor, the entire read fails with `History actor mismatch`. Earlier workers could return those entries. Pause cutover, preserve the original rows and review prior exports for unintended disclosure. Check the partition mapping against independent records before resuming. The worker also checks each nonempty history with the SDK’s `inspect` function before returning it. Relabeling an entry without updating its hash now fails with `Invalid history at version N`. Review earlier exports for this case. A recomputed chain or a missing tail can still pass. Verify the export against the latest independent signed checkpoint. Native 0.1.0 records need no conversion.

Preserve the checkpoint signature as the padded Base64 string emitted by `actorport sign`. Earlier builds could ignore trailing data after padding. The development verifier now rejects noncanonical signatures in both current and saved checkpoints. If an export tool changed the encoding, retrieve the original checkpoint from the independent witness before retrying. Native 0.1.0 checkpoints need no conversion.

With writes paused, take the source actor ID from the migration plan. Obtain the latest trusted checkpoint independently. For each actor with committed history, run the development CLI offline.

```sh
actorport check-source counter history.json checkpoint.json witness.public.pem attempts.json
```

The SDK equivalent is `checkSource(actor, entries, proof, publicKey, records)`. It verifies the signed history and attempt links, requires the expected source ID and returns the verified head only if the export contains no unresolved attempts. A valid export for another actor fails even when both actors share a signing key.

If you have a saved checkpoint for this actor under the same signing key, append its path after `attempts.json` or pass the checkpoint as the sixth SDK argument. The check accepts the same head or a signed extension. It rejects a stale export or a changed prefix. Without this argument, the check cannot detect a rollback to an earlier signed history. Always obtain the latest checkpoint independently. A saved checkpoint cannot reveal later writes.

On `Unresolved source attempts`, stop and run [reconciliation](#reconcile-interrupted-commands-offline). A successful retry leaves the interrupted intake open. Preserve the records and review the interruption independently before deciding whether to proceed. This check cannot close attempts, prove export completeness or detect pending client retries. Archived 0.1.0 exports work without conversion, but they lack intake records. Check independent request logs for interruptions. The published CLI lacks this command.

### Check a fresh destination

Keep writes paused on both stacks. On the development worker, grant the migration operator `check-empty:counter` and invoke the destination Lambda with this request, replacing the token placeholder.

```json
{"op":"check-empty","actor":"counter","token":"<signed JWT>"}
```

For tenant `red`, require `{"actor":"tenant:red/counter","empty":true}`. Check the qualified ID against the intended destination. Stop on any error or unexpected response. The permission reveals whether the actor has records. It grants no access to their contents or to writes. Remove it after cutover.

The SDK helper `checkEmpty(store, "tenant:red/counter")` takes the full storage ID. It checks for any key in that actor’s partition with one read limited to one row. Earlier development builds checked only four prefixes and could miss a misplaced key such as an uppercase version key. Repeat the check before cutover. Preserve unexpected rows and compare them with the source backup. Custom stores must implement `hasRecords(actor)` across all keys for this operation. The check writes nothing and does not reserve the actor. Check each destination separately and confirm the table identity independently. The published 0.1.0 worker lacks this operation. Existing records need no conversion.

The local regression uses signed tokens and two SQLite stores with a colliding actor ID. It checks isolation, the first write and a retry. State transfer and deployed rollback remain unverified.

Retained stacks enable deletion protection and point-in-time recovery. Test the restore procedure before accepting live data. Local tests cover signed tokens, authorization decisions and the synthesized template. Deployed identity integration and live issuer rotation remain unverified.

## Rotate signing keys

Before upgrading, configure the issuer to include a distinct key ID (`kid`) in each public key and the matching protected JWT header. Earlier development workers could accept a token without a key ID when only one key matched. Adding a second key could then interrupt access. This build rejects missing, non-string and blank header IDs for calls, reads and cutover checks, even with one key. The worker checks the header ID before looking up a key. A missing, non-string or blank ID cannot start the 30-second refresh cooldown just before the issuer publishes a new key. A nonblank unknown ID can still trigger a refresh. Replace affected tokens before cutover. Rejection creates no attempt. The key ID does not enter the caller digest or change stored records.

Before upgrading, confirm that the issuer uses canonical unpadded base64url for all three JWT segments. The decoded header and claims must contain valid UTF-8. The binary RS256 signature must span at least 256 bytes for the minimum 2048-bit key. The worker rejects shorter signatures before key lookup. A longer signature still requires verification. The retained worker rejects empty or incorrectly encoded segments before key lookup on every operation. Earlier workers could refresh the key set for malformed tokens, delaying rollover by another 30 seconds. The worker also rejects claims that fail to parse as a JSON object before fetching keys. It requires finite numbers for `iat`, `exp` and any supplied `nbf` before key lookup. Earlier development workers could accept an expiration such as `1e400`, which JavaScript reads as infinity. Before key lookup, the worker also rejects expired tokens, future `iat` or `nbf` values and tokens issued more than one hour ago. These requests cannot restart the rollover cooldown. The worker checks the time limits again after signature verification. Synchronize issuer and worker clocks before upgrading. Replace affected tokens before upgrading. The worker uses only verified claims for authorization. A token with a JSON object can still trigger a lookup even if its signature or claim values are invalid. Obtain a new token and retry the same request with the original identity. Rejection creates no attempt and requires no record migration.

Publish the new public key alongside the old one. Allow for issuer propagation and a 30-second cooldown before switching signers. During the cooldown after a successful fetch, a warm worker rejects an unknown key ID. After the cooldown, an unknown key ID triggers a refresh. Keep both keys available until tokens from the previous signer expire.

Each worker caches the key set for up to 10 minutes after a successful fetch. Removing a key does not immediately revoke access. A worker can still accept valid tokens signed with that key until it refreshes. Once the cache expires, a failed fetch denies the request. Retry with the same issuer, tenant, subject, actor, command ID and payload to retrieve the original result.

The local rollover test uses generated RSA keys, a controlled clock and in-process JWKS responses. It checks the worker authorizer and SQLite command path without contacting an issuer.

## Attempt records

After identifier validation, the runtime inserts an intake record before calling the reducer. An outcome record with the same attempt ID closes that attempt. The attempts API merges both sets and reports an unmatched intake as unresolved. A retry has a new attempt ID even when it returns the original committed result. A worker can still be active at query time. Check the command receipt before taking recovery action. Earlier versions only wrote outcomes and these remain readable. This path excludes unauthorized calls and malformed requests. Intake records still need independent retention.

Before cutover, export attempts again with the development worker. Earlier builds could merge multiple intake rows or multiple outcomes with the same attempt ID. The worker now stops with `Attempt integrity failure` in either case. Preserve the source rows and compare them with independent request logs before proceeding. One intake and one outcome may share an ID. Retries use distinct attempt IDs. Archived 0.1.0 outcomes without intake rows remain valid.

Reads of the latest version and duplicate receipts recompute the stored transition hash. This detects accidental modification without scanning the full history. An independent checkpoint remains necessary to detect wholesale replacement or truncation.

The development SQLite and DynamoDB stores check the key of each row during attempt export. An intake key must equal `i` followed by the attempt ID. An outcome key must equal `a` followed by that ID. Earlier builds could export a misplaced row even when its ID differed from the key. Repeat the export after upgrading. On `Attempt integrity failure`, preserve the rows and check the restore mapping. This check cannot detect a matching key and row copied together across tenants. Custom stores must call the optional fourth argument of `Store.list` with each storage key and decoded row when supplied to provide the same check.

Only outcome rows may carry `outcome` or `version` in storage. The development SDK stops export with `Attempt integrity failure` if either field appears on an intake. Earlier builds could hide these fields when merging rows. Before cutover, repeat the export from the source store. If it fails, preserve both rows and compare them with independent request logs. Archived 0.1.0 outcomes need no conversion.

The development SDK checks stored values before returning attempts. Each timestamp must match the UTC format emitted by `Date.toISOString()`. Stored outcomes must be `committed`, `duplicate`, `conflict`, `contention` or `rejected`. Only a commit has a version, which must be a positive safe integer. The SDK derives `unresolved` from an unmatched intake. Earlier builds could expose arbitrary text in timestamp and outcome fields. Review earlier exports after a restore. Native 0.1.0 records need no conversion.

An attempts grant does not include history access. The development SDK rejects unexpected fields and nested values before merging intake and outcome rows. Earlier workers could return commands and state if a restore placed history under an outcome key. After a restore, review prior exports for exposure and repeat the export before cutover. Preserve rejected rows for investigation. Attempt metadata alone cannot identify a valid row copied from another actor.

## Check committed attempts offline

The development CLI accepts an optional attempts export. Pause writes while collecting history and attempts for the same actor. Obtain the latest checkpoint and trusted public key independently.

```sh
actorport history counter > history.json
actorport attempts counter > attempts.json
actorport verify history.json checkpoint.json witness.public.pem attempts.json
```

The SDK accepts the parsed array as the fourth argument to `verifyHistory`. Each signed history version must have exactly one committed outcome with the same attempt ID, command ID, caller, time and request digest. Attempt IDs must be unique. Each duplicate outcome must have its own attempt ID and match a committed command by ID, caller and request digest. The verifier accepts attempts in any order. Archived 0.1.0 outcomes need no intake records.

When you supply attempts, `verify`, `verify-continuity` and `reconcile` accept only `committed`, `duplicate`, `conflict`, `contention`, `rejected` and `unresolved` outcomes. Earlier development verifiers could skip an unrecognized retry outcome. On `Unknown attempt outcome`, pause cutover, check the exporter version and collect a fresh export. Preserve the original records. A recognized outcome alone does not prove that the label is accurate.

The development verifier checks every exported attempt, including rejections and contention. Each record needs valid command and attempt IDs, a valid caller, a lowercase SHA-256 request digest and the original UTC timestamp with milliseconds. Earlier builds could accept incomplete rejection records during `check-source`. On `Invalid attempt metadata`, pause cutover and compare the export with the original records. Preserve native 0.1.0 exports without conversion. These checks cannot authenticate unsigned attempt fields.

When given an attempt export, `check-source`, `verify` and `reconcile` reject fields outside the SDK format with `Invalid attempt metadata`. Each record contains `attempt`, `id`, `caller`, `time`, `requestHash` and `outcome`. Earlier development builds ignored extra fields such as `command` or `state`. Check previously shared exports for unintended disclosure. Preserve the originals and export again with the SDK. Keep custom annotations separate. Native 0.1.0 exports need no conversion.

Only a `committed` attempt carries a `version` field. A retry returns the original version in its receipt, but its `duplicate` attempt has no version. Earlier development verifiers ignored extra versions on other outcomes. On `Unexpected attempt version`, pause cutover and compare the export with the original attempt records. Check whether the exporter copied receipt fields into attempts. Preserve the original records. Native 0.1.0 exports need no conversion.

Before cutover, stop on `Duplicate attempt mismatch`. Check that the exports cover the same actor and interval. Compare the retry with independent request logs. A matching duplicate shows consistency with a committed request. It cannot prove that a retry occurred.

A `conflict` means that the command ID already committed with a different request. The verifier requires that ID in the signed history and a valid SHA-256 request digest that differs from the committed digest. Changing the caller or payload can cause a conflict. On `Conflict attempt mismatch`, pause cutover and compare the exports with independent request logs. A different digest alone cannot establish what the caller submitted. Archived 0.1.0 records need no conversion.

The checkpoint covers history only. This check cannot prove that all unsuccessful or duplicate attempts were exported. It cannot resolve interrupted attempts. If a commit occurred between exports, collect both again and obtain a matching checkpoint. Omitting the attempts argument preserves history-only verification. The published 0.1.0 CLI ignores extra arguments. Use the tested development build for this check.

## Check continuity between signed exports

Before cutover, check scripts that append a saved checkpoint to `verify` after the attempts file. Earlier development builds silently ignored that checkpoint. The development CLI now rejects extra arguments. Run `verify-continuity` with the saved checkpoint **before** the attempts file and repeat any affected checks. Use `check-source` for the additional source actor and unresolved attempt checks. Existing exports need no conversion.

A valid signature alone cannot distinguish an old export from a current one. Keep the highest verified checkpoint for each actor outside the exporting service. With this development build, compare a candidate export against that saved checkpoint using the same trusted public key.

```sh
actorport verify-continuity history.json candidate.json witness.public.pem saved.json attempts.json
```

The SDK equivalent is `verifyContinuity(entries, candidate, publicKey, saved, attempts)`. Both interfaces accept an optional attempts array or file for the commit checks above. The verifier checks the candidate against the full history and the saved checkpoint against the corresponding prefix. It accepts an identical head on retry. It rejects an older candidate or a changed prefix, even if the candidate has a valid signature.

Preserve the saved checkpoint on failure. After success, retain the newer signed checkpoint independently. The printed head omits the signature. This check cannot detect a newer checkpoint that the reviewer has never seen. Obtain the latest checkpoint independently to establish freshness. Key changes require separate verification. Archived 0.1.0 records need no conversion. The published CLI lacks this command.

## Reconcile interrupted commands offline

Pause writes and collect the same exports used for commit verification. Obtain the latest checkpoint independently. If you have a saved checkpoint, check continuity first. Run the development CLI with a nonempty signed history.

```sh
actorport reconcile history.json checkpoint.json witness.public.pem attempts.json
```

The SDK equivalent is `reconcileAttempts(entries, proof, publicKey, records)`. Both verify the signature, history and commit links before returning the verified `head` and one row per exported `unresolved` attempt.

| Status | Meaning through the checkpoint |
|---|---|
| `matched` | The same command ID, caller and request digest committed. Use the reported version and committed attempt ID to find the result. |
| `conflict` | A different request committed under this ID. Investigate the caller and payload before taking action. |
| `absent` | No version contains this ID. Check for active workers and newer receipts before retrying the original request with the same ID and caller. |

The report never writes outcomes or retries commands. A match does not establish which worker received an acknowledgement. Intake records are unsigned. Compare them with independent request records. An empty list can also mean that intake records were omitted or never collected, as in 0.1.0. The published CLI lacks this command. Existing records need no migration.
