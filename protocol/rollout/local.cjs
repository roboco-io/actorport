// Exercise the actual trial Lambda binary with synthetic credentials and only loopback endpoints.
const { execFileSync, spawn } = require("node:child_process");
const { createServer } = require("node:http");
const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
const {
  DynamoDBClient,
  CreateTableCommand,
  PutItemCommand,
} = require("@aws-sdk/client-dynamodb");
const { randomUUID } = require("node:crypto");
const image =
  "amazon/dynamodb-local@sha256:6ada631ec7aa5fc83446855eb17233e3dad184fec47477e8140c6c569cfe0c86";
const TableName = "ActorPortLocal";
const container = "actorport-dynamo-" + randomUUID();
const docker = (...args) =>
  execFileSync("docker", args, { encoding: "utf8", timeout: 180000 }).trim();

async function exercise(binary) {
  const server = createServer();
  let worker, db;
  try {
    docker(
      "run",
      "--name",
      container,
      "--rm",
      "-d",
      "-p",
      "127.0.0.1::8000",
      image,
    );
    const endpoint = "http://" + docker("port", container, "8000/tcp");
    assert.match(endpoint, /^http:\/\/127\.0\.0\.1:\d+$/);
    db = new DynamoDBClient({
      endpoint,
      region: "ap-northeast-2",
      maxAttempts: 1,
      credentials: { accessKeyId: "local", secretAccessKey: "local" },
    });
    for (let attempt = 0; ; attempt++) {
      try {
        await db.send(
          new CreateTableCommand({
            TableName,
            BillingMode: "PAY_PER_REQUEST",
            KeySchema: [
              { AttributeName: "actor", KeyType: "HASH" },
              { AttributeName: "k", KeyType: "RANGE" },
            ],
            AttributeDefinitions: ["actor", "k"].map((AttributeName) => ({
              AttributeName,
              AttributeType: "S",
            })),
          }),
        );
        break;
      } catch (err) {
        if (attempt >= 60) throw err;
        await delay(250);
      }
    }
    await db.send(
      new PutItemCommand({
        TableName,
        Item: {
          actor: { S: "_control" },
          k: { S: "writer" },
          data: { S: "rust-one" },
        },
      }),
    );
    const request = {
      actor: "counter",
      epoch: "one",
      id: "a",
      add: 4,
      pad: "",
    };
    const events = [
      { ...request, loseAck: true },
      request,
      { ...request, add: 3 },
      { ...request, id: "b", epoch: "stale" },
      { ...request, id: "b", add: -2 },
      { actor: "counter", op: "shadow" },
    ];
    const errors = ["lost_ack", null, "conflict", "fenced", null, null];
    const results = [];
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    await new Promise((resolve, reject) => {
      server.on("request", (req, res) => {
        const i = results.length;
        if (req.method === "GET") {
          if (i === events.length) return;
          res.writeHead(200, {
            "Lambda-Runtime-Aws-Request-Id": "test-" + i,
            "Lambda-Runtime-Deadline-Ms": String(Date.now() + 15000),
            "Lambda-Runtime-Invoked-Function-Arn": "test",
          });
          res.end(JSON.stringify(events[i]));
          return;
        }
        let body = "";
        req.on("data", (data) => (body += data));
        req.on("end", () => {
          try {
            assert.equal(
              req.url,
              "/2018-06-01/runtime/invocation/test-" +
                i +
                "/" +
                (errors[i] ? "error" : "response"),
            );
            const result = JSON.parse(body);
            if (errors[i]) assert.equal(result.errorMessage, errors[i]);
            results.push(result);
            res.writeHead(202);
            res.end();
            if (results.length === events.length) resolve();
          } catch (error) {
            reject(error);
          }
        });
      });
      worker = spawn(binary, [], {
        stdio: ["ignore", "ignore", "inherit"],
        env: {
          AWS_ACCESS_KEY_ID: "local",
          AWS_SECRET_ACCESS_KEY: "local",
          AWS_REGION: "ap-northeast-2",
          AWS_EC2_METADATA_DISABLED: "true",
          AWS_ENDPOINT_URL_DYNAMODB: endpoint,
          AWS_LAMBDA_FUNCTION_NAME: "trial",
          AWS_LAMBDA_FUNCTION_VERSION: "1",
          AWS_LAMBDA_FUNCTION_MEMORY_SIZE: "1024",
          AWS_LAMBDA_RUNTIME_API: "127.0.0.1:" + server.address().port,
          ACTOR_TABLE: TableName,
        },
        timeout: 45000,
      });
      worker.once("error", reject);
      worker.once("exit", () =>
        reject(Error("Trial worker exited before replay")),
      );
    });
    assert.equal(results[1].attempt, "test-0");
    assert.equal(results[4].previous, results[1].hash);
    assert.deepEqual(results[5], {
      version: 2,
      state: 2,
      hash: results[4].hash,
    });
    console.log(
      "Verified lost acknowledgement, retry, conflict, fencing and shadow replay",
    );
  } finally {
    worker?.kill();
    server.close();
    server.closeAllConnections();
    db?.destroy();
    docker("rm", "-f", container);
  }
}
exercise(process.argv[2]).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
