import { createHash } from "node:crypto";
import {
  DeleteObjectCommand,
  ListObjectVersionsCommand,
  GetObjectCommand,
  PutObjectCommand,
  type S3Client,
} from "@aws-sdk/client-s3";
import { digest, validateId, history, type Store } from "./index";

export type PayloadRef = Readonly<{
  bucket: string;
  key: string;
  versionId: string;
  sha256: string;
  bytes: number;
}>;
function requireVersion(value: unknown): asserts value is string {
  if (typeof value !== "string" || !value || value === "null")
    throw Error("A versioned S3 object is required");
}

export class S3Payloads {
  protected readonly bucket: string;
  private readonly maxBytes: number;
  constructor(
    protected readonly client: Pick<S3Client, "send">,
    config: { bucket: string; maxBytes?: number },
  ) {
    this.bucket = config.bucket;
    this.maxBytes = config.maxBytes ?? 64 * 1024 * 1024;
    if (
      !this.bucket ||
      !Number.isSafeInteger(this.maxBytes) ||
      this.maxBytes < 1
    )
      throw Error("Invalid payload configuration");
  }
  protected prefix(actor: string) {
    return "actorport/v1/" + digest(validateId(actor)) + "/";
  }
  protected validate(actor: string, ref: PayloadRef) {
    requireVersion(ref.versionId);
    if (
      ref.bucket !== this.bucket ||
      !/^[0-9a-f]{64}$/.test(ref.sha256) ||
      ref.key !== this.prefix(actor) + ref.sha256
    )
      throw Error("Invalid payload identity");
    if (
      !Number.isSafeInteger(ref.bytes) ||
      ref.bytes < 0 ||
      ref.bytes > this.maxBytes
    )
      throw Error("Invalid payload size");
  }
  async put(actor: string, bytes: Uint8Array): Promise<PayloadRef> {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength > this.maxBytes)
      throw Error("Invalid payload size");
    const body = Buffer.from(bytes);
    const checksum = createHash("sha256").update(body).digest();
    const sha256 = checksum.toString("hex");
    const info = {
      bucket: this.bucket,
      key: this.prefix(actor) + sha256,
      bytes: body.length,
      sha256,
    };
    let versionId;
    try {
      const result = await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: info.key,
          Body: body,
          IfNoneMatch: "*",
          ChecksumSHA256: checksum.toString("base64"),
        }),
      );
      versionId = result.VersionId;
    } catch (e) {
      // Retry an ambiguous upload only after checking the existing object's actual bytes.
      if (!(e instanceof Error) || e.name !== "PreconditionFailed") throw e;
      versionId = (await this.fetch(info)).versionId;
    }
    requireVersion(versionId);
    return { ...info, versionId };
  }
  private async fetch(info: Omit<PayloadRef, "versionId">, pinned?: string) {
    const { Body, VersionId, ContentLength } = await this.client.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: info.key,
        VersionId: pinned,
      }),
    );
    if (!Body || !("destroy" in Body))
      throw Error("Expected a Node S3 response stream");
    try {
      requireVersion(VersionId);
      if (pinned && pinned !== VersionId) throw Error("S3 version mismatch");
      if (ContentLength !== undefined && ContentLength !== info.bytes)
        throw Error("S3 size mismatch");
      const data = Buffer.alloc(info.bytes);
      let offset = 0;
      for await (const chunk of Body) {
        if (
          !(chunk instanceof Uint8Array) ||
          offset + chunk.byteLength > data.length
        )
          throw Error("S3 size mismatch");
        data.set(chunk, offset);
        offset += chunk.byteLength;
      }
      if (offset !== info.bytes) throw Error("S3 size mismatch");
      if (createHash("sha256").update(data).digest("hex") !== info.sha256)
        throw Error("S3 checksum mismatch");
      return { data, versionId: VersionId };
    } finally {
      Body.destroy();
    }
  }
  async read(actor: string, ref: PayloadRef): Promise<Buffer> {
    const snapshot = { ...ref };
    this.validate(actor, snapshot);
    return (await this.fetch(snapshot, snapshot.versionId)).data;
  }
  // An inventory cannot prove that no concurrent producer is about to commit.
  orphanCandidates(
    actor: string,
    inventory: readonly { ref: PayloadRef; uploadedAt: number }[],
    references: readonly PayloadRef[],
    cutoffMs: number,
  ): PayloadRef[] {
    if (!Number.isSafeInteger(cutoffMs) || cutoffMs < 0)
      throw Error("Invalid cutoff");
    const identity = (ref: PayloadRef) => {
      this.validate(actor, ref);
      return digest([ref.key, ref.versionId]);
    };
    const live = new Set(references.map(identity));
    const candidates: PayloadRef[] = [];
    for (const { ref, uploadedAt } of inventory) {
      if (!Number.isSafeInteger(uploadedAt) || uploadedAt < 0)
        throw Error("Invalid upload time");
      if (!live.has(identity(ref)) && uploadedAt < cutoffMs)
        candidates.push(ref);
    }
    return candidates;
  }
}

const grace = 24 * 60 * 60 * 1000;
const maxAge = 10 * 60 * 1000;
type InventoryItem = { ref: PayloadRef; uploadedAt: number };
export type CleanupReview = Readonly<{
  actor: string;
  bucket: string;
  reviewedAt: number;
  fingerprint: string;
  candidates: readonly PayloadRef[];
}>;
const fence = (r: PayloadRef) => "p" + digest([r.bucket, r.key, r.versionId]);

// Separate namespace: no unmanaged upload can become eligible by default.
export class ManagedS3Payloads extends S3Payloads {
  private readonly db: Store;
  constructor(
    client: Pick<S3Client, "send">,
    config: { store: Store; bucket: string; maxBytes?: number },
  ) {
    super(client, config);
    this.db = config.store;
  }
  protected override prefix(actor: string) {
    return "actorport/managed-v1/" + digest(validateId(actor)) + "/";
  }

  private async protect(
    actor: string,
    ref: PayloadRef,
    choice: "pin" | "tombstone",
  ) {
    const key = fence(ref);
    const decision = { choice, ref };
    if (await this.db.insert(actor, { [key]: decision })) return;
    const stored = await this.db.get(actor, key);
    if (!stored || digest(stored) !== digest(decision))
      throw Error("Payload pin or tombstone conflict");
  }
  override async put(actor: string, bytes: Uint8Array) {
    const ref = await super.put(actor, bytes);
    // No writer receives a commit-ready reference before its durable pin.
    await this.protect(actor, ref, "pin");
    return ref;
  }

  private async inventory(actor: string) {
    const Prefix = this.prefix(actor);
    const versions = new Map<string, InventoryItem>();
    const cursors = new Set<string>();
    let KeyMarker: string | undefined;
    let VersionIdMarker: string | undefined;
    for (;;) {
      const page = await this.client.send(
        new ListObjectVersionsCommand({
          Bucket: this.bucket,
          Prefix,
          KeyMarker,
          VersionIdMarker,
        }),
      );
      if (page.DeleteMarkers?.length || typeof page.IsTruncated !== "boolean")
        throw Error("Invalid payload inventory");
      for (const item of page.Versions ?? []) {
        requireVersion(item.VersionId);
        if (
          !item.Key?.startsWith(Prefix) ||
          !item.LastModified ||
          !Number.isSafeInteger(item.LastModified.getTime()) ||
          item.Size === undefined
        )
          throw Error("Incomplete payload inventory");
        const ref = {
          bucket: this.bucket,
          key: item.Key,
          versionId: item.VersionId,
          sha256: item.Key.slice(Prefix.length),
          bytes: item.Size,
        };
        this.validate(actor, ref);
        if (versions.has(fence(ref))) throw Error("Duplicate payload version");
        versions.set(fence(ref), {
          ref,
          uploadedAt: item.LastModified.getTime(),
        });
      }
      if (!page.IsTruncated) return versions;
      KeyMarker = page.NextKeyMarker;
      VersionIdMarker = page.NextVersionIdMarker;
      if (!KeyMarker?.startsWith(Prefix) || !VersionIdMarker)
        throw Error("Incomplete inventory cursor");
      const cursor = digest([KeyMarker, VersionIdMarker]);
      if (cursors.has(cursor)) throw Error("Repeated inventory cursor");
      cursors.add(cursor);
    }
  }

  private async scan(
    actor: string,
    retained: readonly PayloadRef[],
    reviewedAt: number,
  ): Promise<CleanupReview> {
    const versions = await this.inventory(actor);
    const live = new Set<string>();
    const marks = new Map<string, string>();
    const checkRef = (ref: PayloadRef) => {
      this.validate(actor, ref);
      const id = fence(ref);
      const known = versions.get(id);
      if (!known || digest(known.ref) !== digest(ref))
        throw Error("Missing or inconsistent reference in version inventory");
      live.add(id);
    };
    retained.forEach(checkRef);
    const entries = await history(this.db, actor);
    const prefix = this.prefix(actor);
    function visit(value: unknown) {
      if (!value || typeof value !== "object") return;
      if (
        "key" in value &&
        typeof value.key === "string" &&
        value.key.startsWith(prefix)
      )
        checkRef(value as PayloadRef);
      else Object.values(value).forEach(visit);
    }
    entries.forEach(visit);
    const fences = await this.db.list(actor, "p", false, (key, row) => {
      this.validate(actor, row.ref);
      if (fence(row.ref) !== key || !["pin", "tombstone"].includes(row.choice))
        throw Error("Invalid payload fence");
      if (row.choice === "pin") checkRef(row.ref);
      else if (live.has(key)) throw Error("Tombstoned live reference");
      marks.set(key, row.choice);
    });
    if (marks.size !== fences.length) throw Error("Incomplete fence inventory");
    const candidates: PayloadRef[] = [];
    for (const [id, { ref, uploadedAt }] of versions) {
      if (uploadedAt < reviewedAt - grace && !live.has(id))
        candidates.push(ref);
    }
    const fingerprint = digest({
      versions: [...versions],
      live: [...live].sort(),
      marks: [...marks],
      head: entries.at(-1)?.hash ?? null,
    });
    return { actor, bucket: this.bucket, reviewedAt, fingerprint, candidates };
  }
  review(actor: string, retained: readonly PayloadRef[] = []) {
    return this.scan(actor, structuredClone(retained), Date.now());
  }

  async collect(
    actor: string,
    approved: CleanupReview,
    retained: readonly PayloadRef[] = [],
  ) {
    const manifest = structuredClone(approved);
    const age = Date.now() - manifest.reviewedAt;
    if (!Number.isSafeInteger(manifest.reviewedAt) || age < 0 || age > maxAge)
      throw Error("Stale review");
    const current = await this.scan(
      actor,
      structuredClone(retained),
      manifest.reviewedAt,
    );
    if (digest(current) !== digest(manifest)) throw Error("Stale review");
    for (const ref of current.candidates) await this.read(actor, ref);
    for (const ref of current.candidates) {
      if (Date.now() - manifest.reviewedAt > maxAge)
        throw Error("Stale review");
      await this.protect(actor, ref, "tombstone");
      const result = await this.client.send(
        new DeleteObjectCommand({
          Bucket: this.bucket,
          Key: ref.key,
          VersionId: ref.versionId,
        }),
      );
      if (result.VersionId !== ref.versionId || result.DeleteMarker)
        throw Error("Unexpected deletion response");
    }
    return current.candidates.length;
  }
}
