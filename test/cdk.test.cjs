const { App, Stack } = require("aws-cdk-lib");
const { Template } = require("aws-cdk-lib/assertions");
const { ActorPort } = require("../dist/cdk");
const { test } = require("node:test");
test("the standalone construct retains data and assigns 2048 MiB", () => {
  const stack = new Stack(new App(), "Check");
  new ActorPort(stack, "Test", { entry: "examples/actor.ts" });
  const template = Template.fromStack(stack);
  template.hasResource("AWS::DynamoDB::Table", { DeletionPolicy: "Retain" });
  template.hasResourceProperties("AWS::Lambda::Function", { MemorySize: 2048 });
  template.resourceCountIs("AWS::Lambda::Url", 0);
});
