import { isUtf8 } from "node:buffer";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { canonical, digest, validateId } from "./index";

const maxTokenAgeSeconds = 3600;

export type IdentityConfig = {
  issuer: string;
  audience: string;
  jwksUri: string;
};
export function checkIdentity(c: IdentityConfig) {
  if (typeof c?.audience !== "string" || !c.audience.trim())
    throw Error("Missing identity audience");
  for (const value of [c.issuer, c.jwksUri]) {
    if (typeof value !== "string")
      throw Error("Use HTTPS identity endpoints as strings");
    // URL can infer a missing host and hide empty userinfo or fragments.
    const authority = /^https:\/\/([^/?#]+)/i.exec(value)?.[1];
    if (!authority || authority.includes("@") || /[#\\\x00-\x20]/.test(value))
      throw Error("Use HTTPS identity endpoints");
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.hash)
      throw Error("Use HTTPS identity endpoints");
  }
}
function qualify(tenant: string, actor: string) {
  return validateId("tenant:" + tenant + "/" + actor);
}
function qualifyPrincipal(tenant: unknown, sub: unknown, actor: string) {
  if (
    typeof tenant !== "string" ||
    !/^[a-zA-Z0-9_-]{1,64}$/.test(tenant) ||
    typeof sub !== "string" ||
    !sub.trim()
  )
    throw Error();
  return qualify(tenant, actor);
}
export function authorizer(config: IdentityConfig, key?: JWTVerifyGetKey) {
  // Bind verification and caller hashing to the same settings as the key cache.
  const c = {
    issuer: config?.issuer,
    audience: config?.audience,
    jwksUri: config?.jwksUri,
  };
  checkIdentity(c);
  const keys =
    key ??
    createRemoteJWKSet(new URL(c.jwksUri), {
      cooldownDuration: 30_000,
      cacheMaxAge: 600_000,
    });
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const dedicatedAudience = (aud: unknown) =>
    aud === c.audience ||
    (Array.isArray(aud) && aud.length === 1 && aud[0] === c.audience);
  const hasGrant = (permissions: unknown, required: string) =>
    Array.isArray(permissions) &&
    permissions.every((grant) => typeof grant === "string") &&
    permissions.includes(required);
  // Reject malformed encodings before a fetch can start the JWKS cooldown.
  const resolveKey =
    (required: string, actor: string): JWTVerifyGetKey =>
    (header, token) => {
      if (typeof header.kid !== "string" || !header.kid.trim()) throw Error();
      // The decoder also accepts padding and non-URL characters.
      for (const field of ["protected", "payload", "signature"] as const) {
        const part = token[field];
        if (typeof part !== "string" || !part) throw Error();
        const bytes = Buffer.from(part, "base64url");
        if (bytes.toString("base64url") !== part) throw Error();
        // RS256 signatures span the modulus. jose requires at least 2048 bits.
        if (field === "signature" && bytes.length < 256) throw Error();
        if (field === "protected" && !isUtf8(bytes)) throw Error();
        if (field === "payload") {
          // Unverified claims can only reject a request, never authorize it.
          const claims = JSON.parse(decoder.decode(bytes));
          const now = Math.floor(Date.now() / 1000);
          // JSON.parse can turn large exponents into infinite timestamps.
          if (
            !claims ||
            typeof claims !== "object" ||
            Array.isArray(claims) ||
            claims.iss !== c.issuer ||
            !dedicatedAudience(claims.aud) ||
            !hasGrant(claims.permissions, required) ||
            !Number.isFinite(claims.iat) ||
            !Number.isFinite(claims.exp) ||
            claims.exp <= now ||
            claims.iat > now ||
            now - claims.iat > maxTokenAgeSeconds ||
            ("nbf" in claims &&
              (!Number.isFinite(claims.nbf) || claims.nbf > now))
          )
            throw Error();
          qualifyPrincipal(claims.tenant, claims.sub, actor);
        }
      }
      return keys(header, token);
    };
  return async (input: any) => {
    try {
      // Reject malformed targets before a key lookup can start the cooldown.
      const actor = validateId(input.actor);
      // Reserve space for at least a one-character tenant before key lookup.
      qualify("a", actor);
      const op = input.op;
      if (
        ![
          "call",
          "history",
          "attempts",
          "check-empty",
          "check-receipts",
        ].includes(op)
      )
        throw Error();
      const id = op === "call" ? validateId(input.id) : input.id;
      let command = input.command;
      // Reject commands that cannot be hashed before starting a key refresh.
      if (op === "call") {
        canonical(command);
        command = structuredClone(command);
      }
      const page = op === "history" ? structuredClone(input.page) : undefined;
      const required = op + ":" + actor;
      const { payload } = await jwtVerify(
        input.token,
        resolveKey(required, actor),
        {
          issuer: c.issuer,
          audience: c.audience,
          algorithms: ["RS256"],
          requiredClaims: ["exp", "sub", "iat", "tenant"],
          maxTokenAge: maxTokenAgeSeconds,
        },
      );
      // jwtVerify checks membership. Require a dedicated audience as well.
      if (!dedicatedAudience(payload.aud)) throw Error();
      const { tenant, sub, permissions } = payload;
      const qualified = qualifyPrincipal(tenant, sub, actor);
      if (!hasGrant(permissions, required)) throw Error();
      return {
        actor: qualified,
        ...(page === undefined ? {} : { page }),
        op,
        id,
        command,
        caller: "subject:" + digest([c.issuer, tenant, sub]),
      };
    } catch {
      throw Error("Unauthorized");
    }
  };
}
