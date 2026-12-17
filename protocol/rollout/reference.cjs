// Use the verified published package with a transaction-level trial fence.
const { CloudStore } = require("./release/aws");
const { invoke, canonical, inspect, replay } = require("./release/index");
const {
  DynamoDBClient,
  TransactWriteItemsCommand,
} = require("@aws-sdk/client-dynamodb");
const client = new DynamoDBClient({});
const TableName = process.env.ACTOR_TABLE;
const definition = {
  initial: 0,
  version: "counter-1",
  reduce: (n, c) => {
    const total = n + c.add;
    if (!Number.isSafeInteger(total)) throw Error("range");
    return total;
  },
};

class TrialStore extends CloudStore {
  constructor(epoch) {
    super();
    this.epoch = epoch;
  }
  async insert(actor, items) {
    const fence = {
      ConditionCheck: {
        TableName,
        Key: { actor: { S: "_control" }, k: { S: "writer" } },
        ConditionExpression: "#d = :w",
        ExpressionAttributeNames: { "#d": "data" },
        ExpressionAttributeValues: { ":w": { S: "node-" + this.epoch } },
      },
    };
    try {
      await client.send(
        new TransactWriteItemsCommand({
          TransactItems: [
            fence,
            ...Object.entries(items).map(([k, data]) => ({
              Put: {
                TableName,
                Item: {
                  actor: { S: actor },
                  k: { S: k },
                  data: { S: canonical(data) },
                },
                ConditionExpression: "attribute_not_exists(k)",
              },
            })),
          ],
        }),
      );
      return true;
    } catch (err) {
      const reasons = err.CancellationReasons || [];
      if (reasons[0]?.Code === "ConditionalCheckFailed") throw Error("fenced");
      if (
        reasons.some((r) =>
          ["ConditionalCheckFailed", "TransactionConflict"].includes(r.Code),
        )
      )
        return false;
      throw err;
    }
  }
}
exports.handler = async (e) => {
  const db = new TrialStore(e.epoch);
  if (e.op === "shadow") {
    const entries = await db.list(e.actor, "v");
    const { version, hash } = inspect(entries);
    return { version, hash, state: replay(definition, entries) };
  }
  const result = await invoke(
    db,
    definition,
    e.actor,
    e.id,
    { add: e.add, pad: e.pad },
    "trial",
  );
  if (e.loseAck) throw Error("lost_ack");
  return result;
};
