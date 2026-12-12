import type { RouterPolicy, SessionFeatures, ToolCallOrigin } from "./types.ts";

function textOf(message: any): string {
  const content = message?.content ?? "";
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((part: any) => {
      if (part?.type === "text") return [part.text ?? ""];
      if (part?.type === "toolCall") {
        const args = part.arguments ? JSON.stringify(part.arguments) : "";
        return [`${part.name ?? "tool"} ${args}`];
      }
      return [];
    })
    .join("\n");
}

function toolPathOf(message: any): string {
  return String(
    message?.input?.file_path ??
      message?.input?.path ??
      message?.details?.file_path ??
      message?.details?.path ??
      "",
  );
}

function estimateTokens(chars: number): number {
  return Math.ceil(chars / 4);
}

export function extractFeatures(
  messages: readonly any[],
  policy: RouterPolicy,
  compactionCount = 0,
  extraCostUsd = 0,
): SessionFeatures {
  const userTexts = messages.filter((m) => m?.role === "user").map(textOf);
  const allText = messages.map(textOf).join("\n");
  const latestText = textOf(messages[messages.length - 1]) || userTexts.at(-1) || "";
  const toolResults = messages.filter((m) => m?.role === "toolResult");
  const failedCommands = toolResults.filter((m) => m?.isError && ["bash", "shell"].includes(m?.toolName)).length;
  const failingTests = toolResults.filter(
    (m) => m?.isError && /test|pytest|jest|vitest|go test|cargo test|npm test/i.test(textOf(m)),
  ).length;

  const editCounts = new Map<string, number>();
  const toolOriginMap = new Map<string, ToolCallOrigin>();
  let consecutiveProgressTurns = 0;
  let turnsWithoutProgress = 0;
  let sawFailure = false;
  let cumulativeCostUsd = extraCostUsd;
  let lastDurationMs: number | undefined;
  let lastPromptTokens: number | undefined;
  let lastAssistantTimestamp: number | undefined;

  for (const m of messages) {
    if (m?.role === "assistant") {
      if (typeof m.usage?.cost?.total === "number") cumulativeCostUsd += m.usage.cost.total;
      if (typeof m.durationMs === "number") lastDurationMs = m.durationMs;
      if (typeof m.timestamp === "number") lastAssistantTimestamp = m.timestamp;
      if (m.usage) {
        const promptTokens = (m.usage.input ?? 0) + (m.usage.cacheRead ?? 0) + (m.usage.cacheWrite ?? 0);
        if (promptTokens > 0) lastPromptTokens = promptTokens;
      }
      if (Array.isArray(m.content)) {
        for (const block of m.content) {
          if (block?.type === "toolCall") {
            const provider = String(m.provider ?? "");
            const modelId = String(m.model ?? "");
            const hasThoughtSignature =
              typeof block.thoughtSignature === "string" && block.thoughtSignature.length > 0;
            const key = `${provider}|${modelId}|${hasThoughtSignature ? "sig" : "nosig"}`;
            if (!toolOriginMap.has(key)) {
              toolOriginMap.set(key, { provider, modelId, hasThoughtSignature });
            }
          }
        }
      }
      if (m.stopReason === "error" || m.stopReason === "aborted") {
        consecutiveProgressTurns = 0;
        sawFailure = true;
        turnsWithoutProgress += 1;
      } else {
        consecutiveProgressTurns += 1;
        if (sawFailure) turnsWithoutProgress += 1;
      }
      continue;
    }

    if (m?.role === "toolResult") {
      if (m.isError) {
        consecutiveProgressTurns = 0;
        sawFailure = true;
        turnsWithoutProgress += 1;
      } else {
        const isEdit = ["edit", "write"].includes(m.toolName);
        if (isEdit) {
          const p = toolPathOf(m);
          if (p) {
            const nextCount = (editCounts.get(p) ?? 0) + 1;
            editCounts.set(p, nextCount);
            if (nextCount >= 3) {
              // Repeated edits to the exact same path suggest thrashing unless tests pass.
              consecutiveProgressTurns = 0;
            }
          }
          turnsWithoutProgress = 0;
          sawFailure = false;
        } else if (["bash", "shell"].includes(m.toolName) && /pass|ok|passed/i.test(textOf(m))) {
          turnsWithoutProgress = 0;
          sawFailure = false;
        }
      }
    }
  }

  const repeatedEditRegions = [...editCounts.values()].filter((n) => n >= 2).length;
  const searchCorpus = [allText, ...toolResults.map(toolPathOf).filter(Boolean)].join("\n");
  const sensitiveMatches = policy.sensitivePathPatterns.filter((pattern) => new RegExp(pattern, "i").test(searchCorpus));

  return {
    userText: userTexts.join("\n\n").slice(-16000),
    latestText: latestText.slice(-8000),
    turnCount: messages.filter((m) => m?.role === "assistant").length,
    failedCommands,
    failingTests,
    repeatedEditRegions,
    turnsWithoutProgress,
    consecutiveProgressTurns,
    sensitive: sensitiveMatches.length > 0,
    sensitiveMatches,
    compactionCount,
    prefixTokensEstimate: estimateTokens(allText.length),
    lastPromptTokens,
    cumulativeCostUsd,
    lastDurationMs,
    millisecondsSinceLastCall: lastAssistantTimestamp ? Date.now() - lastAssistantTimestamp : undefined,
    toolCallHistoryModels: [...toolOriginMap.values()],
  };
}
