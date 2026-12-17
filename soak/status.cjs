const fs = require("node:fs");
const { DynamoDBClient, QueryCommand } = require("@aws-sdk/client-dynamodb");
const candidate = fs.existsSync(".actorport/candidate.json")
  ? require("../.actorport/candidate.json")
  : null;
const { Table } = require("../.actorport/outputs.json")[
  candidate?.name ?? "ActorPortSoakV1"
];
const start = +fs.readFileSync(".actorport/start", "utf8");
const db = new DynamoDBClient({ region: "ap-northeast-2" });
async function main() {
  const data = new Map();
  let cursor;
  do {
    const page = await db.send(
      new QueryCommand({
        TableName: Table,
        ConsistentRead: true,
        KeyConditionExpression: "actor = :id",
        ExpressionAttributeValues: { ":id": { S: "_control" } },
        ExclusiveStartKey: cursor,
        Limit: 75,
      }),
    );
    for (const item of page.Items) data.set(item.k.S, JSON.parse(item.data.S));
    cursor = page.LastEvaluatedKey;
    if (cursor) await new Promise((r) => setTimeout(r, 300));
  } while (cursor);
  const slots = 4322,
    missing = [],
    invalid = [],
    errors = [];
  let commits = 0,
    retries = 0,
    first = Infinity,
    last = 0,
    maxGap = 0;
  for (let i = 0; i < slots; i++) {
    const record = data.get("r" + i);
    if (data.has("e" + i)) errors.push(i);
    if (!record) {
      missing.push(i);
      continue;
    }
    if (
      record.slot !== i ||
      !data.has("b" + i) ||
      record.count !==
        Math.floor(((i + 1) * 1e6) / slots) - Math.floor((i * 1e6) / slots) ||
      !record.hash ||
      record.retries !== Math.ceil(record.count / 97)
    )
      invalid.push(i);
    commits += record.count;
    retries += record.retries;
    first = Math.min(first, record.begin);
    if (last) maxGap = Math.max(maxGap, record.begin - last);
    last = Math.max(last, record.finish);
  }
  const duration = last - first;
  const complete =
    missing.length === 0 &&
    !errors.length &&
    !invalid.length &&
    commits === 1e6 &&
    duration >= 72 * 3600000 &&
    maxGap <= 60000;
  const final = Date.now() > start + (slots + 3) * 60000;
  const report = {
    result: complete ? "pass" : final ? "fail" : "pending",
    start,
    candidate,
    commits,
    retries,
    completed: slots - missing.length,
    missing: missing.length,
    errors,
    invalid,
    duration,
    maxGap,
  };
  console.log(JSON.stringify(report));
  if (final) {
    fs.writeFileSync(
      ".actorport/results.json",
      JSON.stringify({ report, missing, records: Object.fromEntries(data) }),
    );
    if (!complete) process.exitCode = 2;
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
