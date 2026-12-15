import { App, Stack, CfnOutput } from "aws-cdk-lib";
import { ActorPort } from "./cdk";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { resolve } from "node:path";
const config = ".actorport/stack.json";
export function deploy(action: string, args: string[]) {
  const region = process.env.AWS_REGION;
  if (!region) throw Error("Set AWS_REGION first");
  const fresh = !existsSync(config);
  if (fresh && action === "destroy") throw Error("Missing deployment record");
  const settings = fresh
    ? {
        stack: "ActorPortPreview" + randomBytes(6).toString("hex"),
        region,
        memoryMiB: Number(args[0] ?? 2048),
      }
    : JSON.parse(readFileSync(config, "utf8"));
  const { stack, memoryMiB } = settings;
  if (
    !/^ActorPortPreview[a-f0-9]{12}$/.test(stack) ||
    settings.region !== region
  )
    throw Error("Check stack and region");
  if (action === "destroy" && (args[0] !== "--confirm" || args[1] !== stack))
    throw Error(
      "This deletes all remote data. To confirm: actorport destroy --confirm " +
        stack,
    );
  if (!Number.isInteger(memoryMiB) || memoryMiB < 512 || memoryMiB > 10240)
    throw Error("Use 512–10240 MiB");
  const outdir = resolve(".actorport/cdk.out");
  const app = new App({ outdir });
  const s = new Stack(app, stack);
  const runtime = new ActorPort(s, "Runtime", {
    entry: "actor.ts",
    disposable: true,
    memoryMiB,
  });
  new CfnOutput(s, "Worker", { value: runtime.worker.functionArn });
  app.synth();
  if (fresh) writeFileSync(config, JSON.stringify(settings), { flag: "wx" });
  const outputs = ".actorport/outputs.json";
  execFileSync(
    process.execPath,
    [
      require.resolve("aws-cdk/bin/cdk"),
      action,
      stack,
      "--app",
      outdir,
      ...(action === "destroy"
        ? ["--force"]
        : ["--require-approval", "never", "--outputs-file", outputs]),
    ],
    { stdio: "inherit", env: { ...process.env, AWS_DEFAULT_REGION: region } },
  );
  if (action === "destroy") {
    unlinkSync(config);
    if (existsSync(outputs)) unlinkSync(outputs);
  } else console.log("Deployed " + stack);
}
