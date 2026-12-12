import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true });
const { loadPolicy } = jiti("../src/policy.ts");
const { evaluateDecision, makeRoute, PolicyViolationError } = jiti("../src/router.ts");
const { createHostedClassifierEngine } = jiti("../src/engines/classifier.ts");
const { rulesEngine } = jiti("../src/engines/rules.ts");
const { costAwareEngine } = jiti("../src/engines/costAware.ts");

const policy = loadPolicy();

test("exhaustive combination matrix preserves mandatory policy invariants across all paths", async () => {
  const suggestions = [
    { provider: "google", modelId: "gemini-3.1-flash-lite", thinkingLevel: "low" },
    { provider: "google", modelId: "gemini-3.8-flash", thinkingLevel: "medium" },
    { provider: "google", modelId: "gemini-3.5-flash", thinkingLevel: "high" },
    { provider: "unknown", modelId: "removed-model", thinkingLevel: "low" },
    { provider: "openrouter", modelId: "nvidia/nemotron-3-ultra-550b-a55b:free", thinkingLevel: "medium" },
  ];
  const prevRefs = [
    undefined,
    { provider: "google", modelId: "gemini-3.1-flash-lite", thinkingLevel: "low" },
    { provider: "google", modelId: "gemini-3.5-flash", thinkingLevel: "high" },
    { provider: "removed", modelId: "deleted-model", thinkingLevel: "low" },
  ];

  let cases = 0;
  for (const sensitive of [false, true]) {
    for (const failing of [false, true]) {
      for (const reason of ["user", "continuation", "retry"]) {
        for (const cumulativeCostUsd of [0.01, 3.0]) {
          for (const prev of prevRefs) {
            for (const sug of suggestions) {
              cases++;
              const res = await evaluateDecision({
                level: "session",
                reason,
                features: {
                  userText: sensitive ? "Fix src/payments/ledger.ts" : "Fix helper function",
                  latestText: failing ? "pytest failed" : "ok",
                  turnCount: 3,
                  failedCommands: failing ? 2 : 0,
                  failingTests: failing ? 1 : 0,
                  repeatedEditRegions: 0,
                  turnsWithoutProgress: failing ? 3 : 0,
                  consecutiveProgressTurns: failing ? 0 : 1,
                  sensitive,
                  sensitiveMatches: sensitive ? ["payments"] : [],
                  compactionCount: 0,
                  prefixTokensEstimate: 3000,
                  lastPromptTokens: 3000,
                  cumulativeCostUsd,
                },
                previous: prev,
                policy,
                engine: {
                  name: "matrix-engine",
                  version: "1.0.0",
                  suggest: () => ({ ...sug, confidence: 0.9, rationale: "matrix", signals: [] }),
                },
                compactionCount: 0,
                latestAssistantTimestamp: Date.now() - 2000,
              });

              const model = policy.models.find(
                (m) => m.provider === res.trace.selected.provider && m.modelId === res.trace.selected.modelId,
              );
              assert.ok(model, `Non-allowlisted selection in case ${cases}`);
              if (sensitive) {
                assert.ok(model.tier >= policy.floors.sensitiveMinimumTier, `Sensitive floor violated in case ${cases}`);
              } else if (failing && cumulativeCostUsd < policy.costCeilingUsdPerTask) {
                assert.ok(model.tier >= policy.floors.failedStepUpMinimumTier, `Failure floor violated in case ${cases}`);
              }
              assert.ok(model.tier >= policy.floors.defaultMinimumTier);
              assert.ok(model.tier >= policy.stepDown.neverBelowTier);
            }
          }
        }
      }
    }
  }
  assert.equal(cases, 2 * 2 * 3 * 2 * 4 * 5);
});

test("allowed-model-fallback honors sensitive and failure floors even when openrouter is removed", async () => {
  const noOpenRouter = structuredClone(policy);
  noOpenRouter.models = noOpenRouter.models.filter((m) => m.provider !== "openrouter");

  const res = await evaluateDecision({
    level: "session",
    reason: "continuation",
    features: {
      userText: "Fix src/auth/tokens.ts",
      latestText: "edit auth",
      turnCount: 2,
      failedCommands: 0,
      failingTests: 0,
      repeatedEditRegions: 0,
      turnsWithoutProgress: 0,
      consecutiveProgressTurns: 2,
      sensitive: true,
      sensitiveMatches: ["auth"],
      compactionCount: 0,
      prefixTokensEstimate: 2000,
      lastPromptTokens: 2000,
      cumulativeCostUsd: 0.01,
    },
    policy: noOpenRouter,
    engine: {
      name: "stale-engine",
      version: "1.0.0",
      suggest: () => ({
        provider: "openrouter",
        modelId: "nvidia/nemotron-3-ultra-550b-a55b:free", // removed from allowlist!
        thinkingLevel: "medium",
        confidence: 0.8,
        rationale: "stale openrouter",
        signals: [],
      }),
    },
    compactionCount: 0,
  });
  assert.equal(res.trace.selected.provider, "google");
  assert.equal(res.trace.selected.modelId, "gemini-3.8-flash");
  assert.match(res.trace.policyRuleFired, /allowed-model-fallback\+sensitive-path-floor/);
});

test("explicit PolicyViolationError when no allowlisted model satisfies mandatory floor", async () => {
  const impossible = structuredClone(policy);
  impossible.floors.sensitiveMinimumTier = 99;
  await assert.rejects(
    () =>
      evaluateDecision({
        level: "session",
        reason: "user",
        features: {
          userText: "Fix src/payments/pay.ts",
          latestText: "Fix src/payments/pay.ts",
          turnCount: 0,
          failedCommands: 0,
          failingTests: 0,
          repeatedEditRegions: 0,
          turnsWithoutProgress: 0,
          consecutiveProgressTurns: 0,
          sensitive: true,
          sensitiveMatches: ["payments"],
          compactionCount: 0,
          prefixTokensEstimate: 200,
          cumulativeCostUsd: 0,
        },
        policy: impossible,
        engine: rulesEngine,
        compactionCount: 0,
      }),
    (err) => err instanceof PolicyViolationError,
  );
});

test("hostedClassifier handles malformed JSON, HTTP 500, and timeout with deterministic floor-safe fallback", async () => {
  process.env.ROUTED_HARNESS_DECISION_URL = "https://example.invalid/classify";
  process.env.ROUTED_HARNESS_DECISION_KEY = "test-key";

  try {
    const cases = [
      async () => new Response("not-json-at-all", { status: 200 }),
      async () => new Response("internal error", { status: 500 }),
      async () => {
        throw new Error("request timed out");
      },
    ];
    for (const mockFetch of cases) {
      const engine = createHostedClassifierEngine(mockFetch);
      const res = await evaluateDecision({
        level: "session",
        reason: "user",
        features: {
          userText: "Touch src/payments/charge.ts",
          latestText: "Touch src/payments/charge.ts",
          turnCount: 0,
          failedCommands: 0,
          failingTests: 0,
          repeatedEditRegions: 0,
          turnsWithoutProgress: 0,
          consecutiveProgressTurns: 0,
          sensitive: true,
          sensitiveMatches: ["payments"],
          compactionCount: 0,
          prefixTokensEstimate: 500,
          cumulativeCostUsd: 0,
        },
        policy,
        engine,
        compactionCount: 0,
      });
      assert.ok(res.trace.engineOutput.signals.includes("hosted-classifier-error-fallback"));
      assert.equal(res.trace.selected.modelId, "nvidia/nemotron-3-ultra-550b-a55b:free");
    }
  } finally {
    delete process.env.ROUTED_HARNESS_DECISION_URL;
    delete process.env.ROUTED_HARNESS_DECISION_KEY;
  }
});

test("TypeScript evaluateDecision and Python replay_policy.py agree 100% on shared v0.4.0 fixture", async () => {
  const fixtureTraces = [];
  const inputs = [
    {
      reason: "user",
      features: {
        userText: "Fix src/auth/login.ts",
        latestText: "Fix src/auth/login.ts",
        turnCount: 0,
        failedCommands: 0,
        failingTests: 0,
        repeatedEditRegions: 0,
        turnsWithoutProgress: 0,
        consecutiveProgressTurns: 0,
        sensitive: true,
        sensitiveMatches: ["auth"],
        compactionCount: 0,
        prefixTokensEstimate: 1000,
        cumulativeCostUsd: 0,
      },
    },
    {
      reason: "continuation",
      previous: { provider: "google", modelId: "gemini-3.8-flash", thinkingLevel: "medium" },
      latestAssistantTimestamp: Date.now() - 400000,
      features: {
        userText: "Clean up docs",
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
        prefixTokensEstimate: 50000,
        lastPromptTokens: 50000,
        cumulativeCostUsd: 0.02,
      },
    },
    {
      reason: "continuation",
      previous: { provider: "google", modelId: "gemini-3.1-flash-lite", thinkingLevel: "low" },
      latestAssistantTimestamp: Date.now() - 2000,
      features: {
        userText: "Fix copier",
        latestText: "stalled",
        turnCount: 4,
        failedCommands: 1,
        failingTests: 0,
        repeatedEditRegions: 0,
        turnsWithoutProgress: 3,
        consecutiveProgressTurns: 0,
        sensitive: false,
        sensitiveMatches: [],
        compactionCount: 0,
        prefixTokensEstimate: 4049,
        lastPromptTokens: 4049,
        cumulativeCostUsd: 0.0035,
        toolCallHistoryModels: [{ provider: "google", modelId: "gemini-3.1-flash-lite", hasThoughtSignature: true }],
      },
    },
  ];

  for (const [idx, inp] of inputs.entries()) {
    const out = await evaluateDecision({
      level: "session",
      reason: inp.reason,
      features: inp.features,
      previous: inp.previous,
      policy,
      engine: idx === 1 ? costAwareEngine : rulesEngine,
      compactionCount: 0,
      latestAssistantTimestamp: inp.latestAssistantTimestamp,
      sessionId: `parity-${idx}`,
    });
    fixtureTraces.push(out.trace);
  }

  const tmpPath = resolve(process.cwd(), "smoke-artifacts/.parity-fixture.jsonl");
  writeFileSync(tmpPath, fixtureTraces.map((t) => JSON.stringify(t)).join("\n") + "\n");
  try {
    const raw = execFileSync(
      "python3",
      ["scripts/replay_policy.py", "--traces", tmpPath, "--policy", "policy/router-policy.json", "--mode", "v04"],
      { encoding: "utf8" },
    );
    const parsed = JSON.parse(raw);
    assert.equal(parsed.total, 3);
    assert.equal(parsed.changed, 0);
    assert.equal(parsed.floorViolations, 0);
  } finally {
    rmSync(tmpPath, { force: true });
  }
});


test("fail-closed blocked decisions emit structured constraints, candidate rejections, and preserve conversation", async () => {
  // 1. enforceFloors impossible constraint records structured blocked trace with candidate rejections.
  const onlyTier1 = structuredClone(policy);
  onlyTier1.models = onlyTier1.models.filter((m) => m.tier === 1);
  const blockedTraces = [];
  const route = makeRoute({
    policy: onlyTier1,
    engines: { rules: rulesEngine },
    engineName: "rules",
    isDisabled: () => false,
    onBlockedDecision: (t) => blockedTraces.push(t),
  });

  await assert.rejects(
    () =>
      route(
        {
          reason: "user",
          messages: [{ role: "user", content: "Edit src/payments/settle.ts", timestamp: Date.now() }],
          state: {},
        },
        {
          sessionManager: { getBranch: () => [], getSessionId: () => "blk-1" },
          modelRegistry: { find: (p, id) => ({ provider: p, id }) },
        },
      ),
    (err) => {
      assert.ok(err instanceof PolicyViolationError);
      assert.ok(err.trace);
      assert.equal(err.trace.taskOutcome, "blocked");
      assert.ok(err.trace.violatedConstraints?.some((v) => v.includes("sensitiveMinimumTier")));
      assert.equal(err.trace.rejectedCandidates?.length, 1);
      assert.match(err.trace.rejectedCandidates[0].reasons.join(";"), /mandatoryMinimumTier|sensitiveMinimumTier/);
      return true;
    },
  );
  assert.equal(blockedTraces.length, 1);
  assert.equal(blockedTraces[0].policyRuleFired, "policy-no-eligible-model");

  // 2. Provider missing from Pi modelRegistry fails closed with provider-registry-availability blocked trace.
  const registryBlocked = [];
  const missingProviderRoute = makeRoute({
    policy,
    engines: { rules: rulesEngine },
    engineName: "rules",
    isDisabled: () => false,
    onBlockedDecision: (t) => registryBlocked.push(t),
  });
  await assert.rejects(
    () =>
      missingProviderRoute(
        {
          reason: "user",
          messages: [{ role: "user", content: "Check readme", timestamp: Date.now() }],
          state: {},
        },
        {
          sessionManager: { getBranch: () => [], getSessionId: () => "blk-reg" },
          modelRegistry: { find: () => undefined },
        },
      ),
    (err) => err instanceof PolicyViolationError && err.trace?.violatedConstraints?.includes("provider-registry-availability"),
  );
  assert.equal(registryBlocked.length, 1);
  assert.equal(registryBlocked[0].taskOutcome, "blocked");

  // 3. Invalid/empty engine suggestion safely falls back to floor-compliant model when eligible model exists.
  const bogusEngine = {
    name: "bogus",
    version: "0.1.0",
    suggest: () => ({
      provider: "",
      modelId: "",
      thinkingLevel: "off",
      confidence: 0,
      rationale: "malformed",
      signals: [],
    }),
  };
  const recovered = await evaluateDecision({
    level: "session",
    reason: "user",
    features: {
      userText: "Fix src/auth/session.ts",
      latestText: "Fix src/auth/session.ts",
      turnCount: 0,
      failedCommands: 0,
      failingTests: 0,
      repeatedEditRegions: 0,
      turnsWithoutProgress: 0,
      consecutiveProgressTurns: 0,
      sensitive: true,
      sensitiveMatches: ["auth"],
      compactionCount: 0,
      prefixTokensEstimate: 400,
      cumulativeCostUsd: 0,
    },
    policy,
    engine: bogusEngine,
    compactionCount: 0,
  });
  assert.equal(recovered.trace.selected.provider, "openrouter");
  assert.match(recovered.trace.policyRuleFired, /allowed-model-fallback/);
});
