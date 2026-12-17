const { execFileSync } = require("node:child_process");
const { join } = require("node:path");
const { digest } = require("@roboco/actorport");

const corpus = {
  negative: ["service was awful", "order damaged late", "terrible delivery"],
  positive: ["service was excellent", "order arrived safely", "great delivery"],
};
const tokens = (text) => text.toLowerCase().match(/[a-z]+/g) ?? [];
// Multinomial naive Bayes, equal priors and add-one smoothing.
function classify(text) {
  const vocabulary = new Set(tokens(Object.values(corpus).flat().join(" ")));
  const scored = Object.entries(corpus).map(([label, examples]) => {
    const words = tokens(examples.join(" "));
    let score = 0;
    for (const term of tokens(text)) {
      if (vocabulary.has(term))
        score += Math.log(
          (1 + words.filter((w) => w === term).length) /
            (words.length + vocabulary.size),
        );
    }
    return { label, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return {
    label: scored[0].score === scored[1].score ? "unknown" : scored[0].label,
  };
}

function provider(flan) {
  const name = flan ? "google/flan-t5-small" : "local/bayes";
  const revision = flan
    ? "0fc9ddf78a1e988dac52e2dac162b0ede4fd74ab"
    : digest(corpus);
  return {
    effect(text) {
      return {
        kind: "model",
        name,
        input: { text, revision, task: "sentiment-1" },
      };
    },
    async infer(input) {
      if (input.revision !== revision || input.task !== "sentiment-1")
        throw Error("Wrong model settings");
      if (!flan) return classify(input.text);
      return JSON.parse(
        execFileSync(
          process.env.ACTORPORT_PYTHON || "python3",
          [join(__dirname, "flan.py")],
          {
            input: JSON.stringify(input),
            encoding: "utf8",
            timeout: 120000,
            env: {
              ...process.env,
              HF_HUB_OFFLINE: "1",
              HF_HUB_DISABLE_TELEMETRY: "1",
            },
          },
        ),
      );
    },
  };
}
module.exports = { provider };
