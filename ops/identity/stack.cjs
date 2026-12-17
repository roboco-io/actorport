const c = require("aws-cdk-lib");
const { ActorPort } = require("../../dist/cdk");
const fs = require("node:fs");
const { join } = require("node:path");
const { aws_cognito: cp, aws_lambda: l, aws_logs: logs } = c;
function create(app, name) {
  if (!/^ActorPortIdentity[a-f0-9]{12}$/.test(name))
    throw Error("Invalid trial name");
  const stack = new c.Stack(app, name, { env: { region: "ap-northeast-2" } });
  c.Tags.of(stack).add("ActorPortIdentityTrial", name);
  const claims = new l.Function(stack, "Claims", {
    code: l.Code.fromInline(
      fs.readFileSync(join(__dirname, "claims.cjs"), "utf8"),
    ),
    runtime: l.Runtime.NODEJS_24_X,
    timeout: c.Duration.seconds(5),
    handler: "index.handler",
    logGroup: new logs.LogGroup(stack, "Logs", {
      removalPolicy: c.RemovalPolicy.DESTROY,
    }),
  });
  const pool = new cp.CfnUserPool(stack, "Pool", {
    userPoolTier: "ESSENTIALS",
    adminCreateUserConfig: { allowAdminCreateUserOnly: true },
    lambdaConfig: {
      preTokenGenerationConfig: {
        lambdaArn: claims.functionArn,
        lambdaVersion: "V2_0",
      },
    },
  });
  new l.CfnPermission(stack, "PoolPermission", {
    action: "lambda:InvokeFunction",
    functionName: claims.functionName,
    principal: "cognito-idp.amazonaws.com",
    sourceArn: pool.attrArn,
  });
  const client = new cp.CfnUserPoolClient(stack, "Client", {
    userPoolId: pool.ref,
    explicitAuthFlows: ["ALLOW_ADMIN_USER_PASSWORD_AUTH"],
    accessTokenValidity: 5,
    tokenValidityUnits: { accessToken: "minutes" },
  });
  const issuer = "https://cognito-idp.ap-northeast-2.amazonaws.com/" + pool.ref;
  const identity = {
    issuer,
    audience: client.ref,
    jwksUri: issuer + "/.well-known/jwks.json",
  };
  const outputs = {
    Pool: pool.ref,
    Client: client.ref,
    StackArn: stack.stackId,
  };
  for (const id of ["Source", "Destination"]) {
    const runtime = new ActorPort(stack, id, {
      entry: "examples/actor.ts",
      memoryMiB: 512,
      identity,
      disposable: true,
    });
    outputs[id] = runtime.worker.functionName;
    outputs[id + "Table"] = runtime.table.tableName;
  }
  for (const [id, value] of Object.entries(outputs))
    new c.CfnOutput(stack, id + "Output", { value }).overrideLogicalId(
      id + "Value",
    );
  return stack;
}
module.exports = { create };
if (require.main === module) {
  const app = new c.App();
  create(app, process.env.ACTORPORT_IDENTITY_TRIAL);
  app.synth();
}
