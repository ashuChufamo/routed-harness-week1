import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true });
const { loadPolicy } = jiti("../src/policy.ts");
const { makeRoute, PolicyViolationError } = jiti("../src/router.ts");
const { rulesEngine } = jiti("../src/engines/rules.ts");
const { planSubtaskRoute } = jiti("../src/subtask.ts");

const policy = loadPolicy();

function makeCtx() {
  return {
    modelRegistry: { find: (provider, modelId) => ({ provider, id: modelId }) },
    sessionManager: { getBranch: () => [], getSessionId: () => "copier-repro" },
  };
}

test("Copier 588e550e regression: blocks Gemini 3.1 -> 3.5 switch after toolCall and routes compatibly", async () => {
  const now = Date.now();
  const traces = [];
  const route = makeRoute({
    policy,
    engines: { rules: rulesEngine },
    engineName: "rules",
    isDisabled: () => false,
    onDecision: (t) => traces.push(t),
  });

  // Exact Copier sequence: 4 toolCall messages from google/gemini-3.1-flash-lite with valid thoughtSignature,
  // followed by a stalled 3-turn escalation trigger that causes rulesEngine to suggest google/gemini-3.5-flash.
  const res = await route(
    {
      reason: "continuation",
      previous: { model: { provider: "google", id: "gemini-3.1-flash-lite" }, thinkingLevel: "low" },
      messages: [
        { role: "user", content: "Fix copier issue #2646", timestamp: now - 30000 },
        {
          role: "assistant",
          provider: "google",
          model: "gemini-3.1-flash-lite",
          content: [{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "ls" }, thoughtSignature: "QUJDREVGR0g=" }],
          timestamp: now - 25000,
        },
        { role: "toolResult", toolName: "bash", isError: true, content: "command failed", timestamp: now - 20000 },
        {
          role: "assistant",
          provider: "google",
          model: "gemini-3.1-flash-lite",
          content: [{ type: "toolCall", id: "c2", name: "read", arguments: { path: "README.md" }, thoughtSignature: "QUJDREVGR0g=" }],
          timestamp: now - 15000,
        },
        { role: "toolResult", toolName: "read", isError: false, content: "ok", timestamp: now - 12000 },
        { role: "assistant", content: [{ type: "text", text: "checking" }], timestamp: now - 8000 },
        { role: "assistant", content: [{ type: "text", text: "still checking" }], timestamp: now - 4000 },
      ],
      state: {},
    },
    makeCtx(),
  );

  // Must NOT switch to google/gemini-3.5-flash (which strips thoughtSignature in pi-ai transform-messages.js:116-118)
  // and must satisfy failedStepUpMinimumTier (>= 2) via compatible tier-2 OpenRouter model.
  assert.equal(res.model.provider, "openrouter");
  assert.equal(res.model.id, "nvidia/nemotron-3-ultra-550b-a55b:free");
  assert.equal(traces[0].compatibilityGuard.checked, true);
  assert.equal(traces[0].compatibilityGuard.compatible, false);
  assert.equal(traces[0].compatibilityGuard.applied, true);
  assert.deepEqual(traces[0].compatibilityGuard.blockedModel, { provider: "google", modelId: "gemini-3.5-flash" });
  assert.deepEqual(traces[0].compatibilityGuard.fallbackModel, {
    provider: "openrouter",
    modelId: "nvidia/nemotron-3-ultra-550b-a55b:free",
  });
  assert.match(traces[0].policyRuleFired, /\+compatibility-guard/);
});

test("compatibility guard stays on previous model when previous is compatible and meets floor", async () => {
  const now = Date.now();
  const traces = [];
  const route = makeRoute({
    policy,
    engines: { rules: rulesEngine },
    engineName: "rules",
    isDisabled: () => false,
    onDecision: (t) => traces.push(t),
  });

  // Previous is google/gemini-3.8-flash (tier 2) with its own toolCalls -> failing tests step up suggests 3.5-flash,
  // which is incompatible, so staying on 3.8-flash preserves both thoughtSignature and tier >= 2 failure floor!
  const res = await route(
    {
      reason: "continuation",
      previous: { model: { provider: "google", id: "gemini-3.8-flash" }, thinkingLevel: "medium" },
      messages: [
        { role: "user", content: "Fix bug", timestamp: now - 20000 },
        {
          role: "assistant",
          provider: "google",
          model: "gemini-3.8-flash",
          content: [{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "pytest" }, thoughtSignature: "QUJDREVGR0g=" }],
          timestamp: now - 10000,
        },
        { role: "toolResult", toolName: "bash", isError: true, content: "pytest failed", timestamp: now - 5000 },
      ],
      state: {},
    },
    makeCtx(),
  );
  assert.equal(res.model.provider, "google");
  assert.equal(res.model.id, "gemini-3.8-flash");
  assert.equal(traces[0].compatibilityGuard.applied, true);
});

test("compatibility guard fails explicitly rather than bypassing floor when no compatible model exists", async () => {
  const onlyGoogle = structuredClone(policy);
  onlyGoogle.models = onlyGoogle.models.filter((m) => m.provider === "google");
  const traces = [];
  const route = makeRoute({
    policy: onlyGoogle,
    engines: { rules: rulesEngine },
    engineName: "rules",
    isDisabled: () => false,
    onDecision: (t) => traces.push(t),
  });

  const now = Date.now();
  await assert.rejects(
    () =>
      route(
        {
          reason: "continuation",
          previous: { model: { provider: "google", id: "gemini-3.1-flash-lite" }, thinkingLevel: "low" },
          messages: [
            { role: "user", content: "Edit src/payments/bill.ts", timestamp: now - 20000 },
            {
              role: "assistant",
              provider: "google",
              model: "gemini-3.1-flash-lite",
              content: [{ type: "toolCall", id: "c1", name: "read", arguments: { path: "x" }, thoughtSignature: "QUJDREVGR0g=" }],
              timestamp: now - 10000,
            },
          ],
          state: {},
        },
        makeCtx(),
      ),
    (err) => err instanceof PolicyViolationError,
  );
  assert.equal(traces.length, 1);
  assert.equal(traces[0].policyRuleFired, "policy-no-eligible-model");
  assert.equal(traces[0].taskOutcome, "blocked");
});

test("subtask skips parent Gemini toolCall history check because child executes in isolated context", async () => {
  const plan = await planSubtaskRoute({
    params: {
      title: "Fix payment validation",
      spec: "Fix check in src/payments/validate.ts",
      targetPaths: ["src/payments/validate.ts"],
      mode: "implement",
    },
    policy,
    engine: rulesEngine,
    parentPrevious: { provider: "google", modelId: "gemini-3.1-flash-lite", thinkingLevel: "low" },
    cumulativeCostUsd: 0.05,
    sessionId: "subtask-compat-1",
  });
  assert.equal(plan.trace.compatibilityGuard.compatible, true);
  assert.equal(plan.trace.cacheState.state, "initial");
});
