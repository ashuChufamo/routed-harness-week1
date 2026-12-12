import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true });
const { loadPolicy } = jiti("../src/policy.ts");
const { estimateCallCost, calculateCacheLossUsd, switchIsWorthIt } = jiti("../src/cost.ts");
const { evaluateDecision, makeRoute } = jiti("../src/router.ts");
const { rulesEngine } = jiti("../src/engines/rules.ts");

const policy = loadPolicy();

function makeCtx(compactions = 0) {
  return {
    modelRegistry: { find: (provider, modelId) => ({ provider, id: modelId }) },
    sessionManager: {
      getBranch: () => Array.from({ length: compactions }, () => ({ type: "compaction" })),
      getSessionId: () => "econ-test-session",
    },
  };
}

test("decision 588e550e worked example reproduces exact stay vs switch economics", () => {
  const flashLite = policy.models.find((m) => m.modelId === "gemini-3.1-flash-lite");
  const flash35 = policy.models.find((m) => m.modelId === "gemini-3.5-flash");

  const stay = estimateCallCost({
    model: flashLite,
    prefixTokens: 4049,
    newInputTokens: 256,
    outputTokens: 900,
    cacheWarm: true,
    prefixSource: "measured",
  });
  const sw = estimateCallCost({
    model: flash35,
    prefixTokens: 4049,
    newInputTokens: 256,
    outputTokens: 900,
    cacheWarm: false,
    prefixSource: "measured",
  });

  assert.equal(stay.inputTokens, 256);
  assert.equal(stay.cacheReadTokens, 4049);
  assert.equal(stay.cacheWriteTokens, 256);
  assert.equal(stay.cacheWriteCostUsd, 0);
  assert.ok(Math.abs(stay.totalCostUsd - 0.001515225) < 1e-9);

  assert.equal(sw.inputTokens, 4305);
  assert.equal(sw.cacheReadTokens, 0);
  assert.equal(sw.cacheWriteTokens, 4305);
  assert.equal(sw.cacheWriteCostUsd, 0);
  assert.ok(Math.abs(sw.totalCostUsd - 0.0145575) < 1e-9);

  const ratio = sw.totalCostUsd / stay.totalCostUsd;
  assert.ok(ratio > 9.5 && ratio < 9.7);
});

test("estimator computes non-zero cache-write premiums using synthetic pricing", () => {
  const premiumModel = {
    provider: "anthropic-synthetic",
    modelId: "synth-sonnet",
    tier: 2,
    inputUsdPerMillion: 3.0,
    outputUsdPerMillion: 15.0,
    cacheReadUsdPerMillion: 0.3,
    cacheWriteUsdPerMillion: 0.75, // 25% explicit cache-write surcharge on uncached input
    cacheLifetimeSeconds: 300,
  };
  const warmStay = estimateCallCost({
    model: premiumModel,
    prefixTokens: 60000,
    newInputTokens: 2400,
    outputTokens: 900,
    cacheWarm: true,
    prefixSource: "measured",
  });
  const coldSwitch = estimateCallCost({
    model: premiumModel,
    prefixTokens: 60000,
    newInputTokens: 2400,
    outputTokens: 900,
    cacheWarm: false,
    prefixSource: "measured",
  });

  assert.equal(warmStay.cacheWriteTokens, 2400);
  assert.ok(Math.abs(warmStay.cacheWriteCostUsd - 0.0018) < 1e-9);
  assert.equal(coldSwitch.cacheWriteTokens, 62400);
  assert.ok(Math.abs(coldSwitch.cacheWriteCostUsd - 0.0468) < 1e-9);
  const loss = calculateCacheLossUsd({
    stayModel: premiumModel,
    prefixTokens: 60000,
    cacheWarm: true,
    newInputTokens: 2400,
    outputTokens: 900,
  });
  assert.ok(Math.abs(loss - (coldSwitch.totalCostUsd - warmStay.totalCostUsd)) < 1e-9);
  assert.ok(loss > 0.20);
});

test("warm stay vs cold switch vs cold stay across TTL expiry, compaction, and cross-provider reset", async () => {
  const now = Date.now();
  const bigPrompt = "x".repeat(240000); // ~60,000 tokens
  const traces = [];
  let compactPending = false;
  const route = makeRoute({
    policy,
    engines: {
      rules: rulesEngine,
      alwaysMid: {
        name: "always-mid",
        version: "1.0.0",
        suggest: () => ({
          provider: "google",
          modelId: "gemini-3.8-flash",
          thinkingLevel: "medium",
          confidence: 0.7,
          rationale: "suggest tier 2",
          signals: [],
        }),
      },
    },
    engineName: "rules",
    isDisabled: () => false,
    consumeCompactionReset: () => {
      const v = compactPending;
      compactPending = false;
      return v;
    },
    onDecision: (t) => traces.push(t),
  });

  // 1. Warm cache: staying on 3.8-flash is cheaper than switching to 3.1-flash-lite (2 clean turns clears progress gate).
  await route(
    {
      reason: "user",
      messages: [
        { role: "user", content: "Routine edit", timestamp: now - 10000 },
        { role: "assistant", content: [{ type: "text", text: "step 1" }], timestamp: now - 5000 },
        { role: "assistant", content: [{ type: "text", text: bigPrompt }], timestamp: now - 2000 },
      ],
      state: {},
      previous: { model: { provider: "google", id: "gemini-3.8-flash" }, thinkingLevel: "medium" },
    },
    makeCtx(0),
  );
  assert.equal(traces[0].cacheState.state, "warm");
  assert.equal(traces[0].selected.modelId, "gemini-3.8-flash");
  assert.equal(traces[0].policyRuleFired, "cache-aware-no-switch");
  assert.ok(traces[0].estimatedCacheLossUsd > 0.03);

  // 2. Expired TTL (>300s): cache is expired; switching down to 3.1-flash-lite saves >2% -> allowed.
  await route(
    {
      reason: "continuation",
      messages: [
        { role: "user", content: "Routine edit", timestamp: now - 400000 },
        { role: "assistant", content: [{ type: "text", text: "step 1" }], timestamp: now - 360000 },
        { role: "assistant", content: [{ type: "text", text: bigPrompt }], timestamp: now - 350000 },
      ],
      state: {},
      previous: { model: { provider: "google", id: "gemini-3.8-flash" }, thinkingLevel: "medium" },
    },
    makeCtx(0),
  );
  assert.equal(traces[1].cacheState.state, "expired");
  assert.equal(traces[1].cacheState.warm, false);
  assert.equal(traces[1].selected.modelId, "gemini-3.1-flash-lite");
  assert.match(traces[1].policyRuleFired, /cold-cache-switch-allowed/);
  assert.equal(traces[1].estimatedCacheLossUsd, 0);

  // 3. Compaction: resets cache -> cold-cache-switch-allowed.
  compactPending = true;
  await route(
    {
      reason: "continuation",
      messages: [
        { role: "user", content: "Routine edit", timestamp: now - 10000 },
        { role: "assistant", content: [{ type: "text", text: "step 1" }], timestamp: now - 5000 },
        { role: "assistant", content: [{ type: "text", text: bigPrompt }], timestamp: now - 1000 },
      ],
      state: { compactionCount: 0 },
      previous: { model: { provider: "google", id: "gemini-3.8-flash" }, thinkingLevel: "medium" },
    },
    makeCtx(1),
  );
  assert.equal(traces[2].cacheState.state, "compacted");
  assert.equal(traces[2].selected.modelId, "gemini-3.1-flash-lite");

  // 4. Cold cache where staying is cheaper (small 500-token prefix with switching overhead > savings).
  const overheadPolicy = structuredClone(policy);
  overheadPolicy.switchEconomics.switchingOverheadUsd = 0.005;
  const coldStayRoute = makeRoute({
    policy: overheadPolicy,
    engines: { rules: rulesEngine },
    engineName: "rules",
    isDisabled: () => false,
    onDecision: (t) => traces.push(t),
  });
  await coldStayRoute(
    {
      reason: "continuation",
      messages: [
        { role: "user", content: "Small fix", timestamp: now - 400000 },
        { role: "assistant", content: [{ type: "text", text: "step 1" }], timestamp: now - 360000 },
        { role: "assistant", content: [{ type: "text", text: "done" }], timestamp: now - 350000 },
      ],
      state: {},
      previous: { model: { provider: "google", id: "gemini-3.8-flash" }, thinkingLevel: "medium" },
    },
    makeCtx(0),
  );
  assert.equal(traces[3].cacheState.state, "expired");
  assert.equal(traces[3].selected.modelId, "gemini-3.8-flash");
  assert.equal(traces[3].policyRuleFired, "cold-cache-stay");

  // 5. Cross-provider switch marks cacheState.state === "cross-provider".
  await route(
    {
      reason: "continuation",
      messages: [
        { role: "user", content: "Patch src/payments/auth.ts", timestamp: now - 5000 },
        { role: "assistant", content: [{ type: "text", text: "ok" }], timestamp: now - 1000 },
      ],
      state: {},
      previous: { model: { provider: "google", id: "gemini-3.1-flash-lite" }, thinkingLevel: "low" },
    },
    makeCtx(0),
  );
  assert.equal(traces[4].cacheState.state, "cross-provider");
  assert.equal(traces[4].selected.provider, "openrouter");
});

test("exact savings threshold boundaries and forced escalation override", async () => {
  const stay = {
    inputTokens: 1000,
    cacheReadTokens: 0,
    cacheWriteTokens: 1000,
    outputTokens: 100,
    inputCostUsd: 0.01,
    cacheReadCostUsd: 0,
    cacheWriteCostUsd: 0,
    outputCostUsd: 0.09,
    totalCostUsd: 0.1,
  };
  const exactPass = { ...stay, totalCostUsd: 0.09 }; // savingsUsd = 0.01 (== 0.01), ratio = 0.10 (>= 0.08)
  const belowUsd = { ...stay, totalCostUsd: 0.0905 }; // savingsUsd = 0.0095 (< 0.01)
  const belowRatio = { ...stay, totalCostUsd: 0.093 }; // ratio = 0.07 (< 0.08)

  assert.equal(
    switchIsWorthIt({ stay, switchCost: exactPass, cacheWarm: true, switchEconomics: { warmMinimumSavingsUsd: 0.01, warmMinimumSavingsRatio: 0.08, coldMinimumSavingsUsd: 0, coldMinimumSavingsRatio: 0.02, switchingOverheadUsd: 0 } }).allowed,
    true,
  );
  assert.equal(
    switchIsWorthIt({ stay, switchCost: belowUsd, cacheWarm: true, switchEconomics: { warmMinimumSavingsUsd: 0.01, warmMinimumSavingsRatio: 0.08, coldMinimumSavingsUsd: 0, coldMinimumSavingsRatio: 0.02, switchingOverheadUsd: 0 } }).allowed,
    false,
  );
  assert.equal(
    switchIsWorthIt({ stay, switchCost: belowRatio, cacheWarm: true, switchEconomics: { warmMinimumSavingsUsd: 0.01, warmMinimumSavingsRatio: 0.08, coldMinimumSavingsUsd: 0, coldMinimumSavingsRatio: 0.02, switchingOverheadUsd: 0 } }).allowed,
    false,
  );

  // Switching overhead can flip a marginal cold-cache switch to stay.
  const customPolicy = structuredClone(policy);
  customPolicy.switchEconomics.switchingOverheadUsd = 0.02;
  const smallSwitch = await evaluateDecision({
    level: "session",
    reason: "continuation",
    features: {
      userText: "Small refactor",
      latestText: "ok",
      turnCount: 2,
      failedCommands: 0,
      failingTests: 0,
      repeatedEditRegions: 0,
      turnsWithoutProgress: 0,
      consecutiveProgressTurns: 3,
      sensitive: false,
      sensitiveMatches: [],
      compactionCount: 0,
      prefixTokensEstimate: 500,
      lastPromptTokens: 500,
      cumulativeCostUsd: 0.001,
    },
    previous: { provider: "google", modelId: "gemini-3.8-flash", thinkingLevel: "medium" },
    policy: customPolicy,
    engine: rulesEngine,
    compactionCount: 0,
    latestAssistantTimestamp: Date.now() - 400000,
  });
  assert.equal(smallSwitch.trace.selected.modelId, "gemini-3.8-flash");
  assert.equal(smallSwitch.trace.policyRuleFired, "cold-cache-stay");

  // Forced escalation despite higher cold-cache switch cost.
  const forcedCold = await evaluateDecision({
    level: "session",
    reason: "continuation",
    features: {
      userText: "Fix unit tests",
      latestText: "pytest failed",
      turnCount: 3,
      failedCommands: 2,
      failingTests: 1,
      repeatedEditRegions: 0,
      turnsWithoutProgress: 3,
      consecutiveProgressTurns: 0,
      sensitive: false,
      sensitiveMatches: [],
      compactionCount: 0,
      prefixTokensEstimate: 4000,
      lastPromptTokens: 4000,
      cumulativeCostUsd: 0.002,
    },
    previous: { provider: "google", modelId: "gemini-3.1-flash-lite", thinkingLevel: "low" },
    policy,
    engine: rulesEngine,
    compactionCount: 0,
    latestAssistantTimestamp: Date.now() - 400000,
  });
  assert.equal(forcedCold.trace.selected.modelId, "gemini-3.5-flash");
  assert.match(forcedCold.trace.policyRuleFired, /cold-cache-escalation/);
});
