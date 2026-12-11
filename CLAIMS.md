# Claims

All claims below reflect **verified pre-held-out local checks only**. Held-out SWE-rebench accuracy, cost, and latency claims remain pending until `HELDOUT.md` runs complete.

| Claim | Confidence | Evidence type | Supporting files / lines |
|---|---|---|---|
| Policy validation enforces >=2 providers and >=3× input-price spread, and rejects single-provider or flat-priced configs. | 0.99 | Unit test | `src/policy.ts:12-23`, `tests/router.test.mjs:37-47` |
| Swapping between `rules`, `cost-aware-rules`, `hosted-classifier`, and an adversarial engine requires zero changes to `policy/router-policy.json` or policy enforcement code. | 0.99 | Unit test | `src/router.ts:242-304`, `tests/router.test.mjs:49-133` |
| Sensitive-path floors (`payments/`, `auth/`, `security/`) cannot be pushed below tier 2 by engine output across 6 injection prompts and tool-call `file_path` arguments. | 0.95 | Unit test (synthetic prompts) | `src/router.ts:64-103`, `src/features.ts:19-101`, `tests/router.test.mjs:49-103` |
| In `@earendil-works/pi-coding-agent@1.8.0`, calling `pi.setModel()` during `tool_execution_end` switches the very next LLM call in the same turn. | 0.98 | Controlled Pi `AgentSession` experiment (`fauxProvider`) | `scripts/test-midrun-model-change.mjs`, `traces/midrun-experiment.json` |
| `src/index.ts` loads in Pi `1.8.0`, routes routine tool-continuation turns with warm cache hits (`cacheRead: 1555`) and steps up on `src/payments/auth.ts` (`cacheRead: 0, cacheWrite: 1596`). | 0.95 | Controlled Pi `AgentSession` experiment (`fauxProvider`) | `traces/smoke-extension.jsonl` |
| In `@earendil-works/pi-ai@1.8.0`, direct `openai/gpt-5.6-sol` is priced at \$4.00/M input and \$20.00/M output, whereas `openrouter` lists `openai/gpt-5.6-sol` at \$5.00/M and \$30.00/M. | 0.99 | Direct catalog inspection | `node_modules/@earendil-works/pi-ai/dist/providers/data/openai.json` vs `openrouter.json`, `policy/router-policy.json` |
| Held-out SWE-rebench pass rate, savings, and latency claims for `Best` vs `A` and `B`. | Pending | Not yet run | Blocked on `HELDOUT.md`, API keys, disk/RAM (`KNOWN_GAPS.md`) |
