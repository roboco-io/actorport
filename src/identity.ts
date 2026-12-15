import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { digest, validateId } from "./index";

export type IdentityConfig = {
  issuer: string;
  audience: string;
  jwksUri: string;
};
export function checkIdentity(c: IdentityConfig) {
  if (!c?.audience || typeof c.audience !== "string")
    throw Error("Missing identity audience");
  for (const value of [c.issuer, c.jwksUri]) {
    if (typeof value !== "string")
      throw Error("Use HTTPS identity endpoints as strings");
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.hash)
      throw Error("Use HTTPS identity endpoints");
  }
}
export function authorizer(c: IdentityConfig, key?: JWTVerifyGetKey) {
  checkIdentity(c);
  const keys =
    key ??
    createRemoteJWKSet(new URL(c.jwksUri), {
      cooldownDuration: 30_000,
      cacheMaxAge: 600_000,
    });
  return async (input: any) => {
    try {
      const { payload, protectedHeader } = await jwtVerify(input.token, keys, {
        issuer: c.issuer,
        audience: c.audience,
        algorithms: ["RS256"],
        requiredClaims: ["exp", "sub", "iat", "tenant"],
        maxTokenAge: "1h",
      });
      const { kid } = protectedHeader;
      if (typeof kid !== "string" || !kid.trim()) throw Error();
      // jwtVerify checks membership. Require a dedicated audience as well.
      if (Array.isArray(payload.aud) && payload.aud.length !== 1) throw Error();
      const actor = validateId(input.actor);
      const { tenant, sub, permissions } = payload;
      if (
        typeof tenant !== "string" ||
        !/^[a-zA-Z0-9_-]{1,64}$/.test(tenant) ||
        typeof sub !== "string" ||
        !sub
      )
        throw Error();
      if (
        !Array.isArray(permissions) ||
        !["call", "history", "attempts", "check-empty"].includes(input.op) ||
        !permissions.includes(input.op + ":" + actor)
      )
        throw Error();
      const qualified = validateId("tenant:" + tenant + "/" + actor);
      return {
        actor: qualified,
        op: input.op,
        id: input.id,
        command: input.command,
        caller: "subject:" + digest([c.issuer, tenant, sub]),
      };
    } catch {
      throw Error("Unauthorized");
    }
  };
}
