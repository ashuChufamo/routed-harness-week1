import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { DecisionTrace } from "./types.ts";

export function traceDir(): string {
  return resolve(process.env.ROUTED_HARNESS_TRACE_DIR ?? "/tmp/routed-harness-traces");
}

export function appendDecisionTrace(trace: DecisionTrace): string {
  const dir = traceDir();
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "decisions.jsonl");
  appendFileSync(file, `${JSON.stringify(trace)}\n`, "utf8");
  return file;
}

export function writeReceiptFile(receiptText: string): string {
  const dir = traceDir();
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "receipt.txt");
  writeFileSync(file, `${receiptText}\n`, "utf8");
  return file;
}
