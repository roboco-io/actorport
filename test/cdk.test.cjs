const { App, Stack } = require("aws-cdk-lib");
const { Template } = require("aws-cdk-lib/assertions");
const { ActorPort } = require("../dist/cdk");
const { test } = require("node:test");
test("the standalone construct retains data and assigns 2048 MiB", () => {
  const stack = new Stack(new App(), "Check");
  new ActorPort(stack, "Test", {
    entry: "examples/actor.ts",
    identity: {
      issuer: "https://example.org",
      audience: "ap",
      jwksUri: "https://example.org/keys",
    },
  });
  const template = Template.fromStack(stack);
  template.hasResource("AWS::DynamoDB::Table", { DeletionPolicy: "Retain" });
  template.hasResourceProperties("AWS::Lambda::Function", { MemorySize: 2048 });
  template.hasResourceProperties("AWS::DynamoDB::Table", {
    DeletionProtectionEnabled: true,
    PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true },
  });
  template.resourceCountIs("AWS::Lambda::Url", 0);
});
test("a retained deployment requires a trusted identity provider", () => {
  const assert = require("node:assert/strict");
  const stack = new Stack(new App(), "MissingIdentity");
  assert.throws(
    () => new ActorPort(stack, "Invalid", { entry: "examples/actor.ts" }),
    /identity/,
  );
});
