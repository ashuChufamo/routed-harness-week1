import type { RouterPolicy, SessionFeatures } from "./types.ts";

function textOf(message: any): string {
  const content = message?.content ?? "";
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.flatMap((part: any) => (part?.type === "text" ? [part.text ?? ""] : [])).join("\n");
}

function estimateTokens(chars: number): number {
  return Math.ceil(chars / 4);
}

export function extractFeatures(messages: readonly any[], policy: RouterPolicy, compactionCount = 0): SessionFeatures {
  const userTexts = messages.filter((m) => m?.role === "user").map(textOf);
  const allText = messages.map(textOf).join("\n");
  const latestText = textOf(messages[messages.length - 1]) || userTexts.at(-1) || "";
  const toolResults = messages.filter((m) => m?.role === "toolResult");
  const failedCommands = toolResults.filter((m) => m?.isError && ["bash", "shell"].includes(m?.toolName)).length;
  const failingTests = toolResults.filter((m) => m?.isError && /test|pytest|jest|vitest|go test/i.test(textOf(m))).length;
  const editPaths = toolResults
    .filter((m) => ["edit", "write"].includes(m?.toolName) && !m?.isError)
    .map((m) => String(m?.input?.file_path ?? m?.input?.path ?? ""));
  const counts = new Map<string, number>();
  for (const p of editPaths.filter(Boolean)) counts.set(p, (counts.get(p) ?? 0) + 1);
  const repeatedEditRegions = [...counts.values()].filter((n) => n >= 2).length;
  const progressTurns = toolResults.filter((m) => !m?.isError).length;
  const sensitiveMatches = policy.sensitivePathPatterns.filter((pattern) => new RegExp(pattern, "i").test(allText));
  return {
    userText: userTexts.join("\n\n").slice(-16000),
    latestText: latestText.slice(-8000),
    turnCount: messages.filter((m) => m?.role === "assistant").length,
    failedCommands,
    failingTests,
    repeatedEditRegions,
    turnsWithoutProgress: Math.max(0, failedCommands - progressTurns),
    consecutiveProgressTurns: progressTurns,
    sensitive: sensitiveMatches.length > 0,
    sensitiveMatches,
    compactionCount,
    prefixTokensEstimate: estimateTokens(allText.length),
  };
}
