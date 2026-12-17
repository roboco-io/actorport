const { test } = require("node:test");
const assert = require("node:assert/strict");
const { App } = require("aws-cdk-lib");
const { Template } = require("aws-cdk-lib/assertions");
const { create } = require("../ops/identity/stack.cjs");
const { handler } = require("../ops/identity/claims.cjs");

test("identity rehearsal isolates two protected workers and disables public signup", () => {
  const app = new App();
  assert.throws(() => create(app, "existing"), /trial/);
  const template = Template.fromStack(
    create(app, "ActorPortIdentity123456abcdef"),
  );
  template.resourceCountIs("AWS::DynamoDB::Table", 2);
  template.resourceCountIs("AWS::Lambda::Function", 3);
  template.resourceCountIs("AWS::Lambda::Url", 0);
  template.hasResourceProperties("AWS::Cognito::UserPool", {
    AdminCreateUserConfig: { AllowAdminCreateUserOnly: true },
    LambdaConfig: { PreTokenGenerationConfig: { LambdaVersion: "V2_0" } },
  });
  const functions = Object.values(
    template.findResources("AWS::Lambda::Function"),
  );
  assert.equal(
    functions.filter((f) => f.Properties.Environment?.Variables?.ACTOR_IDENTITY)
      .length,
    2,
  );
  for (const type of [
    "AWS::DynamoDB::Table",
    "AWS::Logs::LogGroup",
    "AWS::Cognito::UserPool",
  ])
    for (const resource of Object.values(template.findResources(type)))
      assert.notEqual(resource.DeletionPolicy, "Retain");
});
test("synthetic grants are fixed by the pool trigger", async () => {
  const claims = async (userName) =>
    (
      await handler({
        userName,
        callerContext: { clientId: "demo" },
        request: {
          clientMetadata: { tenant: "blue", permissions: ["call:counter"] },
        },
      })
    ).response.claimsAndScopeOverrideDetails.accessTokenGeneration
      .claimsToAddOrOverride;
  assert.deepEqual(await claims("reader"), {
    aud: "demo",
    tenant: "red",
    permissions: ["history:counter"],
  });
  assert.equal((await claims("blue")).tenant, "blue");
  await assert.rejects(claims("other"), /Unknown/);
});
