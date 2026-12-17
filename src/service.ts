import {
  attempts,
  checkEmpty,
  checkReceipts,
  history,
  invoke,
  validateId,
  type Actor,
  type Observer,
  type Store,
} from "./index";
export async function execute(
  db: Store,
  def: Actor<any, any>,
  input: any,
  observer?: Observer,
) {
  const { op, actor, id, command, caller } = input;
  validateId(actor);
  switch (op) {
    case "check-empty":
      return checkEmpty(db, actor);
    case "check-receipts":
      return checkReceipts(db, actor);
    case "call":
      if (typeof id === "string" && id.startsWith("delivery:"))
        throw Error("Reserved delivery ID");
      return invoke(db, def, actor, id, command, caller, observer);
    case "history":
      return history(db, actor);
    case "attempts":
      return attempts(db, actor);
    default:
      throw Error("Unknown operation");
  }
}
