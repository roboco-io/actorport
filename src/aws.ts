import {
  DynamoDBClient,
  QueryCommand,
  GetItemCommand,
  DeleteItemCommand,
  TransactWriteItemsCommand,
  TransactionCanceledException,
  type AttributeValue,
} from "@aws-sdk/client-dynamodb";
import { canonical, type Store } from "./index";
const db = new DynamoDBClient();

export class CloudStore implements Store {
  private readonly table: string;
  constructor(table = process.env.ACTOR_TABLE) {
    if (!table) throw Error("Provide a table or set ACTOR_TABLE");
    this.table = table;
  }
  async hasRecords(a: string) {
    const { Count } = await db.send(
      new QueryCommand({
        TableName: this.table,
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
        TableName: this.table,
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
    let bytes = 2;
    let cursor: Record<string, AttributeValue> | undefined;
    do {
      const page = await db.send(
        new QueryCommand({
          TableName: this.table,
          KeyConditionExpression: "actor = :a AND begins_with(k,:p)",
          ExpressionAttributeValues: { ":a": { S: a }, ":p": { S: p } },
          ConsistentRead: true,
          ScanIndexForward: !last,
          Limit: last ? 1 : undefined,
          ExclusiveStartKey: cursor,
        }),
      );
      for (const item of page.Items ?? []) {
        bytes += Buffer.byteLength(item.data.S!) + 1;
        if (result.length >= 4096 || bytes > 4 * 1024 * 1024)
          throw Error(
            "Aggregate read limit exceeded. Request paged history or use an offline export.",
          );
        const row = JSON.parse(item.data.S!);
        checkRow?.(item.k.S!, row);
        result.push(row);
      }
      cursor = page.LastEvaluatedKey;
    } while (!last && cursor);
    return result;
  }
  async pending(actor: string, limit: number) {
    const { Items } = await db.send(
      new QueryCommand({
        TableName: this.table,
        ConsistentRead: true,
        KeyConditionExpression: "actor = :actor AND begins_with(k,:prefix)",
        ExpressionAttributeValues: {
          ":actor": { S: actor },
          ":prefix": { S: "o" },
        },
        ProjectionExpression: "k",
        Limit: limit,
      }),
    );
    return (Items ?? []).map((row) => row.k.S!);
  }
  async dismiss(actor: string, k: string) {
    if (!k.startsWith("o")) throw Error("Expected outbox key");
    await db.send(
      new DeleteItemCommand({
        TableName: this.table,
        Key: { actor: { S: actor }, k: { S: k } },
      }),
    );
  }
  async insert(a: string, items: Record<string, unknown>) {
    try {
      await db.send(
        new TransactWriteItemsCommand({
          TransactItems: Object.entries(items).map(([k, v]) => ({
            Put: {
              TableName: this.table,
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
