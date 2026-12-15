(() => {
  const root = document.querySelector("#architecture");
  const find = (selector) => root.querySelector(selector);
  const stations = [...root.querySelectorAll("[data-station]")];
  const ticks = find(".ticks");
  const play = find("#play");
  const modes = {
    local: [
      [
        "CLI",
        "Client command",
        "The CLI sends the actor ID, command ID, caller label and JSON input to Node.js.",
      ],
      [
        "Node.js",
        "Local runtime",
        "Node.js loads actor.ts. Pass time, random values and external results as inputs so the reducer can replay them.",
      ],
      [
        "SQLite",
        "Local database",
        "SQLite stores records in .actorport/history.sqlite. BEGIN IMMEDIATE serializes writers. A failed insert rolls back the entire transition.",
      ],
    ],
    aws: [
      [
        "CLI",
        "AWS client",
        "With --aws, the CLI invokes Lambda using IAM credentials. The preview trusts the supplied caller label.",
      ],
      [
        "Lambda",
        "Cloud runtime",
        "CDK bundles the reducer into Lambda. A fresh worker loads the latest committed state. The CLI defaults to 2,048 MiB.",
      ],
      [
        "DynamoDB",
        "Cloud database",
        "The worker uses strong reads and conditional writes. A conflict can run the reducer again before commit.",
      ],
    ],
  };
  const verifier = [
    "Verifier",
    "Independent check",
    "Sign a checkpoint after export. The CLI checks the SHA-256 chain and Ed25519 signature with a trusted public key.",
  ];
  const send = [
    0,
    "Send the command",
    "Send request-1 to add 3 to the counter. Keep this command ID for any retry.",
    0,
  ];
  const commit = [
    send,
    [
      2,
      "Check the receipt",
      "Look up request-1 for this actor. No receipt exists yet, so execution continues.",
      0,
    ],
    [
      2,
      "Read the latest state",
      "The counter has no stored version. Start with the reducer’s initial value of 0.",
      0,
    ],
    [
      1,
      "Run the reducer",
      "The reducer adds 3 to 0. Its candidate value is 3, but the stored value has not changed yet.",
      0,
    ],
    [
      2,
      "Commit three records",
      "Save version 1 with its state and hash, the command receipt and the successful attempt in one transaction.",
      3,
    ],
  ];
  const retry = [
    [
      0,
      "Resend request-1",
      "Send the same ID, caller label and input. Version 1 already holds the committed result.",
      3,
    ],
    [
      2,
      "Find the original receipt",
      "The request fingerprint matches. Follow its receipt to version 1. A different caller or payload would cause a conflict.",
      3,
    ],
    [
      1,
      "Skip the reducer",
      "Record a duplicate attempt and reuse the original result. The counter stays at 3.",
      3,
    ],
    [
      0,
      "Return version 1",
      "The client receives 3. The attempt log contains two entries, but the history contains only one transition.",
      3,
    ],
  ];
  const scenarios = {
    normal: [
      ...commit,
      [
        0,
        "Return the result",
        "The client receives version 1 with state 3. Export the history separately to sign and verify it offline.",
        3,
      ],
    ],
    duplicate: retry,
    lost: [
      ...commit,
      [
        1,
        "Lose the reply",
        "The worker stops after committing. The client has no response, but version 1 and its receipt are durable.",
        3,
      ],
      ...retry,
    ],
  };
  let mode = "local",
    scenario = "normal",
    step = 0,
    timer;
  const press = (selector, value) =>
    root
      .querySelectorAll(selector)
      .forEach((button) =>
        button.setAttribute("aria-pressed", String(button === value)),
      );
  function pause() {
    clearInterval(timer);
    timer = undefined;
    play.textContent =
      step === scenarios[scenario].length - 1 ? "↻ Replay" : "▶ Play";
  }
  function inspect(index) {
    const [, title, info] = modes[mode][index] ?? verifier;
    press("[data-station]", stations[index]);
    find("#station-title").textContent = title;
    find("#station-info").textContent = info;
    find(".rail").style.setProperty("--position", index);
    find(".rail").classList.toggle("offline", index === 3);
  }
  function render() {
    const path = scenarios[scenario];
    const [station, title, detail, state] = path[step];
    inspect(station);
    find("#step-location").textContent =
      modes[mode][station][0] + " · Step " + (step + 1) + " of " + path.length;
    find("#step-title").textContent = title;
    find("#step-detail").textContent = detail;
    find("#stored").textContent = state;
    find("#revision").textContent = state ? "Version 1" : "Initial state";
    find("#prev").disabled = step === 0;
    find("#next").disabled = step === path.length - 1;
    Array.from(ticks.children).forEach((t, i) => {
      t.setAttribute("aria-current", i === step ? "step" : "false");
      t.classList.toggle("past", i < step);
    });
    if (!timer || step === path.length - 1) pause();
  }
  function move(i) {
    pause();
    step = i;
    render();
  }
  function reset() {
    ticks.replaceChildren(
      ...scenarios[scenario].map((item, i) => {
        const button = document.createElement("button");
        button.textContent = i + 1;
        button.setAttribute(
          "aria-label",
          "Step " +
            (i + 1) +
            " of " +
            scenarios[scenario].length +
            " — " +
            item[1],
        );
        button.onclick = () => move(i);
        return button;
      }),
    );
    move(0);
  }
  stations.forEach(
    (button, i) =>
      (button.onclick = () => {
        pause();
        inspect(i);
      }),
  );
  root.querySelectorAll("[data-env]").forEach(
    (b) =>
      (b.onclick = () => {
        mode = b.dataset.env;
        press("[data-env]", b);
        modes[mode].forEach(
          ([name], i) =>
            (stations[i].querySelector("strong").textContent = name),
        );
        reset();
      }),
  );
  root.querySelectorAll("[data-scenario]").forEach(
    (b) =>
      (b.onclick = () => {
        scenario = b.dataset.scenario;
        press("[data-scenario]", b);
        reset();
      }),
  );
  find("#next").onclick = () => move(step + 1);
  find("#prev").onclick = () => move(step - 1);
  play.onclick = () => {
    if (timer) return pause();
    if (step === scenarios[scenario].length - 1) move(0);
    play.textContent = "Ⅱ Pause";
    timer = setInterval(() => {
      step++;
      render();
    }, 3300);
    render();
  };
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) pause();
  });
  reset();
})();
