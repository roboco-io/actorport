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

Grant only the required clients permission to invoke the Lambda. Include the signed JWT in the invocation's token field. Use RS256, an exact issuer and audience, a nonempty subject, an expiration, an issued-at time within the last hour, a tenant slug up to 64 characters and a permissions array. For example, the issuer can grant `["call:counter","history:counter"]`. Reading attempts requires `attempts:counter`. Each permission names an exact actor. The combined tenant, slash and actor name must fit 200 characters. Never log tokens.

The worker takes the tenant and subject from verified claims and ignores caller and tenant fields supplied separately. It qualifies the actor ID with the tenant and stores a digest of issuer, tenant and subject as the caller. Retain the identity mapping in the identity system. Use a new table for migration. A legacy unqualified ID can collide with a qualified ID, so never switch an existing preview table to shared access in place.

Retained stacks enable deletion protection and point-in-time recovery. Test the restore procedure before accepting live data. Current tests cover signed tokens with local keys, authorization decisions and the synthesized template. Remote key rotation and deployed identity integration remain unverified.
