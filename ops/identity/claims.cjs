// Synthetic identities only. Never derive grants from client metadata.
exports.handler = async (event) => {
  const name = event.userName;
  if (!["red", "blue", "reader"].includes(name))
    throw Error("Unknown test user");
  const permissions =
    name === "reader"
      ? ["history:counter"]
      : [
          "history:counter",
          "call:counter",
          "attempts:counter",
          "check-empty:counter",
          "check-receipts:counter",
        ];
  event.response = {
    claimsAndScopeOverrideDetails: {
      accessTokenGeneration: {
        claimsToAddOrOverride: {
          aud: event.callerContext.clientId,
          tenant: name === "blue" ? "blue" : "red",
          permissions,
        },
      },
    },
  };
  return event;
};
