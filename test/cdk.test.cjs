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

test("a string disposable flag cannot bypass retained stack safeguards", () => {
  const assert = require("node:assert/strict");
  const stack = new Stack(new App(), "Cutover");
  assert.throws(
    () =>
      new ActorPort(stack, "Actors", {
        entry: "examples/actor.ts",
        disposable: "false",
      }),
    /disposable must be a boolean/,
  );
  assert.equal(stack.node.findChild("Actors").node.children.length, 0);
});

test("retained cutover binds the worker to a separate table", () => {
  const assert = require("node:assert/strict");
  function synth(options) {
    const stack = new Stack(new App(), "Cutover");
    new ActorPort(stack, "Actors", { entry: "examples/actor.ts", ...options });
    const template = Template.fromStack(stack);
    template.resourceCountIs("AWS::DynamoDB::Table", 1);
    const [table] = Object.keys(template.findResources("AWS::DynamoDB::Table"));
    template.hasResourceProperties("AWS::Lambda::Function", {
      Environment: { Variables: { ACTOR_TABLE: { Ref: table } } },
    });
    return table;
  }
  const preview = synth({ disposable: true });
  const retained = synth({
    disposable: false,
    identity: {
      issuer: "https://example.org",
      audience: "ap",
      jwksUri: "https://example.org/keys",
    },
  });
  assert.notEqual(retained, preview);
});

test("the worker receives only the validated identity fields", () => {
  const assert = require("node:assert/strict");
  const stack = new Stack(new App(), "IdentityFields");
  const expected = {
    issuer: "https://example.org",
    audience: "ap",
    jwksUri: "https://example.org/keys",
  };
  new ActorPort(stack, "Actors", {
    entry: "examples/actor.ts",
    identity: {
      ...expected,
      clientSecret: "unused",
      toJSON() {
        return { ...this, audience: "other-service" };
      },
    },
  });
  const template = Template.fromStack(stack);
  const [worker] = Object.values(template.findResources("AWS::Lambda::Function"));
  const variables = worker.Properties.Environment.Variables;
  assert.deepEqual(JSON.parse(variables.ACTOR_IDENTITY), expected);
});

test("a blank audience stops retained deployment before resource creation", () => {
  const assert = require("node:assert/strict");
  const stack = new Stack(new App(), "BlankAudience");
  assert.throws(
    () =>
      new ActorPort(stack, "Actors", {
        entry: "examples/actor.ts",
        identity: {
          issuer: "https://example.org",
          audience: " \t\u00a0",
          jwksUri: "https://example.org/keys",
        },
      }),
    /Missing identity audience/,
  );
  assert.equal(stack.node.findChild("Actors").node.children.length, 0);
});

test("a missing JWKS host stops deployment before resource creation", () => {
  const assert = require("node:assert/strict");
  const stack = new Stack(new App(), "MissingHost");
  assert.throws(
    () =>
      new ActorPort(stack, "Actors", {
        entry: "examples/actor.ts",
        identity: {
          issuer: "https://example.org",
          audience: "ap",
          jwksUri: "https:///keys",
        },
      }),
    /HTTPS identity endpoints/,
  );
  assert.equal(stack.node.findChild("Actors").node.children.length, 0);
});

test("invalid identity settings cannot silently disable disposable worker authentication", () => {
  const assert = require("node:assert/strict");
  const stack = new Stack(new App(), "InvalidIdentity");
  for (const [i, identity] of [false, null, "", 0].entries()) {
    const id = "Actors" + i;
    assert.throws(
      () =>
        new ActorPort(stack, id, {
          entry: "examples/actor.ts",
          disposable: true,
          identity,
        }),
      /identity/i,
    );
    assert.equal(stack.node.findChild(id).node.children.length, 0);
  }
});
