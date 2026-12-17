const {
  DynamoDBClient,
  PutItemCommand,
  GetItemCommand,
} = require("@aws-sdk/client-dynamodb");
const { digest } = require("../../dist/index");
const db = new DynamoDBClient();
function receipt(input) {
  if (
    !input ||
    typeof input.claim !== "string" ||
    !/^[0-9a-f-]{36}$/.test(input.claim) ||
    input.ticket !== "ticket-14" ||
    input.label !== "negative"
  )
    throw Error("Unexpected synthetic queue item");
  return {
    claim: { S: input.claim },
    fingerprint: { S: digest({ ticket: input.ticket, label: input.label }) },
    destination: { S: "review" },
  };
}
async function accept(body, store = db) {
  const item = receipt(body);
  const TableName = process.env.RECEIPTS;
  try {
    await store.send(
      new PutItemCommand({
        TableName,
        Item: item,
        ConditionExpression: "attribute_not_exists(claim)",
      }),
    );
  } catch (e) {
    if (e.name !== "ConditionalCheckFailedException") throw e;
    const { Item } = await store.send(
      new GetItemCommand({
        TableName,
        Key: { claim: item.claim },
        ConsistentRead: true,
      }),
    );
    if (!Item || digest(Item) !== digest(item))
      throw Error("Mismatched existing receipt");
  }
}
exports.accept = accept;
exports.handler = async (event) => {
  for (const row of event.Records) await accept(JSON.parse(row.body));
};
