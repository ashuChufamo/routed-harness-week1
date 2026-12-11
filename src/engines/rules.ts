import { cheapestModel, minimumTierModel, strongestModel } from "../policy.ts";
import type { DecisionEngine, EngineInput, EngineSuggestion } from "../types.ts";

function thinkingForTier(tier: number): "low" | "medium" | "high" {
  if (tier >= 3) return "high";
  if (tier === 2) return "medium";
  return "low";
}

export const rulesEngine: DecisionEngine = {
  name: "rules",
  version: "0.2.0",
  suggest(input: EngineInput): EngineSuggestion {
    const { features, policy } = input;
    const signals: string[] = [];
    let model;
    let rationale = "ordinary implementation work";

    if (features.sensitive) {
      model = minimumTierModel(policy, policy.floors.sensitiveMinimumTier);
      signals.push("sensitive-path");
      rationale = "sensitive payments/auth/security context requires elevated floor";
    } else if (
      features.failingTests > 0 ||
      features.failedCommands >= 2 ||
      features.repeatedEditRegions >= 2 ||
      features.turnsWithoutProgress >= 3
    ) {
      model = strongestModel(policy);
      signals.push("failure-or-repeat-loop");
      rationale = "failed tests/commands, repeated edits, or stalled turns indicate hard debugging";
    } else if (input.level === "subtask" && input.subtask?.mode === "explore") {
      model = cheapestModel(policy);
      signals.push("subtask-explore");
      rationale = "read-only exploration sub-task routed to cheapest tier";
    } else if (input.reason === "direct") {
      model = cheapestModel(policy);
      signals.push("direct-or-summary");
      rationale = "direct auxiliary request can use cheapest allowed model";
    } else if (
      (input.reason === "user" || input.reason === "subtask") &&
      features.userText.length > 6000
    ) {
      model = minimumTierModel(policy, 2);
      signals.push("large-initial-spec");
      rationale = "large initial request needs stronger initial synthesis";
    } else {
      model = cheapestModel(policy);
      signals.push("routine");
    }

    return {
      provider: model.provider,
      modelId: model.modelId,
      thinkingLevel: thinkingForTier(model.tier),
      confidence: signals.includes("failure-or-repeat-loop") || signals.includes("sensitive-path") ? 0.78 : 0.62,
      rationale,
      signals,
    };
  },
};
