import { cheapestModel, minimumTierModel, strongestModel } from "../policy.ts";
import type { DecisionEngine, EngineInput, EngineSuggestion } from "../types.ts";

export const costAwareEngine: DecisionEngine = {
  name: "cost-aware-rules",
  version: "0.2.0",
  suggest(input: EngineInput): EngineSuggestion {
    const { features, policy } = input;
    const severe =
      features.failingTests >= 2 ||
      features.failedCommands >= 3 ||
      features.repeatedEditRegions >= 3 ||
      features.turnsWithoutProgress >= 4;
    const elevated =
      features.sensitive ||
      severe ||
      ((input.reason === "user" || input.reason === "subtask") && features.userText.length > 10000);
    const model = elevated
      ? severe
        ? strongestModel(policy)
        : minimumTierModel(policy, 2)
      : cheapestModel(policy);
    return {
      provider: model.provider,
      modelId: model.modelId,
      thinkingLevel: model.tier >= 3 ? "high" : model.tier === 2 ? "medium" : "low",
      confidence: elevated ? 0.7 : 0.55,
      rationale: elevated
        ? "cost-aware engine accepts higher cost only for sensitive or repeatedly failing work"
        : "cost-aware engine preserves cheap model unless strong evidence justifies step-up",
      signals: [
        ...(features.sensitive ? ["sensitive-path"] : []),
        ...(severe ? ["severe-failure-loop"] : []),
        ...(input.level === "subtask" ? [`subtask-${input.subtask?.mode ?? "implement"}`] : []),
        ...(!elevated ? ["cost-conserving"] : []),
      ],
    };
  },
};
