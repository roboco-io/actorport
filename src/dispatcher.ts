import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { CloudStore } from "./aws";
import type { Resolver } from "./delivery";
import { tick } from "./poller";

export function dispatcher(
  senders: readonly string[],
  resolve: Resolver,
  limit: number,
) {
  const client = new LambdaClient({});
  const db = new CloudStore();
  db.dismiss = async (sender, k) => {
    const result = await client.send(
      new InvokeCommand({
        FunctionName: process.env.ACK_FUNCTION!,
        Payload: Buffer.from(JSON.stringify({ sender, k })),
      }),
    );
    if (
      result.FunctionError ||
      result.StatusCode !== 200 ||
      Buffer.from(result.Payload ?? []).toString() !== "true"
    )
      throw Error("Acknowledgement unavailable");
  };
  return async () => {
    const result = await tick(db, senders, resolve, { limit });
    console.log(JSON.stringify(result));
    if (result.failed) throw Error("One or more senders failed");
    return result;
  };
}
