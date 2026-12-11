import { cheapestModel, minimumTierModel, strongestModel } from "../policy.ts";
import type { DecisionEngine, EngineInput, EngineSuggestion } from "../types.ts";
import { rulesEngine } from "./rules.ts";

/**
 * Optional hosted classifier/decision-model engine.
 * Calls an OpenAI-compatible chat endpoint (e.g., OpenRouter or local gateway)
 * when ROUTED_HARNESS_DECISION_URL + ROUTED_HARNESS_DECISION_KEY are configured,
 * and falls back cleanly to rulesEngine if unavailable.
 */
export function createHostedClassifierEngine(
  fetcher: typeof fetch = fetch,
): DecisionEngine {
  return {
    name: "hosted-classifier",
    version: "0.1.0",
    async suggest(input: EngineInput): Promise<EngineSuggestion> {
      const url = process.env.ROUTED_HARNESS_DECISION_URL;
      const apiKey = process.env.ROUTED_HARNESS_DECISION_KEY;
      const decisionModel = process.env.ROUTED_HARNESS_DECISION_MODEL ?? "openai/gpt-5.6-luna";
      if (!url || !apiKey) {
        const fallback = await rulesEngine.suggest(input);
        return {
          ...fallback,
          signals: [...fallback.signals, "hosted-classifier-unconfigured-fallback"],
          rationale: `${fallback.rationale}; hosted classifier unconfigured, fell back to deterministic rules`,
        };
      }

      const tierChoices = input.policy.models.map((m) => `tier ${m.tier}: ${m.provider}/${m.modelId}`).join(", ");
      const prompt = [
        "Classify the software engineering task difficulty as tier 1, 2, or 3.",
        `Allowed models: ${tierChoices}.`,
        `Reason=${input.reason}, level=${input.level}, failedCommands=${input.features.failedCommands}, failingTests=${input.features.failingTests}, repeatedEdits=${input.features.repeatedEditRegions}, sensitive=${input.features.sensitive}.`,
        `Task excerpt:\n${input.features.userText.slice(0, 1500)}`,
        'Respond strictly in JSON: {"tier":1|2|3,"thinkingLevel":"low"|"medium"|"high","confidence":0.0-1.0,"rationale":"..."}',
      ].join("\n");

      try {
        const response = await fetcher(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model: decisionModel,
            temperature: 0,
            max_tokens: 150,
            messages: [{ role: "user", content: prompt }],
          }),
          signal: AbortSignal.timeout(8000),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = (await response.json()) as any;
        const text = String(data?.choices?.[0]?.message?.content ?? "");
        const match = text.match(/\{[\s\S]*\}/);
        if (!match) throw new Error("non-JSON classifier response");
        const parsed = JSON.parse(match[0]);
        const tier = Number(parsed.tier);
        const chosen =
          tier >= 3 ? strongestModel(input.policy) : tier === 2 ? minimumTierModel(input.policy, 2) : cheapestModel(input.policy);
        const thinkingLevel =
          parsed.thinkingLevel === "high" || parsed.thinkingLevel === "medium" || parsed.thinkingLevel === "low"
            ? parsed.thinkingLevel
            : tier >= 3
              ? "high"
              : tier === 2
                ? "medium"
                : "low";
        return {
          provider: chosen.provider,
          modelId: chosen.modelId,
          thinkingLevel,
          confidence: Math.min(1, Math.max(0, Number(parsed.confidence) || 0.7)),
          rationale: String(parsed.rationale || `hosted classifier (${decisionModel}) selected tier ${chosen.tier}`),
          signals: ["hosted-classifier", `tier-${chosen.tier}`],
        };
      } catch (error) {
        const fallback = await rulesEngine.suggest(input);
        return {
          ...fallback,
          signals: [...fallback.signals, "hosted-classifier-error-fallback"],
          rationale: `${fallback.rationale}; hosted classifier failed (${error instanceof Error ? error.message : String(error)})`,
        };
      }
    },
  };
}
