import { createHash } from "node:crypto";
import {
  GetObjectCommand,
  PutObjectCommand,
  type S3Client,
} from "@aws-sdk/client-s3";
import { digest, validateId } from "./index";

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
function objectKey(actor: string, sha256: string) {
  return "actorport/v1/" + digest(validateId(actor)) + "/" + sha256;
}
export class S3Payloads {
  private readonly bucket: string;
  private readonly maxBytes: number;
  constructor(
    private readonly client: Pick<S3Client, "send">,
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
  private validate(actor: string, ref: PayloadRef) {
    requireVersion(ref.versionId);
    if (
      ref.bucket !== this.bucket ||
      !/^[0-9a-f]{64}$/.test(ref.sha256) ||
      ref.key !== objectKey(actor, ref.sha256)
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
      key: objectKey(actor, sha256),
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
