import { invoke, validateId, type Actor, type Store } from "./index";
export async function execute(db: Store, def: Actor<any, any>, input: any) {
  const { op, actor, id, command, caller } = input;
  validateId(actor);
  switch (op) {
    case "call":
      return invoke(db, def, actor, id, command, caller);
    case "history":
      return db.list(actor, "v");
    case "attempts":
      return db.list(actor, "a");
    default:
      throw Error("Unknown operation");
  }
}
