import { createHash, randomUUID } from "node:crypto";
import { estimateCallCost, switchIsWorthIt } from "./cost.ts";
import { extractFeatures } from "./features.ts";
import { cheapestModel, findPolicyModel, minimumTierModel, strongestModel } from "./policy.ts";
import { appendDecisionTrace } from "./trace.ts";
import type {
  DecisionEngine,
  DecisionTrace,
  EngineInput,
  EngineSuggestion,
  PolicyModel,
  RouterPolicy,
  RoutingLevel,
  SessionFeatures,
  SubtaskMode,
  ThinkingLevel,
} from "./types.ts";

export interface RouterState {
  compactionCount: number;
  lastCompactionTimestamp?: number;
  lastProvider?: string;
  lastModelId?: string;
  decisionId?: string;
}

export interface PhysicalRef {
  provider: string;
  modelId: string;
  thinkingLevel?: string;
}

function hashText(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

function modelTier(policy: RouterPolicy, ref?: PhysicalRef): number | undefined {
  if (!ref) return undefined;
  return findPolicyModel(policy, ref.provider, ref.modelId)?.tier;
}

function previousRef(previous: any): PhysicalRef | undefined {
  if (!previous?.model) return undefined;
  return {
    provider: previous.model.provider,
    modelId: previous.model.id,
    thinkingLevel: previous.thinkingLevel,
  };
}

function failedRef(failed: any): PhysicalRef | undefined {
  if (!failed?.model) return undefined;
  return {
    provider: failed.model.provider,
    modelId: failed.model.id,
    thinkingLevel: failed.thinkingLevel,
  };
}

function hasFailureSignal(features: SessionFeatures): boolean {
  return (
    features.failingTests > 0 ||
    features.failedCommands >= 2 ||
    features.repeatedEditRegions >= 2 ||
    features.turnsWithoutProgress >= 3
  );
}

export function enforceFloors(
  suggestion: EngineSuggestion,
  input: EngineInput,
): { suggestion: EngineSuggestion; rule: string } {
  const { policy, features } = input;
  const suggested = findPolicyModel(policy, suggestion.provider, suggestion.modelId);
  if (!suggested) {
    const fallback = minimumTierModel(policy, policy.floors.defaultMinimumTier);
    return {
      suggestion: {
        ...suggestion,
        provider: fallback.provider,
        modelId: fallback.modelId,
        rationale: `${suggestion.rationale}; replaced non-allowlisted model`,
      },
      rule: "allowed-model-fallback",
    };
  }

  const failureFloor = hasFailureSignal(features) ? policy.floors.failedStepUpMinimumTier : 0;
  const sensitiveFloor = features.sensitive ? policy.floors.sensitiveMinimumTier : 0;
  const minimumTier = Math.max(
    policy.floors.defaultMinimumTier,
    policy.stepDown.neverBelowTier,
    sensitiveFloor,
    failureFloor,
  );

  if (suggested.tier < minimumTier) {
    const replacement = minimumTierModel(policy, minimumTier, suggested.provider);
    const rule =
      sensitiveFloor >= failureFloor && sensitiveFloor > policy.floors.defaultMinimumTier
        ? "sensitive-path-floor"
        : failureFloor > policy.floors.defaultMinimumTier
          ? "failure-step-up-floor"
          : "default-floor";
    return {
      suggestion: {
        ...suggestion,
        provider: replacement.provider,
        modelId: replacement.modelId,
        rationale: `${suggestion.rationale}; policy floor raised tier ${suggested.tier} to ${replacement.tier}`,
      },
      rule,
    };
  }
  return { suggestion, rule: "engine-suggestion-allowed" };
}

function applyCeilingAndLatency(
  suggestion: EngineSuggestion,
  input: EngineInput,
  currentRule: string,
): { suggestion: EngineSuggestion; rule: string; costCeilingTriggered: boolean } {
  const { policy, features } = input;
  let next = { ...suggestion };
  let rule = currentRule;
  let costCeilingTriggered = false;

  if (features.cumulativeCostUsd >= policy.costCeilingUsdPerTask && !features.sensitive) {
    const floorModel = minimumTierModel(
      policy,
      Math.max(policy.floors.defaultMinimumTier, policy.stepDown.neverBelowTier),
    );
    const current = findPolicyModel(policy, next.provider, next.modelId);
    if (!current || current.tier > floorModel.tier) {
      next = {
        ...next,
        provider: floorModel.provider,
        modelId: floorModel.modelId,
        thinkingLevel: "low",
        rationale: `${next.rationale}; task cost $${features.cumulativeCostUsd.toFixed(4)} reached ceiling $${policy.costCeilingUsdPerTask.toFixed(2)}`,
      };
      rule = "cost-ceiling-cap";
      costCeilingTriggered = true;
    }
  }

  if (
    features.lastDurationMs !== undefined &&
    features.lastDurationMs > policy.latencyTargetMsPerCall &&
    !features.sensitive &&
    !hasFailureSignal(features) &&
    ["high", "xhigh", "max"].includes(next.thinkingLevel)
  ) {
    next = {
      ...next,
      thinkingLevel: "medium",
      rationale: `${next.rationale}; reduced thinking effort after ${features.lastDurationMs}ms exceeded ${policy.latencyTargetMsPerCall}ms latency target`,
    };
    rule = `${rule}+latency-target-guard`;
  }

  return { suggestion: next, rule, costCeilingTriggered };
}

function applyNoSwitchRules(
  suggestion: EngineSuggestion,
  input: EngineInput,
  costCeilingTriggered: boolean,
): { suggestion: EngineSuggestion; rule?: string } {
  if (input.level === "subtask") return { suggestion };
  const previous = input.previous;
  if (!previous) return { suggestion };
  const suggestedTier = modelTier(input.policy, suggestion) ?? 1;
  const previousTier = modelTier(input.policy, previous) ?? suggestedTier;

  if (input.reason === "retry" && input.policy.noSwitchRetry) {
    return {
      suggestion: {
        ...suggestion,
        provider: previous.provider,
        modelId: previous.modelId,
        thinkingLevel: (previous.thinkingLevel as ThinkingLevel) ?? suggestion.thinkingLevel,
        rationale: "retry stays on failed/previous model to preserve cache and avoid compounding failure",
      },
      rule: "no-switch-retry",
    };
  }

  if (
    !costCeilingTriggered &&
    suggestedTier < previousTier &&
    input.features.consecutiveProgressTurns < input.policy.stepDown.requireConsecutiveProgressTurns
  ) {
    return {
      suggestion: {
        ...suggestion,
        provider: previous.provider,
        modelId: previous.modelId,
        thinkingLevel: (previous.thinkingLevel as ThinkingLevel) ?? suggestion.thinkingLevel,
        rationale: `step-down blocked (${input.features.consecutiveProgressTurns}/${input.policy.stepDown.requireConsecutiveProgressTurns} consecutive progress turns)`,
      },
      rule: "step-down-progress-gate",
    };
  }
  return { suggestion };
}

function cacheStateFor(args: {
  policyModel?: PolicyModel;
  previous?: PhysicalRef;
  latestAssistantTimestamp?: number;
  compactionCount: number;
  previousCompactionCount?: number;
  compactionResetPending?: boolean;
}): { warm: boolean; millisecondsSinceLastCall?: number; cacheLifetimeSeconds?: number; compactionSinceLastCall: boolean } {
  const now = Date.now();
  const elapsed = args.latestAssistantTimestamp ? now - args.latestAssistantTimestamp : undefined;
  const lifetime = args.policyModel?.cacheLifetimeSeconds;
  const compactionSinceLastCall =
    Boolean(args.compactionResetPending) || (args.previousCompactionCount ?? 0) < args.compactionCount;
  return {
    warm: Boolean(
      args.previous &&
        elapsed !== undefined &&
        lifetime !== undefined &&
        elapsed < lifetime * 1000 &&
        !compactionSinceLastCall,
    ),
    millisecondsSinceLastCall: elapsed,
    cacheLifetimeSeconds: lifetime,
    compactionSinceLastCall,
  };
}

function latestAssistantTimestamp(messages: readonly any[]): number | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === "assistant" && typeof messages[i]?.timestamp === "number") return messages[i].timestamp;
  }
  return undefined;
}

function compactionCount(ctx: any): number {
  try {
    return ctx.sessionManager.getBranch().filter((entry: any) => entry.type === "compaction").length;
  } catch {
    return 0;
  }
}

export async function evaluateDecision(args: {
  level: RoutingLevel;
  reason: EngineInput["reason"];
  features: SessionFeatures;
  previous?: PhysicalRef;
  failed?: EngineInput["failed"];
  subtask?: { title: string; mode: SubtaskMode; targetPaths: string[]; specChars: number };
  policy: RouterPolicy;
  engine: DecisionEngine;
  compactionCount: number;
  previousCompactionCount?: number;
  compactionResetPending?: boolean;
  latestAssistantTimestamp?: number;
  sessionId?: string;
}): Promise<{ trace: DecisionTrace; finalSuggestion: EngineSuggestion }> {
  const priorPolicyModel = args.previous
    ? findPolicyModel(args.policy, args.previous.provider, args.previous.modelId)
    : undefined;

  const engineInput: EngineInput = {
    level: args.level,
    reason: args.reason,
    features: args.features,
    previous: args.previous ? { ...args.previous, tier: modelTier(args.policy, args.previous) } : undefined,
    failed: args.failed,
    subtask: args.subtask
      ? { title: args.subtask.title, mode: args.subtask.mode, targetPaths: args.subtask.targetPaths }
      : undefined,
    policy: args.policy,
  };

  const rawSuggestion = await args.engine.suggest(engineInput);
  const floored = enforceFloors(rawSuggestion, engineInput);
  const ceilingApplied = applyCeilingAndLatency(floored.suggestion, engineInput, floored.rule);
  const noSwitch = applyNoSwitchRules(ceilingApplied.suggestion, engineInput, ceilingApplied.costCeilingTriggered);
  const finalSuggestion = { ...noSwitch.suggestion };

  let policyRuleFired = noSwitch.rule ?? ceilingApplied.rule;
  let selectedPolicyModel = findPolicyModel(args.policy, finalSuggestion.provider, finalSuggestion.modelId);
  if (!selectedPolicyModel) {
    throw new Error(`selected model is not in policy: ${finalSuggestion.provider}/${finalSuggestion.modelId}`);
  }

  const cache = cacheStateFor({
    policyModel: priorPolicyModel,
    previous: args.level === "subtask" ? undefined : args.previous,
    latestAssistantTimestamp: args.latestAssistantTimestamp,
    compactionCount: args.compactionCount,
    previousCompactionCount: args.previousCompactionCount,
    compactionResetPending: args.compactionResetPending,
  });

  const prefixSource = args.features.lastPromptTokens ? "measured" : "heuristic";
  const prefixTokens =
    args.level === "subtask"
      ? args.features.prefixTokensEstimate
      : args.features.lastPromptTokens ?? args.features.prefixTokensEstimate;

  // For sub-tasks, stayEstimate models running the fresh sub-task spec on the parent/strong baseline cold.
  const stayBaselineModel = priorPolicyModel ?? strongestModel(args.policy);
  const stayEstimate = estimateCallCost({
    model: stayBaselineModel,
    prefixTokens,
    cacheWarm: args.level === "subtask" ? false : cache.warm,
    prefixSource,
  });

  const sameModel =
    args.level === "session" &&
    Boolean(args.previous && args.previous.provider === finalSuggestion.provider && args.previous.modelId === finalSuggestion.modelId);

  const switchEstimate = sameModel
    ? stayEstimate
    : estimateCallCost({
        model: selectedPolicyModel,
        prefixTokens,
        cacheWarm: false,
        prefixSource,
      });

  if (args.level === "session" && args.previous && !sameModel) {
    const economics = switchIsWorthIt({
      stay: stayEstimate,
      switchCost: switchEstimate,
      minimumSavingsUsd: args.policy.minimumSavingsUsdToSwitch,
      minimumSavingsRatio: args.policy.minimumSavingsRatioToSwitch,
    });
    const steppingUp = (selectedPolicyModel?.tier ?? 0) > (priorPolicyModel?.tier ?? 0);
    if (!economics.allowed && !steppingUp && !args.features.sensitive && !ceilingApplied.costCeilingTriggered) {
      finalSuggestion.provider = args.previous.provider;
      finalSuggestion.modelId = args.previous.modelId;
      finalSuggestion.thinkingLevel =
        (args.previous.thinkingLevel as ThinkingLevel) ?? finalSuggestion.thinkingLevel;
      finalSuggestion.rationale = `${finalSuggestion.rationale}; ${economics.reason}`;
      policyRuleFired = "cache-aware-no-switch";
      selectedPolicyModel = findPolicyModel(args.policy, finalSuggestion.provider, finalSuggestion.modelId)!;
    } else if (!economics.allowed && steppingUp) {
      policyRuleFired = `${policyRuleFired}+step-up-despite-switch-cost`;
    }
  }

  const decisionId = randomUUID();
  const trace: DecisionTrace = {
    schemaVersion: 1,
    decisionId,
    sessionId: args.sessionId,
    timestamp: new Date().toISOString(),
    level: args.level,
    engineName: args.engine.name,
    engineVersion: args.engine.version,
    policyVersion: args.policy.version,
    requestReason: args.reason,
    engineInputs: {
      ...engineInput,
      features: {
        ...engineInput.features,
        userText: `[sha256:${hashText(engineInput.features.userText)}]`,
        latestText: `[sha256:${hashText(engineInput.features.latestText)}]`,
      },
    },
    engineOutput: finalSuggestion,
    policyRuleFired,
    selected: {
      provider: finalSuggestion.provider,
      modelId: finalSuggestion.modelId,
      thinkingLevel: finalSuggestion.thinkingLevel,
    },
    previous: engineInput.previous,
    ...(args.subtask ? { subtask: args.subtask } : {}),
    stayEstimate,
    switchEstimate,
    cacheState: cache,
    taskOutcome: null,
  };

  return { trace, finalSuggestion };
}

export function makeRoute(args: {
  policy: RouterPolicy;
  engines: Record<string, DecisionEngine>;
  engineName: string;
  isDisabled: () => boolean;
  getExtraCostUsd?: () => number;
  consumeCompactionReset?: () => boolean;
  getSessionId?: () => string | undefined;
  onDecision?: (trace: DecisionTrace) => void;
}) {
  return async function route(request: any, ctx: any) {
    const engine = args.engines[args.engineName] ?? args.engines.rules;
    const compactions = compactionCount(ctx);
    const features = extractFeatures(
      request.messages,
      args.policy,
      compactions,
      args.getExtraCostUsd?.() ?? 0,
    );
    const previous = previousRef(request.previous) ?? failedRef(request.failed);

    if (args.isDisabled()) {
      const pinned = args.policy.routingOffPinnedModel;
      const model = ctx.modelRegistry.find(pinned.provider, pinned.modelId);
      if (!model) throw new Error(`routing-off pinned model not found: ${pinned.provider}/${pinned.modelId}`);
      return { model, thinkingLevel: pinned.thinkingLevel, state: request.state };
    }

    const sessionId =
      args.getSessionId?.() ??
      (typeof ctx?.sessionManager?.getSessionId === "function" ? ctx.sessionManager.getSessionId() : undefined);

    const { trace, finalSuggestion } = await evaluateDecision({
      level: "session",
      reason: request.reason,
      features,
      previous,
      failed: request.failed
        ? {
            provider: request.failed.model.provider,
            modelId: request.failed.model.id,
            errorMessage: request.failed.message?.errorMessage,
          }
        : undefined,
      policy: args.policy,
      engine,
      compactionCount: compactions,
      previousCompactionCount: request.state?.compactionCount,
      compactionResetPending: args.consumeCompactionReset?.() ?? false,
      latestAssistantTimestamp: latestAssistantTimestamp(request.messages),
      sessionId,
    });

    const model = ctx.modelRegistry.find(finalSuggestion.provider, finalSuggestion.modelId);
    if (!model) {
      throw new Error(
        `model not in Pi catalog or credentials unavailable: ${finalSuggestion.provider}/${finalSuggestion.modelId}`,
      );
    }

    if (args.onDecision) args.onDecision(trace);
    else appendDecisionTrace(trace);

    return {
      model,
      thinkingLevel: finalSuggestion.thinkingLevel,
      state: {
        ...(request.state ?? {}),
        compactionCount: compactions,
        lastProvider: finalSuggestion.provider,
        lastModelId: finalSuggestion.modelId,
        decisionId: trace.decisionId,
      },
    };
  };
}
