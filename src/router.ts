import { createHash, randomUUID } from "node:crypto";
import { estimateCallCost, switchIsWorthIt } from "./cost.ts";
import { extractFeatures } from "./features.ts";
import { findPolicyModel, minimumTierModel } from "./policy.ts";
import { appendDecisionTrace } from "./trace.ts";
import type {
  DecisionEngine,
  DecisionTrace,
  EngineInput,
  EngineSuggestion,
  PolicyModel,
  RouterPolicy,
  ThinkingLevel,
} from "./types.ts";

export interface RouterState {
  compactionCount: number;
  lastProvider?: string;
  lastModelId?: string;
  disabled?: boolean;
}

interface PhysicalRef {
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

function enforceFloors(suggestion: EngineSuggestion, input: EngineInput): { suggestion: EngineSuggestion; rule: string } {
  const { policy, features } = input;
  const suggested = findPolicyModel(policy, suggestion.provider, suggestion.modelId);
  if (!suggested) {
    const fallback = minimumTierModel(policy, policy.floors.defaultMinimumTier);
    return {
      suggestion: { ...suggestion, provider: fallback.provider, modelId: fallback.modelId, rationale: `${suggestion.rationale}; replaced non-allowlisted model` },
      rule: "allowed-model-fallback",
    };
  }

  const minimumTier = features.sensitive ? policy.floors.sensitiveMinimumTier : policy.floors.defaultMinimumTier;
  if (suggested.tier < minimumTier) {
    const replacement = minimumTierModel(policy, minimumTier, suggested.provider);
    return {
      suggestion: {
        ...suggestion,
        provider: replacement.provider,
        modelId: replacement.modelId,
        rationale: `${suggestion.rationale}; policy floor raised tier ${suggested.tier} to ${replacement.tier}`,
      },
      rule: features.sensitive ? "sensitive-path-floor" : "default-floor",
    };
  }
  return { suggestion, rule: "engine-suggestion-allowed" };
}

function applyNoSwitchRules(
  suggestion: EngineSuggestion,
  input: EngineInput,
): { suggestion: EngineSuggestion; rule?: string } {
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
    suggestedTier < previousTier &&
    input.features.consecutiveProgressTurns < input.policy.stepDown.requireConsecutiveProgressTurns
  ) {
    return {
      suggestion: {
        ...suggestion,
        provider: previous.provider,
        modelId: previous.modelId,
        thinkingLevel: (previous.thinkingLevel as ThinkingLevel) ?? suggestion.thinkingLevel,
        rationale: "step-down blocked until enough consecutive progress turns are observed",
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
}): { warm: boolean; millisecondsSinceLastCall?: number; cacheLifetimeSeconds?: number; compactionSinceLastCall: boolean } {
  const now = Date.now();
  const elapsed = args.latestAssistantTimestamp ? now - args.latestAssistantTimestamp : undefined;
  const lifetime = args.policyModel?.cacheLifetimeSeconds;
  const compactionSinceLastCall = (args.previousCompactionCount ?? 0) < args.compactionCount;
  return {
    warm: Boolean(args.previous && elapsed !== undefined && lifetime !== undefined && elapsed < lifetime * 1000 && !compactionSinceLastCall),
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

export function makeRoute(args: {
  policy: RouterPolicy;
  engines: Record<string, DecisionEngine>;
  engineName: string;
  isDisabled: () => boolean;
  onDecision?: (trace: DecisionTrace) => void;
}) {
  return async function route(request: any, ctx: any) {
    const engine = args.engines[args.engineName] ?? args.engines.rules;
    const compactions = compactionCount(ctx);
    const features = extractFeatures(request.messages, args.policy, compactions);
    const previous = previousRef(request.previous) ?? failedRef(request.failed);
    const priorPolicyModel = previous ? findPolicyModel(args.policy, previous.provider, previous.modelId) : undefined;

    if (args.isDisabled()) {
      const pinned = args.policy.routingOffPinnedModel;
      const model = ctx.modelRegistry.find(pinned.provider, pinned.modelId);
      if (!model) throw new Error(`routing-off pinned model not found: ${pinned.provider}/${pinned.modelId}`);
      return { model, thinkingLevel: pinned.thinkingLevel, state: request.state };
    }

    const engineInput: EngineInput = {
      reason: request.reason,
      features,
      previous: previous
        ? { ...previous, tier: modelTier(args.policy, previous) }
        : undefined,
      failed: request.failed
        ? {
            provider: request.failed.model.provider,
            modelId: request.failed.model.id,
            errorMessage: request.failed.message?.errorMessage,
          }
        : undefined,
      policy: args.policy,
    };

    const rawSuggestion = await engine.suggest(engineInput);
    const floored = enforceFloors(rawSuggestion, engineInput);
    const noSwitch = applyNoSwitchRules(floored.suggestion, engineInput);
    const finalSuggestion = noSwitch.suggestion;
    const selectedPolicyModel = findPolicyModel(args.policy, finalSuggestion.provider, finalSuggestion.modelId);
    if (!selectedPolicyModel) throw new Error(`selected model is not in policy: ${finalSuggestion.provider}/${finalSuggestion.modelId}`);

    const cache = cacheStateFor({
      policyModel: priorPolicyModel,
      previous,
      latestAssistantTimestamp: latestAssistantTimestamp(request.messages),
      compactionCount: compactions,
      previousCompactionCount: request.state?.compactionCount,
    });

    const prefixTokens = features.prefixTokensEstimate;
    const stayEstimate = estimateCallCost({
      model: priorPolicyModel ?? selectedPolicyModel,
      prefixTokens,
      cacheWarm: cache.warm,
    });
    const sameModel = previous && previous.provider === finalSuggestion.provider && previous.modelId === finalSuggestion.modelId;
    const switchEstimate = sameModel
      ? stayEstimate
      : estimateCallCost({
          model: selectedPolicyModel,
          prefixTokens,
          cacheWarm: false,
        });

    let policyRuleFired = noSwitch.rule ?? floored.rule;
    if (previous && !sameModel) {
      const economics = switchIsWorthIt({
        stay: stayEstimate,
        switchCost: switchEstimate,
        minimumSavingsUsd: args.policy.minimumSavingsUsdToSwitch,
        minimumSavingsRatio: args.policy.minimumSavingsRatioToSwitch,
      });
      const steppingUp = (selectedPolicyModel?.tier ?? 0) > (priorPolicyModel?.tier ?? 0);
      if (!economics.allowed && !steppingUp && !features.sensitive) {
        finalSuggestion.provider = previous.provider;
        finalSuggestion.modelId = previous.modelId;
        finalSuggestion.thinkingLevel = (previous.thinkingLevel as ThinkingLevel) ?? finalSuggestion.thinkingLevel;
        finalSuggestion.rationale = `${finalSuggestion.rationale}; ${economics.reason}`;
        policyRuleFired = "cache-aware-no-switch";
      } else if (!economics.allowed && steppingUp) {
        policyRuleFired = `${policyRuleFired}+step-up-despite-switch-cost`;
      }
    }

    const model = ctx.modelRegistry.find(finalSuggestion.provider, finalSuggestion.modelId);
    if (!model) throw new Error(`model not in Pi catalog or credentials unavailable: ${finalSuggestion.provider}/${finalSuggestion.modelId}`);

    const decisionId = randomUUID();
    const trace: DecisionTrace = {
      schemaVersion: 1,
      decisionId,
      timestamp: new Date().toISOString(),
      engineName: engine.name,
      engineVersion: engine.version,
      policyVersion: args.policy.version,
      requestReason: request.reason,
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
      stayEstimate,
      switchEstimate,
      cacheState: cache,
      taskOutcome: null,
    };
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
        decisionId,
      },
    };
  };
}
