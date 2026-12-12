import { createHash, randomUUID } from "node:crypto";
import { calculateCacheLossUsd, estimateCallCost, switchIsWorthIt } from "./cost.ts";
import { extractFeatures } from "./features.ts";
import { findPolicyModel, resolveSwitchEconomics, strongestModel } from "./policy.ts";
import { appendDecisionTrace } from "./trace.ts";
import type {
  CacheStateStatus,
  CandidateRejection,
  CompatibilityGuardInfo,
  CostEstimate,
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

export const ROUTER_VERSION = "0.4.1";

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

export class PolicyViolationError extends Error {
  trace?: DecisionTrace;
  constructor(message: string, trace?: DecisionTrace) {
    super(message);
    this.name = "PolicyViolationError";
    this.trace = trace;
  }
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

export function hasFailureSignal(features: SessionFeatures): boolean {
  return (
    features.failingTests > 0 ||
    features.failedCommands >= 2 ||
    features.repeatedEditRegions >= 2 ||
    features.turnsWithoutProgress >= 3
  );
}

export function isGoogleGemini3OrNewer(provider: string, modelId: string): boolean {
  if (provider !== "google") return false;
  const match = modelId.toLowerCase().match(/gemini(?:-live)?-(\d+)/);
  return Boolean(match && Number(match[1]) >= 3);
}

export function hasIncompatibleGoogleToolHistory(
  level: RoutingLevel,
  features: SessionFeatures,
  targetProvider: string,
  targetModelId: string,
): { incompatible: boolean; reason: string } {
  if (level !== "session") {
    return { incompatible: false, reason: "subtask runs in isolated context without parent history" };
  }
  if (!isGoogleGemini3OrNewer(targetProvider, targetModelId)) {
    return { incompatible: false, reason: "target does not enforce Gemini 3 thought_signature on history" };
  }
  const origins = features.toolCallHistoryModels ?? [];
  if (origins.length === 0) {
    return { incompatible: false, reason: "no prior assistant toolCall blocks in session history" };
  }
  const bad = origins.find(
    (origin) =>
      origin.provider !== targetProvider ||
      origin.modelId !== targetModelId ||
      !origin.hasThoughtSignature,
  );
  if (!bad) {
    return { incompatible: false, reason: "all prior toolCall blocks share target model with thoughtSignature" };
  }
  const detail = !bad.hasThoughtSignature
    ? `${bad.provider}/${bad.modelId} toolCall lacks thoughtSignature`
    : `pi-ai strips thoughtSignature across model boundary (${bad.provider}/${bad.modelId} -> ${targetProvider}/${targetModelId})`;
  return { incompatible: true, reason: detail };
}

export function computeMandatoryFloors(input: EngineInput): {
  sensitiveFloor: number;
  failureFloor: number;
  hardBaseFloor: number;
  mandatoryMinTier: number;
  costCeilingTriggered: boolean;
  effectiveMinTier: number;
} {
  const { policy, features } = input;
  const sensitiveFloor = features.sensitive ? policy.floors.sensitiveMinimumTier : 0;
  const failureFloor = hasFailureSignal(features) ? policy.floors.failedStepUpMinimumTier : 0;
  const hardBaseFloor = Math.max(policy.floors.defaultMinimumTier, policy.stepDown.neverBelowTier, sensitiveFloor);
  const mandatoryMinTier = Math.max(hardBaseFloor, failureFloor);
  const costCeilingTriggered = features.cumulativeCostUsd >= policy.costCeilingUsdPerTask && !features.sensitive;
  const effectiveMinTier = costCeilingTriggered ? hardBaseFloor : mandatoryMinTier;
  return { sensitiveFloor, failureFloor, hardBaseFloor, mandatoryMinTier, costCeilingTriggered, effectiveMinTier };
}

function selectEligibleTierModel(
  policy: RouterPolicy,
  minTier: number,
  preferredProvider?: string,
  filterFn?: (model: PolicyModel) => boolean,
): PolicyModel | undefined {
  const eligible = policy.models
    .filter((m) => m.tier >= minTier && (filterFn ? filterFn(m) : true))
    .sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier;
      if (a.inputUsdPerMillion !== b.inputUsdPerMillion) return a.inputUsdPerMillion - b.inputUsdPerMillion;
      if (preferredProvider) {
        const aPref = a.provider === preferredProvider ? 0 : 1;
        const bPref = b.provider === preferredProvider ? 0 : 1;
        if (aPref !== bPref) return aPref - bPref;
      }
      return 0;
    });
  return eligible[0];
}

function floorLabelForTier(
  floors: ReturnType<typeof computeMandatoryFloors>,
  policy: RouterPolicy,
): string {
  if (floors.sensitiveFloor >= floors.failureFloor && floors.sensitiveFloor > policy.floors.defaultMinimumTier) {
    return "sensitive-path-floor";
  }
  if (floors.failureFloor > policy.floors.defaultMinimumTier) {
    return "failure-step-up-floor";
  }
  return "default-floor";
}

function thinkingForTier(tier: number, current: ThinkingLevel): ThinkingLevel {
  if (current === "off" || current === "minimal") return tier >= 2 ? "medium" : "low";
  return current;
}

export function enforceFloors(
  suggestion: EngineSuggestion,
  input: EngineInput,
): { suggestion: EngineSuggestion; rule: string; overrideReason: string | null } {
  const { policy } = input;
  const floors = computeMandatoryFloors(input);
  const suggested = findPolicyModel(policy, suggestion.provider, suggestion.modelId);

  if (!suggested) {
    const fallback = selectEligibleTierModel(policy, floors.mandatoryMinTier);
    if (!fallback) {
      throw new PolicyViolationError(
        `no allowlisted model satisfies mandatory minimum tier ${floors.mandatoryMinTier}`,
      );
    }
    const elevated = floors.mandatoryMinTier > policy.floors.defaultMinimumTier;
    const rule = elevated ? `allowed-model-fallback+${floorLabelForTier(floors, policy)}` : "allowed-model-fallback";
    return {
      suggestion: {
        ...suggestion,
        provider: fallback.provider,
        modelId: fallback.modelId,
        thinkingLevel: thinkingForTier(fallback.tier, suggestion.thinkingLevel),
        rationale: `${suggestion.rationale}; replaced non-allowlisted model under tier>=${floors.mandatoryMinTier}`,
      },
      rule,
      overrideReason: `non-allowlisted suggestion ${suggestion.provider}/${suggestion.modelId} replaced honoring floor tier>=${floors.mandatoryMinTier}`,
    };
  }

  if (suggested.tier < floors.mandatoryMinTier) {
    const replacement = selectEligibleTierModel(policy, floors.mandatoryMinTier, suggested.provider);
    if (!replacement) {
      throw new PolicyViolationError(
        `no allowlisted model satisfies mandatory minimum tier ${floors.mandatoryMinTier}`,
      );
    }
    const rule = floorLabelForTier(floors, policy);
    return {
      suggestion: {
        ...suggestion,
        provider: replacement.provider,
        modelId: replacement.modelId,
        thinkingLevel: thinkingForTier(replacement.tier, suggestion.thinkingLevel),
        rationale: `${suggestion.rationale}; policy floor raised tier ${suggested.tier} to ${replacement.tier}`,
      },
      rule,
      overrideReason: `${rule} raised ${suggested.provider}/${suggested.modelId} (tier ${suggested.tier}) to ${replacement.provider}/${replacement.modelId} (tier ${replacement.tier})`,
    };
  }
  return { suggestion, rule: "engine-suggestion-allowed", overrideReason: null };
}

function applyCeilingAndLatency(
  suggestion: EngineSuggestion,
  input: EngineInput,
  currentRule: string,
  currentOverride: string | null,
): { suggestion: EngineSuggestion; rule: string; costCeilingTriggered: boolean; overrideReason: string | null } {
  const { policy, features } = input;
  const floors = computeMandatoryFloors(input);
  let next = { ...suggestion };
  let rule = currentRule;
  let overrideReason = currentOverride;

  if (floors.costCeilingTriggered) {
    const floorModel = selectEligibleTierModel(policy, floors.hardBaseFloor);
    if (!floorModel) {
      throw new PolicyViolationError(
        `no allowlisted model satisfies hard base floor ${floors.hardBaseFloor} under cost ceiling`,
      );
    }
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
      overrideReason = `cumulative cost $${features.cumulativeCostUsd.toFixed(4)} >= $${policy.costCeilingUsdPerTask.toFixed(2)} capped non-sensitive tier to ${floorModel.tier}`;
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
    overrideReason = overrideReason
      ? `${overrideReason}; latency target clamped thinking to medium`
      : `last duration ${features.lastDurationMs}ms > ${policy.latencyTargetMsPerCall}ms clamped thinking to medium`;
  }

  return { suggestion: next, rule, costCeilingTriggered: floors.costCeilingTriggered, overrideReason };
}

function applyNoSwitchRules(
  suggestion: EngineSuggestion,
  input: EngineInput,
  effectiveMinTier: number,
  costCeilingTriggered: boolean,
  currentOverride: string | null,
): { suggestion: EngineSuggestion; rule?: string; overrideReason: string | null } {
  if (input.level === "subtask") return { suggestion, overrideReason: currentOverride };
  const previous = input.previous;
  if (!previous) return { suggestion, overrideReason: currentOverride };
  const prevModel = findPolicyModel(input.policy, previous.provider, previous.modelId);
  const suggestedTier = modelTier(input.policy, suggestion) ?? 1;
  const previousTier = prevModel?.tier;
  const previousMeetsFloor = Boolean(prevModel && prevModel.tier >= effectiveMinTier);

  if (input.reason === "retry" && input.policy.noSwitchRetry) {
    if (previousMeetsFloor) {
      return {
        suggestion: {
          ...suggestion,
          provider: previous.provider,
          modelId: previous.modelId,
          thinkingLevel: (previous.thinkingLevel as ThinkingLevel) ?? suggestion.thinkingLevel,
          rationale: "retry stays on failed/previous model to preserve cache and avoid compounding failure",
        },
        rule: "no-switch-retry",
        overrideReason: "automatic retry stayed on previous model preserving warm cache",
      };
    }
    return {
      suggestion,
      overrideReason: `no-switch-retry bypassed because ${previous.provider}/${previous.modelId} violates mandatory tier>=${effectiveMinTier}`,
    };
  }

  if (
    !costCeilingTriggered &&
    previousMeetsFloor &&
    previousTier !== undefined &&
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
      overrideReason: `step-down blocked (${input.features.consecutiveProgressTurns}/${input.policy.stepDown.requireConsecutiveProgressTurns} clean progress turns)`,
    };
  }
  return { suggestion, overrideReason: currentOverride };
}

function cacheStateFor(args: {
  level: RoutingLevel;
  policyModel?: PolicyModel;
  previous?: PhysicalRef;
  latestAssistantTimestamp?: number;
  compactionCount: number;
  previousCompactionCount?: number;
  compactionResetPending?: boolean;
}): {
  warm: boolean;
  stayState: "initial" | "warm" | "expired" | "compacted";
  millisecondsSinceLastCall?: number;
  cacheLifetimeSeconds?: number;
  compactionSinceLastCall: boolean;
} {
  const now = Date.now();
  const elapsed = args.latestAssistantTimestamp ? now - args.latestAssistantTimestamp : undefined;
  const lifetime = args.policyModel?.cacheLifetimeSeconds;
  const compactionSinceLastCall =
    Boolean(args.compactionResetPending) || (args.previousCompactionCount ?? 0) < args.compactionCount;

  let stayState: "initial" | "warm" | "expired" | "compacted";
  if (args.level === "subtask" || !args.previous) {
    stayState = "initial";
  } else if (compactionSinceLastCall) {
    stayState = "compacted";
  } else if (elapsed !== undefined && lifetime !== undefined && elapsed < lifetime * 1000) {
    stayState = "warm";
  } else {
    stayState = "expired";
  }

  return {
    warm: stayState === "warm",
    stayState,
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

export function collectCandidateRejections(args: {
  policy: RouterPolicy;
  minTier: number;
  level: RoutingLevel;
  features: SessionFeatures;
  costCeilingTriggered?: boolean;
  hardBaseFloor?: number;
  unavailableRegistryKeys?: ReadonlySet<string>;
}): CandidateRejection[] {
  return args.policy.models.map((m) => {
    const reasons: string[] = [];
    if (m.tier < args.minTier) {
      reasons.push(`tier ${m.tier} < mandatoryMinimumTier ${args.minTier}`);
    }
    if (args.features.sensitive && m.tier < args.policy.floors.sensitiveMinimumTier) {
      reasons.push(`tier ${m.tier} < sensitiveMinimumTier ${args.policy.floors.sensitiveMinimumTier}`);
    }
    if (args.costCeilingTriggered && args.hardBaseFloor !== undefined && m.tier > args.hardBaseFloor) {
      reasons.push(`tier ${m.tier} > hardBaseFloor ${args.hardBaseFloor} under cost ceiling`);
    }
    const compat = hasIncompatibleGoogleToolHistory(args.level, args.features, m.provider, m.modelId);
    if (compat.incompatible) {
      reasons.push(`compatibility: ${compat.reason}`);
    }
    if (args.unavailableRegistryKeys?.has(`${m.provider}/${m.modelId}`)) {
      reasons.push("missing from Pi modelRegistry / credentials unavailable");
    }
    return {
      provider: m.provider,
      modelId: m.modelId,
      tier: m.tier,
      reasons: reasons.length ? reasons : ["eligible"],
    };
  });
}

function buildBlockedTrace(args: {
  level: RoutingLevel;
  reason: EngineInput["reason"];
  engine: DecisionEngine;
  policy: RouterPolicy;
  engineInput: EngineInput;
  rawSuggestion: EngineSuggestion;
  candidateRef: { provider: string; modelId: string; thinkingLevel: ThinkingLevel };
  mandatoryMinimumTier: number;
  blockedReason: string;
  violatedConstraints: string[];
  rejectedCandidates: CandidateRejection[];
  subtask?: { title: string; mode: SubtaskMode; targetPaths: string[]; specChars: number };
  prefixTokens: number;
  estimatedCacheLossUsd: number;
  stayEstimate: CostEstimate;
  cache: ReturnType<typeof cacheStateFor>;
  compatibilityGuard: CompatibilityGuardInfo;
  sessionId?: string;
}): DecisionTrace {
  return {
    schemaVersion: 1,
    decisionId: randomUUID(),
    sessionId: args.sessionId,
    ...(process.env.HARBOR_TASK_ID || process.env.TASK_ID
      ? { taskId: process.env.HARBOR_TASK_ID ?? process.env.TASK_ID }
      : {}),
    routerVersion: ROUTER_VERSION,
    timestamp: new Date().toISOString(),
    level: args.level,
    engineName: args.engine.name,
    engineVersion: args.engine.version,
    policyVersion: args.policy.version,
    requestReason: args.reason,
    engineInputs: {
      ...args.engineInput,
      features: {
        ...args.engineInput.features,
        userText: `[sha256:${hashText(engineInputHashSafe(args.engineInput.features.userText))}]`,
        latestText: `[sha256:${hashText(engineInputHashSafe(args.engineInput.features.latestText))}]`,
      },
    },
    engineOutput: args.rawSuggestion,
    mandatoryMinimumTier: args.mandatoryMinimumTier,
    policyRuleFired: "policy-no-eligible-model",
    decisionRule: "policy-no-eligible-model",
    overrideReason: args.blockedReason,
    blockedReason: args.blockedReason,
    violatedConstraints: args.violatedConstraints,
    rejectedCandidates: args.rejectedCandidates,
    selected: args.candidateRef,
    previous: args.engineInput.previous,
    ...(args.subtask ? { subtask: args.subtask } : {}),
    prefixTokens: args.prefixTokens,
    estimatedCacheLossUsd: args.estimatedCacheLossUsd,
    expectedSavingsUsd: 0,
    expectedSavingsRatio: 0,
    stayEstimate: args.stayEstimate,
    switchEstimate: args.stayEstimate,
    cacheState: {
      ...args.cache,
      state: args.cache.stayState,
    },
    compatibilityGuard: args.compatibilityGuard,
    taskOutcome: "blocked",
  };
}

function engineInputHashSafe(value: string): string {
  return typeof value === "string" ? value : "";
}

function assertPolicyInvariants(args: {
  policy: RouterPolicy;
  selected: EngineSuggestion;
  effectiveMinTier: number;
  level: RoutingLevel;
  features: SessionFeatures;
}): PolicyModel {
  const model = findPolicyModel(args.policy, args.selected.provider, args.selected.modelId);
  if (!model) {
    throw new PolicyViolationError(
      `policy invariant violated: selected model ${args.selected.provider}/${args.selected.modelId} is not allowlisted`,
    );
  }
  if (model.tier < args.effectiveMinTier) {
    throw new PolicyViolationError(
      `policy invariant violated: ${model.provider}/${model.modelId} tier ${model.tier} < mandatory tier ${args.effectiveMinTier}`,
    );
  }
  if (args.features.sensitive && model.tier < args.policy.floors.sensitiveMinimumTier) {
    throw new PolicyViolationError(
      `policy invariant violated: sensitive work routed to tier ${model.tier} < ${args.policy.floors.sensitiveMinimumTier}`,
    );
  }
  const compat = hasIncompatibleGoogleToolHistory(args.level, args.features, model.provider, model.modelId);
  if (compat.incompatible) {
    throw new PolicyViolationError(
      `policy compatibility invariant violated for ${model.provider}/${model.modelId}: ${compat.reason}`,
    );
  }
  return model;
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
  const switchEconomics = resolveSwitchEconomics(args.policy);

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

  const floors = computeMandatoryFloors(engineInput);
  const rawSuggestion = await args.engine.suggest(engineInput);

  const cache = cacheStateFor({
    level: args.level,
    policyModel: priorPolicyModel,
    previous: args.previous,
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
  const stayBaselineModel = priorPolicyModel ?? strongestModel(args.policy);
  const stayEstimate = estimateCallCost({
    model: stayBaselineModel,
    prefixTokens,
    cacheWarm: args.level === "subtask" ? false : cache.warm,
    prefixSource,
  });
  const estimatedCacheLossUsd =
    args.level === "session" && args.previous
      ? calculateCacheLossUsd({
          stayModel: stayBaselineModel,
          prefixTokens,
          cacheWarm: cache.warm,
        })
      : 0;

  let floored: ReturnType<typeof enforceFloors>;
  try {
    floored = enforceFloors(rawSuggestion, engineInput);
  } catch (err) {
    if (err instanceof PolicyViolationError && !err.trace) {
      const violated: string[] = [`mandatoryMinimumTier>=${floors.mandatoryMinTier}`];
      if (args.features.sensitive) violated.push(`sensitiveMinimumTier>=${args.policy.floors.sensitiveMinimumTier}`);
      if (hasFailureSignal(args.features)) violated.push(`failedStepUpMinimumTier>=${args.policy.floors.failedStepUpMinimumTier}`);
      const blockedTrace = buildBlockedTrace({
        level: args.level,
        reason: args.reason,
        engine: args.engine,
        policy: args.policy,
        engineInput,
        rawSuggestion,
        candidateRef: {
          provider: rawSuggestion.provider,
          modelId: rawSuggestion.modelId,
          thinkingLevel: rawSuggestion.thinkingLevel,
        },
        mandatoryMinimumTier: floors.effectiveMinTier,
        blockedReason: err.message,
        violatedConstraints: violated,
        rejectedCandidates: collectCandidateRejections({
          policy: args.policy,
          minTier: floors.mandatoryMinTier,
          level: args.level,
          features: args.features,
        }),
        subtask: args.subtask,
        prefixTokens,
        estimatedCacheLossUsd,
        stayEstimate,
        cache,
        compatibilityGuard: {
          checked: false,
          compatible: false,
          applied: false,
          reason: err.message,
        },
        sessionId: args.sessionId,
      });
      throw new PolicyViolationError(err.message, blockedTrace);
    }
    throw err;
  }

  let ceilingApplied: ReturnType<typeof applyCeilingAndLatency>;
  try {
    ceilingApplied = applyCeilingAndLatency(
      floored.suggestion,
      engineInput,
      floored.rule,
      floored.overrideReason,
    );
  } catch (err) {
    if (err instanceof PolicyViolationError && !err.trace) {
      const blockedTrace = buildBlockedTrace({
        level: args.level,
        reason: args.reason,
        engine: args.engine,
        policy: args.policy,
        engineInput,
        rawSuggestion,
        candidateRef: {
          provider: floored.suggestion.provider,
          modelId: floored.suggestion.modelId,
          thinkingLevel: floored.suggestion.thinkingLevel,
        },
        mandatoryMinimumTier: floors.effectiveMinTier,
        blockedReason: err.message,
        violatedConstraints: [`hardBaseFloor>=${floors.hardBaseFloor}`, `costCeilingUsdPerTask=${args.policy.costCeilingUsdPerTask}`],
        rejectedCandidates: collectCandidateRejections({
          policy: args.policy,
          minTier: floors.hardBaseFloor,
          level: args.level,
          features: args.features,
          costCeilingTriggered: floors.costCeilingTriggered,
          hardBaseFloor: floors.hardBaseFloor,
        }),
        subtask: args.subtask,
        prefixTokens,
        estimatedCacheLossUsd,
        stayEstimate,
        cache,
        compatibilityGuard: {
          checked: false,
          compatible: false,
          applied: false,
          reason: err.message,
        },
        sessionId: args.sessionId,
      });
      throw new PolicyViolationError(err.message, blockedTrace);
    }
    throw err;
  }

  const noSwitch = applyNoSwitchRules(
    ceilingApplied.suggestion,
    engineInput,
    floors.effectiveMinTier,
    ceilingApplied.costCeilingTriggered,
    ceilingApplied.overrideReason,
  );
  const finalSuggestion: EngineSuggestion = { ...noSwitch.suggestion };

  let policyRuleFired = noSwitch.rule ?? ceilingApplied.rule;
  let overrideReason: string | null = noSwitch.overrideReason;
  let selectedPolicyModel = findPolicyModel(args.policy, finalSuggestion.provider, finalSuggestion.modelId);
  if (!selectedPolicyModel) {
    const blockedReason = `selected model is not in policy: ${finalSuggestion.provider}/${finalSuggestion.modelId}`;
    const blockedTrace = buildBlockedTrace({
      level: args.level,
      reason: args.reason,
      engine: args.engine,
      policy: args.policy,
      engineInput,
      rawSuggestion,
      candidateRef: {
        provider: finalSuggestion.provider,
        modelId: finalSuggestion.modelId,
        thinkingLevel: finalSuggestion.thinkingLevel,
      },
      mandatoryMinimumTier: floors.effectiveMinTier,
      blockedReason,
      violatedConstraints: ["allowlist"],
      rejectedCandidates: collectCandidateRejections({
        policy: args.policy,
        minTier: floors.effectiveMinTier,
        level: args.level,
        features: args.features,
      }),
      subtask: args.subtask,
      prefixTokens,
      estimatedCacheLossUsd,
      stayEstimate,
      cache,
      compatibilityGuard: {
        checked: false,
        compatible: false,
        applied: false,
        reason: blockedReason,
      },
      sessionId: args.sessionId,
    });
    throw new PolicyViolationError(blockedReason, blockedTrace);
  }

  // Gemini thought_signature / cross-model tool-history compatibility guard.
  const initialCompat = hasIncompatibleGoogleToolHistory(
    args.level,
    args.features,
    selectedPolicyModel.provider,
    selectedPolicyModel.modelId,
  );
  let compatibilityGuard: CompatibilityGuardInfo = {
    checked: true,
    compatible: !initialCompat.incompatible,
    applied: false,
    reason: initialCompat.reason,
  };

  if (initialCompat.incompatible) {
    const prevCompat =
      priorPolicyModel &&
      priorPolicyModel.tier >= floors.effectiveMinTier &&
      !hasIncompatibleGoogleToolHistory(args.level, args.features, priorPolicyModel.provider, priorPolicyModel.modelId).incompatible
        ? priorPolicyModel
        : undefined;

    const compatiblePreferredTier = prevCompat
      ? prevCompat
      : selectEligibleTierModel(
          args.policy,
          Math.max(floors.effectiveMinTier, selectedPolicyModel.tier),
          undefined,
          (m) => !hasIncompatibleGoogleToolHistory(args.level, args.features, m.provider, m.modelId).incompatible,
        ) ??
        selectEligibleTierModel(
          args.policy,
          floors.effectiveMinTier,
          undefined,
          (m) => !hasIncompatibleGoogleToolHistory(args.level, args.features, m.provider, m.modelId).incompatible,
        );

    if (!compatiblePreferredTier) {
      const violated: string[] = [`mandatoryMinimumTier>=${floors.effectiveMinTier}`, "gemini-thought-signature-compatibility"];
      if (args.features.sensitive) violated.push(`sensitiveMinimumTier>=${args.policy.floors.sensitiveMinimumTier}`);
      if (hasFailureSignal(args.features)) violated.push(`failedStepUpMinimumTier>=${args.policy.floors.failedStepUpMinimumTier}`);
      const blockedReason = `compatibility block: ${initialCompat.reason}; no compatible model >= tier ${floors.effectiveMinTier}`;
      const blockedTrace = buildBlockedTrace({
        level: args.level,
        reason: args.reason,
        engine: args.engine,
        policy: args.policy,
        engineInput,
        rawSuggestion,
        candidateRef: {
          provider: selectedPolicyModel.provider,
          modelId: selectedPolicyModel.modelId,
          thinkingLevel: finalSuggestion.thinkingLevel,
        },
        mandatoryMinimumTier: floors.effectiveMinTier,
        blockedReason,
        violatedConstraints: violated,
        rejectedCandidates: collectCandidateRejections({
          policy: args.policy,
          minTier: floors.effectiveMinTier,
          level: args.level,
          features: args.features,
          costCeilingTriggered: ceilingApplied.costCeilingTriggered,
          hardBaseFloor: floors.hardBaseFloor,
        }),
        subtask: args.subtask,
        prefixTokens,
        estimatedCacheLossUsd,
        stayEstimate,
        cache,
        compatibilityGuard: {
          checked: true,
          compatible: false,
          applied: true,
          reason: `${initialCompat.reason}; no compatible model >= tier ${floors.effectiveMinTier}`,
          blockedModel: { provider: selectedPolicyModel.provider, modelId: selectedPolicyModel.modelId },
        },
        sessionId: args.sessionId,
      });
      throw new PolicyViolationError(
        `no compatible model satisfies floor tier>=${floors.effectiveMinTier}: ${initialCompat.reason}`,
        blockedTrace,
      );
    }

    compatibilityGuard = {
      checked: true,
      compatible: false,
      applied: true,
      reason: initialCompat.reason,
      blockedModel: { provider: selectedPolicyModel.provider, modelId: selectedPolicyModel.modelId },
      fallbackModel: { provider: compatiblePreferredTier.provider, modelId: compatiblePreferredTier.modelId },
    };
    finalSuggestion.provider = compatiblePreferredTier.provider;
    finalSuggestion.modelId = compatiblePreferredTier.modelId;
    finalSuggestion.thinkingLevel = thinkingForTier(compatiblePreferredTier.tier, finalSuggestion.thinkingLevel);
    finalSuggestion.rationale = `${finalSuggestion.rationale}; blocked incompatible Gemini switch (${initialCompat.reason}), selected ${compatiblePreferredTier.provider}/${compatiblePreferredTier.modelId}`;
    selectedPolicyModel = compatiblePreferredTier;
    policyRuleFired = `${policyRuleFired}+compatibility-guard`;
    overrideReason = overrideReason
      ? `${overrideReason}; compatibility guard blocked ${compatibilityGuard.blockedModel!.provider}/${compatibilityGuard.blockedModel!.modelId}`
      : `compatibility guard blocked ${compatibilityGuard.blockedModel!.provider}/${compatibilityGuard.blockedModel!.modelId}: ${initialCompat.reason}`;
  }

  const initialSameModel =
    args.level === "session" &&
    Boolean(args.previous && args.previous.provider === finalSuggestion.provider && args.previous.modelId === finalSuggestion.modelId);

  let switchEstimate = initialSameModel
    ? stayEstimate
    : estimateCallCost({
        model: selectedPolicyModel,
        prefixTokens,
        cacheWarm: false,
        switchingOverheadUsd: args.level === "session" ? switchEconomics.switchingOverheadUsd : 0,
        prefixSource,
      });

  const initialEconomics = switchIsWorthIt({
    stay: stayEstimate,
    switchCost: switchEstimate,
    cacheWarm: cache.warm,
    switchEconomics,
  });
  let expectedSavingsUsd = initialSameModel ? 0 : initialEconomics.savingsUsd;
  let expectedSavingsRatio = initialSameModel ? 0 : initialEconomics.savingsRatio;

  if (args.level === "session" && args.previous && !initialSameModel) {
    const canStayOnPrevious = Boolean(
      priorPolicyModel &&
        priorPolicyModel.tier >= floors.effectiveMinTier &&
        !hasIncompatibleGoogleToolHistory(args.level, args.features, priorPolicyModel.provider, priorPolicyModel.modelId)
          .incompatible,
    );
    const steppingUp = selectedPolicyModel.tier > (priorPolicyModel?.tier ?? 0);

    if (!initialEconomics.allowed) {
      if (!steppingUp && !args.features.sensitive && !ceilingApplied.costCeilingTriggered && canStayOnPrevious) {
        finalSuggestion.provider = args.previous.provider;
        finalSuggestion.modelId = args.previous.modelId;
        finalSuggestion.thinkingLevel =
          (args.previous.thinkingLevel as ThinkingLevel) ?? finalSuggestion.thinkingLevel;
        finalSuggestion.rationale = `${finalSuggestion.rationale}; ${initialEconomics.reason}`;
        policyRuleFired = cache.warm ? "cache-aware-no-switch" : "cold-cache-stay";
        overrideReason = initialEconomics.reason;
        selectedPolicyModel = priorPolicyModel!;
        switchEstimate = stayEstimate;
        expectedSavingsUsd = 0;
        expectedSavingsRatio = 0;
      } else if (steppingUp) {
        policyRuleFired = cache.warm
          ? `${policyRuleFired}+step-up-despite-switch-cost`
          : `${policyRuleFired}+cold-cache-escalation`;
        overrideReason = overrideReason
          ? `${overrideReason}; escalation accepted (${initialEconomics.reason})`
          : `escalation accepted despite ${initialEconomics.reason}`;
      }
    } else if (!cache.warm) {
      policyRuleFired = `${policyRuleFired}+cold-cache-switch-allowed`;
    }
  }

  try {
    selectedPolicyModel = assertPolicyInvariants({
      policy: args.policy,
      selected: finalSuggestion,
      effectiveMinTier: floors.effectiveMinTier,
      level: args.level,
      features: args.features,
    });
  } catch (err) {
    if (err instanceof PolicyViolationError && !err.trace) {
      const blockedTrace = buildBlockedTrace({
        level: args.level,
        reason: args.reason,
        engine: args.engine,
        policy: args.policy,
        engineInput,
        rawSuggestion,
        candidateRef: {
          provider: finalSuggestion.provider,
          modelId: finalSuggestion.modelId,
          thinkingLevel: finalSuggestion.thinkingLevel,
        },
        mandatoryMinimumTier: floors.effectiveMinTier,
        blockedReason: err.message,
        violatedConstraints: [`mandatoryMinimumTier>=${floors.effectiveMinTier}`],
        rejectedCandidates: collectCandidateRejections({
          policy: args.policy,
          minTier: floors.effectiveMinTier,
          level: args.level,
          features: args.features,
          costCeilingTriggered: ceilingApplied.costCeilingTriggered,
          hardBaseFloor: floors.hardBaseFloor,
        }),
        subtask: args.subtask,
        prefixTokens,
        estimatedCacheLossUsd,
        stayEstimate,
        cache,
        compatibilityGuard,
        sessionId: args.sessionId,
      });
      throw new PolicyViolationError(err.message, blockedTrace);
    }
    throw err;
  }

  const finalSameModel =
    args.level === "session" &&
    Boolean(args.previous && args.previous.provider === finalSuggestion.provider && args.previous.modelId === finalSuggestion.modelId);
  const cacheStateValue: CacheStateStatus =
    args.level === "session" && args.previous && !finalSameModel && args.previous.provider !== finalSuggestion.provider
      ? "cross-provider"
      : cache.stayState;

  const decisionId = randomUUID();
  const trace: DecisionTrace = {
    schemaVersion: 1,
    decisionId,
    sessionId: args.sessionId,
    ...(process.env.HARBOR_TASK_ID || process.env.TASK_ID
      ? { taskId: process.env.HARBOR_TASK_ID ?? process.env.TASK_ID }
      : {}),
    routerVersion: ROUTER_VERSION,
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
    mandatoryMinimumTier: floors.effectiveMinTier,
    policyRuleFired,
    decisionRule: policyRuleFired,
    overrideReason,
    selected: {
      provider: finalSuggestion.provider,
      modelId: finalSuggestion.modelId,
      thinkingLevel: finalSuggestion.thinkingLevel,
    },
    previous: engineInput.previous,
    ...(args.subtask ? { subtask: args.subtask } : {}),
    prefixTokens,
    estimatedCacheLossUsd,
    expectedSavingsUsd,
    expectedSavingsRatio,
    stayEstimate,
    switchEstimate,
    cacheState: {
      ...cache,
      state: cacheStateValue,
    },
    compatibilityGuard,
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
  onBlockedDecision?: (trace: DecisionTrace) => void;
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

    let evaluated: { trace: DecisionTrace; finalSuggestion: EngineSuggestion };
    try {
      evaluated = await evaluateDecision({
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
    } catch (err) {
      if (err instanceof PolicyViolationError && err.trace) {
        if (args.onBlockedDecision) args.onBlockedDecision(err.trace);
        else if (args.onDecision) args.onDecision(err.trace);
        else appendDecisionTrace(err.trace);
      }
      throw err;
    }

    const { trace, finalSuggestion } = evaluated;
    const model = ctx.modelRegistry.find(finalSuggestion.provider, finalSuggestion.modelId);
    if (!model) {
      const unavailable = new Set<string>();
      for (const candidate of args.policy.models) {
        if (!ctx.modelRegistry.find(candidate.provider, candidate.modelId)) {
          unavailable.add(`${candidate.provider}/${candidate.modelId}`);
        }
      }
      const blockedReason = `model not in Pi catalog or credentials unavailable: ${finalSuggestion.provider}/${finalSuggestion.modelId}`;
      const blockedTrace: DecisionTrace = {
        ...trace,
        decisionId: randomUUID(),
        routerVersion: ROUTER_VERSION,
        policyRuleFired: "policy-no-eligible-model",
        decisionRule: "policy-no-eligible-model",
        overrideReason: blockedReason,
        blockedReason,
        violatedConstraints: ["provider-registry-availability"],
        rejectedCandidates: collectCandidateRejections({
          policy: args.policy,
          minTier: trace.mandatoryMinimumTier ?? args.policy.floors.defaultMinimumTier,
          level: "session",
          features,
          unavailableRegistryKeys: unavailable,
        }),
        taskOutcome: "blocked",
      };
      if (args.onBlockedDecision) args.onBlockedDecision(blockedTrace);
      else if (args.onDecision) args.onDecision(blockedTrace);
      else appendDecisionTrace(blockedTrace);
      throw new PolicyViolationError(blockedReason, blockedTrace);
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
