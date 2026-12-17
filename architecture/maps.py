"""ActorPort's diagram content. Each row describes a named path or boundary."""

REL = "Released"
DEV = "Development"
PLAN = "Planned"
maps = []


def diagram(slug, title, status, summary, focus, rows, flows=None):
    maps.append(
        {
            "slug": slug,
            "title": title,
            "status": status,
            "summary": summary,
            "focus": focus,
            "rows": rows,
            "flows": flows,
        }
    )


def node(name, sub, source, detail, icon="code"):
    return {"name": name, "sub": sub, "source": source, "detail": detail, "icon": icon}


cli = node(
    "ActorPort CLI",
    "actorport call",
    "cli.ts#L55-L102",
    "The CLI builds a command from the actor ID, command ID and JSON input. The caller is a client-supplied label in the preview.",
    "terminal",
)
local = node(
    "LocalStore",
    "SQLite transaction",
    "local.ts#L29",
    "BEGIN IMMEDIATE serializes writers. If an insert collides, the entire transaction rolls back.",
    "db",
)
cloud = node(
    "CloudStore",
    "DynamoDB adapter",
    "aws.ts#L12",
    "The adapter reads consistently and sends a conditional TransactWriteItems request. It retries transaction conflicts through the shared engine.",
    "db",
)
worker = node(
    "Lambda",
    "Node.js 24 worker",
    "cdk.ts#L56",
    "The worker bundles your actor and the command dispatcher. The CLI deploys a 2,048 MiB worker by default. Each invocation can read its state from storage.",
    "lambda",
)
table = node(
    "DynamoDB",
    "On-demand table",
    "cdk.ts#L27",
    "A single table holds all actors in this deployment. The actor ID is its partition key. A sort key separates versions, receipts and attempts.",
    "dynamodb",
)
reducer = node(
    "Reducer",
    "state + command",
    "index.ts#L98",
    "The synchronous reducer receives copies of the state and command. A competing write can cause it to run again. Keep external effects outside this function.",
)
engine = node(
    "invoke()",
    "Command engine",
    "index.ts#L64",
    "Local and AWS execution share this function. It validates identifiers, checks for duplicates and commits a transition with its receipt.",
)
verify = node(
    "Verifier",
    "Offline CLI",
    "index.ts#L170",
    "The reviewer needs a history export, a trusted public key and the latest independently retained checkpoint. No database access is required.",
    "shield",
)
export = node(
    "Export history",
    "Ordered versions",
    "service.ts#L9",
    "The history operation reads all version records for one actor. Attempt rows and receipts are separate. Quiesce writes during export for a stable review.",
    "file",
)
sign = node(
    "Sign checkpoint",
    "Ed25519 private key",
    "index.ts#L161",
    "The operator signs the actor ID, final version and terminal hash. Signing is manual. Keep the private key outside the application.",
    "shield",
)
receipt = node(
    "Receipt",
    "c + command ID",
    "index.ts#L81",
    "This record points to the original version and hash. Its request fingerprint binds the actor, command ID, caller label and input.",
    "file",
)
version = node(
    "Version",
    "v + padded version",
    "index.ts#L112",
    "Each transition contains the resulting state, command, caller label, attempt ID, code version, timestamp, previous digest and current hash.",
    "file",
)
attempt = node(
    "Attempt",
    "a + attempt UUID",
    "index.ts#L79",
    "Successful commits include an attempt record. Duplicates, conflicts and rejections log outcomes separately. These records are outside the signed chain.",
    "file",
)
dispatch = node(
    "execute()",
    "Operation dispatch",
    "service.ts#L2",
    "The dispatcher routes call, history and attempts. Only call runs the reducer. Replay runs locally against a history export.",
)

diagram(
    "system",
    "System architecture",
    REL,
    "Follow one actor from a TypeScript command to durable storage. The local and AWS paths share the same execution engine.",
    "An actor ID selects state within a database or stack. Local and cloud histories are independent. Export and verification are separate operations.",
    [
        ("Local execution", [cli, dispatch, engine, local]),
        (
            "AWS execution",
            [
                node(
                    "CLI on AWS",
                    "Signed invocation",
                    "cli.ts#L71",
                    "The --aws flag reads the deployment outputs and invokes Lambda synchronously with the configured AWS credentials.",
                    "terminal",
                ),
                worker,
                cloud,
                table,
            ],
        ),
        ("Independent review", [export, sign, verify]),
    ],
)

diagram(
    "aws",
    "AWS deployment",
    REL,
    "CDK provisions a private Lambda worker and one DynamoDB table. No public HTTP endpoint is created.",
    "The CLI creates a disposable stack. Confirmed teardown deletes its table and logs. The standalone preview construct retains them by default.",
    [
        (
            "Deployment path",
            [
                node(
                    "Local project",
                    "actor.ts + CLI",
                    "deploy.ts#L8",
                    "The CLI generates a stack name and stores deployment settings in .actorport. Keep the deployment metadata for subsequent invocations.",
                    "terminal",
                ),
                node(
                    "AWS CDK",
                    "Bundle with esbuild",
                    "cdk.ts#L33",
                    "CDK bundles the TypeScript actor, dispatcher and DynamoDB adapter into a Lambda asset.",
                    "cdk",
                ),
                node(
                    "CloudFormation",
                    "Regional stack",
                    "deploy.ts#L36",
                    "The CLI uses the CDK app to deploy the stack and saves the function ARN. Bootstrap the account and region before deploying.",
                    "cfn",
                ),
            ],
        ),
        (
            "Request path",
            [
                cli,
                node(
                    "AWS IAM",
                    "Invoke permission",
                    "cli.ts#L71",
                    "AWS evaluates the caller’s permission to invoke Lambda. This check does not authenticate the caller label in the JSON body.",
                    "iam",
                ),
                worker,
                table,
            ],
        ),
        (
            "Worker permissions and logs",
            [
                node(
                    "Execution role",
                    "Table access",
                    "cdk.ts#L71",
                    "The construct grants the worker GetItem, Query and PutItem access to its table. Conditional transactional writes use PutItem permissions.",
                    "iam",
                ),
                worker,
                node(
                    "CloudWatch",
                    "Worker logs",
                    "cdk.ts#L62",
                    "The worker sends runtime logs to a dedicated log group with one week of retention. The preview does not provision a monitoring dashboard.",
                    "cw",
                ),
            ],
        ),
    ],
)

diagram(
    "runtime",
    "Runtime internals",
    REL,
    "The runtime checks the command receipt before calling user code. The receipt determines which path the request takes.",
    "A write conflict restarts the read and compute cycle, with up to 16 attempts. An identical retry reuses the first result. Reusing the ID with a different caller or payload fails.",
    [
        (
            "Request preparation",
            [
                dispatch,
                engine,
                node(
                    "Fingerprint",
                    "SHA-256 of request",
                    "index.ts#L78",
                    "ActorPort hashes the canonical JSON request. The generated attempt ID and timestamp are excluded so the fingerprint survives redelivery.",
                ),
                receipt,
            ],
        ),
        (
            "No receipt · compute and commit",
            [
                node(
                    "Load head",
                    "Latest version",
                    "index.ts#L94",
                    "Read the latest version or start with initial state. A mismatched code version blocks a new transition.",
                    "db",
                ),
                reducer,
                node(
                    "Hash transition",
                    "Link to prior hash",
                    "index.ts#L112",
                    "The transition includes the previous hash or an empty string for the first version. The digest covers the resulting state.",
                ),
                node(
                    "Store.insert",
                    "All three records",
                    "index.ts#L124",
                    "Submit version, receipt and attempt in a single call. The database rejects a collision on any key.",
                    "db",
                ),
            ],
        ),
        (
            "Matching receipt · skip computation",
            [
                node(
                    "Read original",
                    "Version by key",
                    "index.ts#L89",
                    "The preview compares the stored hash field with the receipt hash. Full chain verification is a separate operation.",
                    "db",
                ),
                node(
                    "Log duplicate",
                    "New attempt ID",
                    "index.ts#L91",
                    "Record the repeated attempt separately. It does not create another version.",
                    "file",
                ),
                node(
                    "Return entry",
                    "Original result",
                    "index.ts#L92",
                    "The original entry keeps its initial attempt ID and version even if the actor has since advanced.",
                    "terminal",
                ),
            ],
        ),
    ],
)

diagram(
    "data",
    "Data model",
    REL,
    "Each actor has a single ordered key space. A successful command writes three records in one transaction.",
    "For actor counter, the first command request-1 creates v0000000000000001, crequest-1 and a separate attempt key. The state lives inside the version record.",
    [
        (
            "Key mapping",
            [
                node(
                    "Actor ID",
                    "Partition key",
                    "index.ts#L24",
                    "Both stores address records by actor and sort key. In the preview there is no tenant prefix imposed by the runtime.",
                    "db",
                ),
                node(
                    "Sort key",
                    "k · record family",
                    "index.ts#L55",
                    "Version numbers use 16-digit zero padding. Prefixes let readers query one record family at a time.",
                    "db",
                ),
                node(
                    "Record data",
                    "Canonical JSON",
                    "aws.ts#L44",
                    "The adapter stores JSON in the data field. The preview requires the combined canonical state and command to be smaller than 300,000 bytes.",
                    "file",
                ),
            ],
        ),
        ("Atomic write set · all or none", [version, receipt, attempt], False),
        (
            "History chain · one actor",
            [
                node(
                    "Version 1",
                    "previous = empty",
                    "index.ts#L120",
                    "The first entry anchors the chain with an empty previous field.",
                    "file",
                ),
                node(
                    "Version 2",
                    "previous = hash 1",
                    "index.ts#L142",
                    "Inspection checks the actor, contiguous version numbers, command ID uniqueness and hash continuity.",
                    "file",
                ),
                node(
                    "Checkpoint",
                    "Version + head hash",
                    "index.ts#L161",
                    "This separately signed artifact detects a missing tail only when the reviewer has the latest trusted checkpoint.",
                    "shield",
                ),
            ],
        ),
    ],
)

steps = {
    "New command": [
        (0, 1, "Submit request-1"),
        (1, 3, "Look up receipt"),
        (3, 1, "No receipt", 1),
        (1, 3, "Read latest version"),
        (3, 1, "State 0", 1),
        (1, 2, "Add 3"),
        (2, 1, "Candidate 3", 1),
        (1, 3, "Commit version, receipt and attempt"),
        (3, 1, "Committed", 1),
        (1, 0, "Version 1 · state 3", 1),
    ],
    "Duplicate": [
        (0, 1, "Retry request-1"),
        (1, 3, "Read receipt and compare fingerprint"),
        (3, 1, "Match · version 1", 1),
        (1, 3, "Load original result"),
        (3, 1, "Stored entry", 1),
        (1, 3, "Record duplicate attempt"),
        (1, 0, "Return original 3", 1),
    ],
    "Write conflict": [
        (0, 1, "Submit command"),
        (1, 3, "Read receipt and head"),
        (3, 1, "Version 1", 1),
        (1, 2, "Compute v2"),
        (1, 3, "Try version 2"),
        (3, 1, "Another writer won", 2),
        (1, 3, "Back off and reread"),
        (3, 1, "Version 2", 1),
        (1, 2, "Recompute"),
        (1, 3, "Commit version 3 if still free"),
        (1, 0, "Return version 3", 1),
    ],
    "Lost reply": [
        (0, 1, "Submit request-1"),
        (1, 3, "Read receipt and head"),
        (1, 2, "Add 3"),
        (1, 3, "Commit version, receipt and attempt"),
        (3, 1, "Committed", 1),
        (1, 0, "Reply lost", 2),
        (0, 1, "Retry same ID"),
        (1, 3, "Read receipt and version 1"),
        (3, 1, "Original entry", 1),
        (1, 3, "Record duplicate attempt"),
        (1, 0, "State stays 3", 1),
    ],
}
diagram(
    "sequence",
    "Command sequence",
    REL,
    "Read each exchange from top to bottom. Select a scenario to see when the reducer runs and how the client recovers.",
    "The dashed lines show replies. Orange marks a failed exchange. After a lost reply, the client must retry with the same ID, caller and input.",
    [
        (
            "Participants",
            [
                cli,
                engine,
                reducer,
                node(
                    "Store",
                    "SQLite or DynamoDB",
                    "index.ts#L24",
                    "The store exposes get, list and conditional insert. The version, receipt and successful attempt share a transaction.",
                    "db",
                ),
            ],
        )
    ],
    steps,
)

diagram(
    "audit",
    "Audit and replay",
    REL,
    "An operator signs a history checkpoint. A reviewer can verify the export offline, then independently replay the recorded commands.",
    "The signer must trust the first export. A hash chain alone cannot detect replacement of the whole history. Automatic signing and immutable retention are planned.",
    [
        (
            "Operator · create a checkpoint",
            [
                export,
                node(
                    "Inspect chain",
                    "Versions and hashes",
                    "index.ts#L142",
                    "Recompute each hash and check the previous link. Reject missing versions, mixed actor IDs and duplicate command IDs.",
                    "shield",
                ),
                sign,
            ],
        ),
        (
            "Reviewer · verify the export",
            [
                node(
                    "Trusted inputs",
                    "Public key + proof",
                    "index.ts#L170",
                    "Obtain the latest checkpoint and public key independently. The reviewer also checks that the actor is the intended subject.",
                    "file",
                ),
                verify,
                node(
                    "Match the head",
                    "Actor, version, hash",
                    "index.ts#L185",
                    "Compare the verified checkpoint to the recomputed head. A mismatch fails verification. This does not validate caller identity.",
                    "shield",
                ),
            ],
        ),
        (
            "Developer · replay without changing live state",
            [
                node(
                    "Initial state",
                    "Matching code",
                    "index.ts#L188",
                    "Supply the same reducer version and initial state. ActorPort does not download historical code.",
                    "file",
                ),
                reducer,
                node(
                    "Replay result",
                    "Per-version check",
                    "index.ts#L198",
                    "Stop at a chosen version. Compare the digest of each computed state with the stored state. External effects are not sandboxed.",
                    "shield",
                ),
            ],
        ),
    ],
)

diagram(
    "observability",
    "Observability",
    DEV,
    "Optional instrumentation in the development branch separates command diagnostics, infrastructure metrics and operational alerts.",
    "The dashboard is opt-in. A hard crash may prevent a completion event. Reconcile intake and outcome records before drawing conclusions from missing telemetry.",
    [
        (
            "Observed worker · embedded metrics",
            [
                node(
                    "Lambda",
                    "Command attempt",
                    "cdk.ts#L89",
                    "With observability enabled, the handler passes cloudObserver to the dispatcher.",
                    "lambda",
                ),
                node(
                    "CommandTrace",
                    "Phase durations",
                    "telemetry.ts",
                    "Record one terminal outcome with read, reducer and commit durations. Observer errors do not change the committed result.",
                ),
                node(
                    "CloudWatch",
                    "Embedded metrics",
                    "exporters.ts",
                    "The worker writes structured events. FunctionName is the only metric dimension. Raw command bodies and caller labels are excluded.",
                    "cw",
                ),
                node(
                    "Dashboard",
                    "Eight graphs",
                    "monitoring.ts",
                    "Inspect latency percentiles, retry counts, memory and capacity alongside Lambda errors and throttles.",
                    "cw",
                ),
            ],
        ),
        (
            "Operator notifications",
            [
                node(
                    "Native metrics",
                    "Errors and throttles",
                    "monitoring.ts",
                    "Native Lambda metrics can reveal invocation failures even when no command event reached the exporter.",
                    "cw",
                ),
                node(
                    "Five alarms",
                    "1 or 2 periods",
                    "monitoring.ts",
                    "Errors, throttles and command failures need two bad minutes out of three. Unresolved attempts and integrity failures trigger on one affected minute.",
                    "cw",
                ),
                node(
                    "Amazon SNS",
                    "Optional topic",
                    "monitoring.ts",
                    "Alarm actions are attached only when a topic is supplied. Confirm subscriptions and test delivery separately.",
                    "sns",
                ),
            ],
        ),
        (
            "Other diagnostic paths · independently configured",
            [
                node(
                    "Local CLI",
                    "JSON on stderr",
                    "cli.ts",
                    "Set ACTORPORT_TELEMETRY=stderr for local commands. JSON results remain on stdout.",
                    "terminal",
                ),
                node(
                    "OpenTelemetry",
                    "SDK observer",
                    "exporters.ts",
                    "The application provides a tracer and configures sampling, batching and transport. The observer records a completion span.",
                ),
                node(
                    "Inspector",
                    "Offline HTML",
                    "inspector.ts",
                    "A read-only snapshot compares recorded versions and attempts. Masking hides values on screen, but the file still contains unencrypted state.",
                    "file",
                ),
            ],
            False,
        ),
    ],
)

diagram(
    "security",
    "Security boundaries",
    DEV,
    "A retained stack in the development branch requires a trusted identity configuration. The disposable preview has different trust assumptions.",
    "The development worker derives tenant and subject from verified claims. The published preview trusts the caller label. Never treat that label as authenticated identity.",
    [
        (
            "Invocation boundary",
            [
                node(
                    "Client",
                    "IAM credentials + JWT",
                    "identity.ts#L40",
                    "The application supplies a signed access token for the dedicated audience. The AWS identity needs permission to invoke the function.",
                    "terminal",
                ),
                node(
                    "AWS IAM",
                    "InvokeFunction",
                    "cdk.ts",
                    "The platform checks invocation permissions before the actor handler runs. Application-level grants are evaluated inside the handler.",
                    "iam",
                ),
                node(
                    "Lambda",
                    "Retained worker",
                    "cdk.ts#L98",
                    "This handler authorizes the event before calling the dispatcher. A rejected command does not enter the reducer.",
                    "lambda",
                ),
            ],
        ),
        (
            "Inside the worker",
            [
                node(
                    "Trusted JWKS",
                    "HTTPS endpoint",
                    "identity.ts#L12",
                    "Configure the issuer, audience and public key endpoint at deployment. The client cannot choose the endpoint.",
                    "shield",
                ),
                node(
                    "JWT checks",
                    "RS256 and claims",
                    "identity.ts#L126",
                    "Check signature, token lifetime, issuer and dedicated audience. Reject a shared audience.",
                ),
                node(
                    "Actor grant",
                    "Operation + actor",
                    "identity.ts#L126",
                    "Check exact permissions for the target operation and actor. History access and attempt access are distinct.",
                    "shield",
                ),
            ],
        ),
        (
            "Data boundary",
            [
                node(
                    "Principal",
                    "Verified claims",
                    "identity.ts#L30",
                    "Build the caller digest from the configured issuer, tenant and subject. Ignore body-supplied caller labels.",
                ),
                node(
                    "Tenant key",
                    "tenant:<tenant>/<id>",
                    "identity.ts#L27",
                    "The qualified actor ID scopes storage operations. Migrating existing records requires an explicit cutover.",
                    "db",
                ),
                node(
                    "TenantHistory",
                    "Protected table",
                    "cdk.ts#L68",
                    "The retained CDK stack uses a separate DynamoDB table with recovery and deletion protection. This is logical partitioning, not a separate database per tenant.",
                    "dynamodb",
                ),
            ],
        ),
    ],
)

diagram(
    "planned",
    "Planned extensions",
    PLAN,
    "These design targets are under consideration for ActorPort 1.0. The arrows show proposed responsibilities and do not describe the published SDK.",
    "Each path needs failure testing. A database transaction cannot atomically write an external object, sign a checkpoint or deliver an external effect.",
    [
        (
            "Large payloads · proposed lifecycle",
            [
                node(
                    "Object storage",
                    "Versioned S3 object",
                    "v1.md#L12",
                    "Store the payload before publishing its reference. Verify the digest and version before accepting the object.",
                    "s3",
                ),
                node(
                    "Commit reference",
                    "Version and digest",
                    "v1.md#L12",
                    "Commit a verified reference with the actor transition. Avoid partially visible state after an interrupted upload.",
                    "db",
                ),
                node(
                    "Reconciliation",
                    "Orphan collection",
                    "v1.md#L12",
                    "After a grace period, identify unreferenced objects and check references again before cleanup.",
                    "file",
                ),
            ],
        ),
        (
            "Independent retention · future automation",
            [
                node(
                    "Audit record",
                    "Pending checkpoint",
                    "v1.md#L10",
                    "Link attempts to the committed transition. Track the delay between a commit and independent confirmation.",
                    "file",
                ),
                node(
                    "Signing authority",
                    "Separate control",
                    "v1.md#L10",
                    "Use a separate authority to sign checkpoints. The preview requires a manual signature.",
                    "shield",
                ),
                node(
                    "Immutable copy",
                    "Independent custody",
                    "v1.md#L10",
                    "Preserve the latest trusted checkpoint independently. Check for missing versions and truncated history.",
                    "db",
                ),
            ],
        ),
        (
            "Actor delivery · proposed recovery path",
            [
                node(
                    "Sender",
                    "Commit pending work",
                    "v1.md#L12",
                    "Record pending work and the sender’s state transition together.",
                ),
                node(
                    "Delivery worker",
                    "Retry and schedule",
                    "v1.md#L12",
                    "Retry delivery after interruption. Apply backpressure and preserve command identity.",
                ),
                node(
                    "Recipient",
                    "Deduplicate effects",
                    "v1.md#L12",
                    "Demonstrate one effective transition across redelivery, including recovery while the recipient is idle.",
                    "shield",
                ),
            ],
        ),
    ],
)
