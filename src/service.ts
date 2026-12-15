import {
  attempts,
  checkEmpty,
  inspect,
  invoke,
  validateId,
  type Actor,
  type Store,
} from "./index";
export async function execute(db: Store, def: Actor<any, any>, input: any) {
  const { op, actor, id, command, caller } = input;
  validateId(actor);
  switch (op) {
    case "check-empty":
      return checkEmpty(db, actor);
    case "call":
      return invoke(db, def, actor, id, command, caller);
    case "history": {
      const entries = await db.list(actor, "v");
      if (entries.some((entry) => entry?.actor !== actor))
        throw Error("History actor mismatch");
      if (entries.length) inspect(entries);
      return entries;
    }
    case "attempts":
      return attempts(db, actor);
    default:
      throw Error("Unknown operation");
  }
}
