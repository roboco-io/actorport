#!/usr/bin/env node
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { userInfo } from "node:os";
import {
  canonical,
  checkSource,
  inspect,
  verifyHistory,
  reconcileAttempts,
  verifyContinuity,
  checkpoint,
  replay,
} from "./index";
import { execute, fetchHistory } from "./service";
const read = (path: string) => readFileSync(path, "utf8");
const json = (path: string) => JSON.parse(read(path));
const print = (data: unknown) => console.log(JSON.stringify(data, null, 2));
function actorDef() {
  const js = require("esbuild").buildSync({
    entryPoints: ["actor.ts"],
    platform: "node",
    bundle: true,
    write: false,
    format: "cjs",
  }).outputFiles[0].text;
  const mod = { exports: {} as any };
  new Function("module", "exports", "require", js)(mod, mod.exports, require);
  return mod.exports.default;
}
async function main() {
  const args = process.argv.slice(2);
  const aws = args[0] === "--aws";
  if (aws) args.shift();
  const [op, actor, arg, extra] = args;
  if (!op || op === "--help")
    return console.log(
      "actorport init DIR | dev | inspect [ACTOR [CHECKPOINT PUBLIC_KEY]] | [--aws] call ACTOR ID JSON | [--aws] history ACTOR | [--aws] attempts ACTOR | [--aws] replay ACTOR [VERSION] | keygen PREFIX | sign HISTORY PRIVATE_KEY | verify HISTORY CHECKPOINT PUBLIC_KEY [ATTEMPTS] | check-source ACTOR HISTORY CHECKPOINT PUBLIC_KEY ATTEMPTS [TRUSTED_CHECKPOINT] | reconcile HISTORY CHECKPOINT PUBLIC_KEY ATTEMPTS | verify-continuity HISTORY CHECKPOINT PUBLIC_KEY TRUSTED_CHECKPOINT [ATTEMPTS] | deploy [MiB] | destroy --confirm STACK",
    );
  if (op === "--version")
    return console.log(require("../package.json").version);
  if (op === "init") return require("./create").create(actor);
  if (op === "inspect") {
    if (aws || ![1, 2, 4].includes(args.length))
      throw Error(
        "Use actorport inspect [ACTOR [CHECKPOINT PUBLIC_KEY]] with a local database",
      );
    if (!actor) {
      const { serveInspector } = require("./console");
      const { url } = await serveInspector(
        resolve(".actorport/history.sqlite"),
      );
      console.log(url);
      return;
    }
    const { inspectLocal } = require("./inspector");
    process.stdout.write(
      await inspectLocal(
        resolve(".actorport/history.sqlite"),
        actor,
        arg ? { proof: json(arg), key: read(extra) } : undefined,
      ),
    );
    return;
  }
  if (op === "keygen") {
    const keys = generateKeyPairSync("ed25519", {
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });
    if (!actor) throw Error("Provide a key prefix");
    writeFileSync(actor + ".private.pem", keys.privateKey, {
      mode: 0o600,
      flag: "wx",
    });
    writeFileSync(actor + ".public.pem", keys.publicKey, { flag: "wx" });
    return;
  }
  if (op === "sign") return print(checkpoint(json(actor), read(arg)));
  if (op === "check-source") {
    if (args.length !== 6 && args.length !== 7)
      throw Error(
        "Expected ACTOR HISTORY CHECKPOINT PUBLIC_KEY ATTEMPTS [TRUSTED_CHECKPOINT]",
      );
    return print(
      checkSource(
        actor,
        json(arg),
        json(extra),
        read(args[4]),
        json(args[5]),
        args.length === 7 ? json(args[6]) : undefined,
      ),
    );
  }
  if (op === "reconcile") {
    if (args.length !== 5)
      throw Error("Expected HISTORY CHECKPOINT PUBLIC_KEY ATTEMPTS");
    return print(
      reconcileAttempts(json(actor), json(arg), read(extra), json(args[4])),
    );
  }
  if (op === "verify-continuity") {
    if (args.length !== 5 && args.length !== 6)
      throw Error(
        "Expected HISTORY CHECKPOINT PUBLIC_KEY TRUSTED_CHECKPOINT [ATTEMPTS]",
      );
    return print(
      verifyContinuity(
        json(actor),
        json(arg),
        read(extra),
        json(args[4]),
        args.length === 6 ? json(args[5]) : undefined,
      ),
    );
  }
  if (op === "verify") {
    if (args.length !== 4 && args.length !== 5)
      throw Error(
        "Expected HISTORY CHECKPOINT PUBLIC_KEY [ATTEMPTS]. Use verify-continuity for a saved checkpoint.",
      );
    return print(
      verifyHistory(
        json(actor),
        json(arg),
        read(extra),
        args.length === 5 ? json(args[4]) : undefined,
      ),
    );
  }
  mkdirSync(".actorport", { recursive: true, mode: 0o700 });
  if (op === "deploy" || op === "destroy")
    return require("./deploy").deploy(op, args.slice(1));
  if (!["call", "history", "attempts", "replay", "dev"].includes(op))
    throw Error("Unknown command");
  const request =
    op === "dev"
      ? { op: "call", actor: "demo", id: "hello", command: { add: 1 } }
      : {
          op: op === "replay" ? "history" : op,
          actor,
          id: op === "call" ? arg : undefined,
          command: op === "call" ? JSON.parse(extra) : undefined,
        };
  const input = {
    ...request,
    caller: process.env.ACTORPORT_CALLER || userInfo().username,
  };
  let result;
  if (aws) {
    // JSON.stringify would silently send overflowing numbers as null.
    if (op === "call") canonical(request.command);
    const { LambdaClient, InvokeCommand } = require("@aws-sdk/client-lambda");
    const { stack, region } = json(".actorport/stack.json");
    const fn = json(".actorport/outputs.json")[stack].Worker;
    const client = new LambdaClient({ region });
    const send = async (page?: unknown) => {
      const response = await client.send(
        new InvokeCommand({
          FunctionName: fn,
          Payload: Buffer.from(JSON.stringify({ ...input, page })),
        }),
      );
      const body = JSON.parse(Buffer.from(response.Payload).toString());
      if (response.FunctionError) throw Error(body.errorMessage);
      return body;
    };
    result =
      request.op === "history" ? await fetchHistory(actor, send) : await send();
  } else {
    const db = new (require("./local").LocalStore)(
      resolve(".actorport/history.sqlite"),
    );
    try {
      const observer =
        process.env.ACTORPORT_TELEMETRY === "stderr"
          ? require("./exporters").localObserver
          : undefined;
      result = await execute(db, actorDef(), input, observer);
    } finally {
      db.close();
    }
  }
  if (op === "replay")
    return print({
      actor,
      version: arg === undefined ? result.length : Number(arg),
      state: replay(
        actorDef(),
        result,
        arg === undefined ? undefined : Number(arg),
      ),
    });
  if (op === "history" && result.length) inspect(result);
  print(result);
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
