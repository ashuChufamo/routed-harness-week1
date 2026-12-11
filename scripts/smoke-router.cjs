#!/usr/bin/env node
const { createJiti } = require("jiti");

const jiti = createJiti(__filename, { interopDefault: true });
const { loadPolicy } = jiti("../src/policy.ts");
const { makeRoute } = jiti("../src/router.ts");
const { rulesEngine } = jiti("../src/engines/rules.ts");

const policy = loadPolicy();
const decisions = [];
const ctx = {
  modelRegistry: {
    find: (provider, modelId) => ({ provider, id: modelId }),
  },
  sessionManager: {
    getBranch: () => [],
  },
};

function userRequest(text, extra = {}) {
  return {
    reason: "user",
    thinkingLevel: "medium",
    messages: [{ role: "user", content: text, timestamp: Date.now() }],
    state: {},
    ...extra,
  };
}

async function main() {
  const route = makeRoute({
    policy,
    engines: { rules: rulesEngine },
    engineName: "rules",
    isDisabled: () => false,
    onDecision: (trace) => decisions.push(trace),
  });

  const routine = await route(userRequest("Rename a button label in the checkout UI."), ctx);
  const sensitive = await route(userRequest("Fix card payment authorization handling in src/payments/auth.ts."), ctx);
  const retry = await route(
    userRequest("Routine copy change.", {
      reason: "retry",
      previous: { model: { provider: "google", id: "gemini-3.5-flash" }, thinkingLevel: "high" },
    }),
    ctx,
  );

  const checks = [
    [routine.model.id === "gemini-3.1-flash-lite", "routine request chooses cheap tier"],
    [sensitive.model.id === "nvidia/nemotron-3-ultra-550b-a55b:free", "sensitive request respects floor"],
    [retry.model.id === "gemini-3.5-flash", "retry remains sticky"],
    [decisions.length === 3, "three decisions traced"],
    [decisions.every((d) => d.stayEstimate && d.switchEstimate), "every decision priced"],
  ];
  for (const [ok, label] of checks) console.log(`${ok ? "PASS" : "FAIL"} ${label}`);
  if (checks.some(([ok]) => !ok)) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
