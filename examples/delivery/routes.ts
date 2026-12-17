import type { Resolver } from "@roboco/actorport/delivery";
const resolve: Resolver = (to, from) => {
  if (from !== "demo" || to !== "totals") return undefined;
  return {
    version: "sum-1",
    initial: 0,
    reduce: (sum: number, n: number) => {
      if (!Number.isSafeInteger(n) || !Number.isSafeInteger(sum + n))
        throw Error("Invalid increment");
      return sum + n;
    },
  };
};
export default resolve;
