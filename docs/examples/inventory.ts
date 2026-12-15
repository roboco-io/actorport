import type { Actor } from "@roboco/actorport";

// Use one actor ID per SKU and a stable command ID per reservation.
const inventory: Actor<number, { reserve: number }> = {
  version: "inventory-1",
  initial: 20,
  reduce(available, { reserve }) {
    if (!Number.isSafeInteger(reserve) || reserve < 1 || reserve > available)
      throw Error("Invalid reservation or insufficient stock");
    return available - reserve;
  },
};
export default inventory;
