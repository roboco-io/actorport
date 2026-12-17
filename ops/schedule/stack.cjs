const c = require("aws-cdk-lib");
const { ActorPort } = require("../../dist/cdk");
const { DeliverySchedule } = require("../../dist/schedule");
const fs = require("node:fs");
const app = new c.App();
const { name, end } = JSON.parse(
  fs.readFileSync(".actorport/dispatch/config.json", "utf8"),
);
if (
  !/^ActorPortTimer[a-f0-9]{12}$/.test(name) ||
  !Number.isSafeInteger(end) ||
  end > Date.now() + 1200000
)
  throw Error("Check the bounded test plan");
const stack = new c.Stack(app, name, { env: { region: "ap-northeast-2" } });
const actor = new ActorPort(stack, "Trial", {
  entry: "examples/delivery/actor.ts",
  memoryMiB: 512,
  disposable: true,
});
const driver = new DeliverySchedule(stack, "Timers", {
  table: actor.table,
  senders: ["demo"],
  routes: "examples/delivery/routes.ts",
  end: new Date(end),
});
for (const [id, value] of Object.entries({
  Table: actor.table.tableName,
  Worker: actor.worker.functionName,
  Dispatcher: driver.worker.functionName,
}))
  new c.CfnOutput(stack, id, { value });
