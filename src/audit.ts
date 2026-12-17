import { createHash, createPublicKey, verify } from "node:crypto";
import { KMSClient, SignCommand } from "@aws-sdk/client-kms";
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
} from "@aws-sdk/client-s3";
import { canonical, digest, inspect, validateId, type Entry } from "./index";

type Head = ReturnType<typeof inspect>;
export type ArchiveProof = Head & { signature: string };
export interface ArchiveConfig {
  bucket: string;
  keyArn: string;
  retentionDays: number;
  owner?: string;
}
const algorithm = "RSASSA_PKCS1_V1_5_SHA_256";
const message = (head: Head) =>
  Buffer.from("ActorPort/checkpoint/v1\n" + canonical(head));

/** The expected head must come from independently trusted evidence. */
export function verifyArchivedHistory(
  entries: Entry[],
  proof: ArchiveProof,
  trustedPublicKeyPem: string,
  expectedHead: Head,
): Head {
  const actual = inspect(entries);
  const { signature, ...head } = proof;
  if (
    canonical(head) !== canonical(actual) ||
    canonical(head) !== canonical(expectedHead)
  )
    throw Error("Unexpected archive head");
  const key = createPublicKey(trustedPublicKeyPem);
  const bytes = Buffer.from(signature, "base64");
  if (
    key.asymmetricKeyType !== "rsa" ||
    bytes.toString("base64") !== signature ||
    !verify("sha256", message(head), key, bytes)
  )
    throw Error("Invalid archive signature");
  return actual;
}

export async function archiveEntry(
  entry: Entry,
  config: ArchiveConfig,
  kms: Pick<KMSClient, "send">,
  s3: Pick<S3Client, "send">,
) {
  const { hash, ...data } = entry;
  const { actor, version, previous } = data;
  validateId(actor);
  if (
    !Number.isSafeInteger(version) ||
    version < 1 ||
    digest(data) !== hash ||
    (version === 1
      ? previous !== ""
      : typeof previous !== "string" || !/^[a-f0-9]{64}$/.test(previous))
  )
    throw Error("Invalid transition");
  if (
    !Number.isSafeInteger(config.retentionDays) ||
    config.retentionDays < 1 ||
    config.retentionDays > 36500
  )
    throw Error("Invalid retention");
  if (config.owner !== undefined && !/^\d{12}$/.test(config.owner))
    throw Error("Invalid archive owner");
  const head = { actor, version, hash };
  const signed = await kms.send(
    new SignCommand({
      KeyId: config.keyArn,
      SigningAlgorithm: algorithm,
      MessageType: "DIGEST",
      Message: createHash("sha256").update(message(head)).digest(),
    }),
  );
  if (
    !signed.Signature?.length ||
    signed.KeyId !== config.keyArn ||
    signed.SigningAlgorithm !== algorithm
  )
    throw Error("Unexpected KMS response");
  const proof = {
    ...head,
    signature: Buffer.from(signed.Signature).toString("base64"),
  };
  const body = canonical(proof);
  const target = {
    Bucket: config.bucket,
    ...(config.owner ? { ExpectedBucketOwner: config.owner } : {}),
    Key:
      "checkpoints/" +
      digest(actor) +
      "/" +
      String(version).padStart(16, "0") +
      ".json",
  };
  let versionId: string | undefined;
  try {
    const result = await s3.send(
      new PutObjectCommand({
        ...target,
        Body: body,
        ContentType: "application/json",
        IfNoneMatch: "*",
        ChecksumSHA256: createHash("sha256").update(body).digest("base64"),
        ...(config.owner
          ? {}
          : {
              ObjectLockMode: "COMPLIANCE" as const,
              ObjectLockRetainUntilDate: new Date(
                Date.now() + config.retentionDays * 86400000,
              ),
            }),
      }),
    );
    if (!result.VersionId || result.VersionId === "null")
      throw Error("Missing archive version");
    versionId = result.VersionId;
  } catch (error) {
    // Deterministic RSA signatures allow an exact comparison after a lost reply.
    if ((error as { name?: string })?.name !== "PreconditionFailed")
      throw error;
  }
  const stored = await s3.send(
    new GetObjectCommand({ ...target, VersionId: versionId }),
  );
  const saved = await stored.Body?.transformToString();
  if (
    !stored.VersionId ||
    stored.VersionId === "null" ||
    (versionId && stored.VersionId !== versionId) ||
    saved !== body ||
    stored.ObjectLockMode !== "COMPLIANCE" ||
    !stored.ObjectLockRetainUntilDate ||
    !(stored.ObjectLockRetainUntilDate.getTime() > Date.now()) ||
    (config.owner &&
      !(
        stored.LastModified &&
        stored.ObjectLockRetainUntilDate.getTime() >=
          stored.LastModified.getTime() + config.retentionDays * 86400000 - 1000
      ))
  )
    throw Error("Archive conflict or missing retention");
  return {
    proof,
    key: target.Key,
    versionId: stored.VersionId,
    retainUntil: stored.ObjectLockRetainUntilDate,
  };
}

type StreamRecord = {
  eventName: string;
  dynamodb?: { NewImage?: Record<string, { S?: string }> };
};
export async function archiveBatch(
  records: StreamRecord[],
  config: ArchiveConfig,
  kms: Pick<KMSClient, "send">,
  s3: Pick<S3Client, "send">,
) {
  for (const record of records) {
    if (record.eventName !== "INSERT") continue;
    const image = record.dynamodb?.NewImage;
    const k = image?.k?.S;
    if (!k) throw Error("Missing stream image");
    if (!k.startsWith("v")) continue;
    let entry: Entry;
    try {
      entry = JSON.parse(image?.data?.S ?? "null");
    } catch {
      throw Error("Invalid stream JSON");
    }
    if (
      !entry ||
      entry.actor !== image?.actor?.S ||
      k !== "v" + String(entry.version).padStart(16, "0")
    )
      throw Error("Stream key mismatch");
    await archiveEntry(entry, config, kms, s3);
  }
}

const kms = new KMSClient({});
const s3 = new S3Client({});
export async function handler(event: { Records: StreamRecord[] }) {
  return archiveBatch(
    event.Records,
    {
      keyArn: process.env.SIGNING_KEY!,
      owner: process.env.ARCHIVE_OWNER,
      bucket: process.env.ARCHIVE_BUCKET!,
      retentionDays: Number(process.env.RETENTION_DAYS),
    },
    kms,
    s3,
  );
}

export async function verifyPinnedCheckpoint(
  entries: Entry[],
  pin: { bucket: string; owner: string; versionId: string },
  trustedPublicKeyPem: string,
  expectedHead: Head,
  s3: Pick<S3Client, "send">,
) {
  const { bucket, owner, versionId } = pin;
  if (!/^\d{12}$/.test(owner) || !versionId || versionId === "null" || !bucket)
    throw Error("Invalid checkpoint pin");
  const key =
    "checkpoints/" +
    digest(expectedHead.actor) +
    "/" +
    String(expectedHead.version).padStart(16, "0") +
    ".json";
  const result = await s3.send(
    new GetObjectCommand({
      Bucket: bucket,
      Key: key,
      ExpectedBucketOwner: owner,
      VersionId: versionId,
    }),
  );
  if (
    result.VersionId !== versionId ||
    result.ObjectLockMode !== "COMPLIANCE" ||
    !(Number(result.ObjectLockRetainUntilDate) > Date.now())
  )
    throw Error("Checkpoint version or retention mismatch");
  const body = await result.Body?.transformToString();
  if (!body) throw Error("Missing archived proof");
  const proof = JSON.parse(body);
  if (canonical(proof) !== body) throw Error("Noncanonical proof");
  return verifyArchivedHistory(
    entries,
    proof,
    trustedPublicKeyPem,
    expectedHead,
  );
}
