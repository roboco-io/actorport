import {
  DynamoDBClient,
  QueryCommand,
  GetItemCommand,
  TransactWriteItemsCommand,
  TransactionCanceledException,
  type AttributeValue,
} from "@aws-sdk/client-dynamodb";
import { canonical, type Store } from "./index";
const db = new DynamoDBClient();
const TableName = process.env.ACTOR_TABLE!;
export class CloudStore implements Store {
  async hasRecords(a: string) {
    const { Count } = await db.send(
      new QueryCommand({
        TableName,
        KeyConditionExpression: "actor = :a",
        ExpressionAttributeValues: { ":a": { S: a } },
        ConsistentRead: true,
        Select: "COUNT",
        Limit: 1,
      }),
    );
    if (Count === undefined) throw Error("Missing actor record count");
    return Count > 0;
  }
  async get(a: string, k: string) {
    const { Item } = await db.send(
      new GetItemCommand({
        TableName,
        Key: { actor: { S: a }, k: { S: k } },
        ConsistentRead: true,
      }),
    );
    return Item && JSON.parse(Item.data.S!);
  }
  async list(
    a: string,
    p: string,
    last = false,
    checkRow?: (key: string, row: any) => void,
  ) {
    const result = [];
    let cursor: Record<string, AttributeValue> | undefined;
    do {
      const page = await db.send(
        new QueryCommand({
          TableName,
          KeyConditionExpression: "actor = :a AND begins_with(k,:p)",
          ExpressionAttributeValues: { ":a": { S: a }, ":p": { S: p } },
          ConsistentRead: true,
          ScanIndexForward: !last,
          Limit: last ? 1 : undefined,
          ExclusiveStartKey: cursor,
        }),
      );
      for (const item of page.Items ?? []) {
        const row = JSON.parse(item.data.S!);
        checkRow?.(item.k.S!, row);
        result.push(row);
      }
      cursor = page.LastEvaluatedKey;
    } while (!last && cursor);
    return result;
  }
  async insert(a: string, items: Record<string, unknown>) {
    try {
      await db.send(
        new TransactWriteItemsCommand({
          TransactItems: Object.entries(items).map(([k, v]) => ({
            Put: {
              TableName,
              Item: { actor: { S: a }, k: { S: k }, data: { S: canonical(v) } },
              ConditionExpression: "attribute_not_exists(k)",
            },
          })),
        }),
      );
      return true;
    } catch (e) {
      if (
        e instanceof TransactionCanceledException &&
        e.CancellationReasons?.some((r) =>
          ["ConditionalCheckFailed", "TransactionConflict"].includes(
            r.Code ?? "",
          ),
        )
      )
        return false;
      throw e;
    }
  }
}
