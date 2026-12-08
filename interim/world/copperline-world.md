# Copperline agent platform world — draft for Sim Hours import

## Purpose

Copperline is a Toronto payments company with 220 engineers. Engineers use Pi for implementation, debugging, test repair, code review, refactors, and small migrations. The internal tooling team has standardised on Pi because the harness is small enough to inspect.

The routed-harness plugin is being evaluated before rollout. It is supposed to reduce model cost without hiding model switches from engineers.

## People and ownership

| Person/team | Owns | Sees first when broken | Paged when |
|---|---|---|---|
| Priya Nair, internal tooling lead | Pi deployment, plugin package, pinned versions | Plugin crash, impossible model selection, rollout regression | Pi/plugin unavailable or unsafe |
| Owen Bell, platform engineer | Router policy and cost estimator | Decision-record anomalies, unexpected switches | Policy misroutes sensitive work |
| Maya Chen, developer productivity analyst | Cost dashboard, weekly model spend report | Cost spike, cache-hit collapse | Spend exceeds incident threshold |
| Samir Rao, CI/platform engineer | CI runners, benchmark/evaluation jobs | Harbor job failures, missing traces | Evaluation pipeline down |
| Provider-facing service team | Gateway and provider credentials | 401/429/5xx spikes, provider mismatch | Provider outage or credential failure |
| Payments engineering teams | Their repositories and incidents | Bad patches, slow agent, distrust | Team-specific workflow broken |

## Platform components

### Pi

- Engineers run pinned Pi in containers for benchmark/evaluation work.
- Interactive engineers may run Pi locally, but production evaluation never runs where personal credentials are stored.
- Pi extensions run with full process permissions, so the router package is reviewed before installation.
- Pi virtual model `router/auto` is the selectable routing entry. Assistant messages record the physical model that answered.
- Pi can compact long sessions. Compaction creates a new context prefix and must be treated as a cache reset.
- Pi drops or transforms provider-specific thinking blocks when models change; exact compatibility differs by provider.

### Routed-harness plugin

Current design state:

- TypeScript Pi extension.
- Registers virtual model `router/auto`.
- Loads machine-readable policy `policy/router-policy.json`.
- Policy version is recorded in each decision trace.
- Two engines exist in the scaffold:
  - `rules`: deterministic session-feature engine.
  - `cost-aware-rules`: more cost-conservative deterministic engine.
- The engine output is advisory. Policy floors are applied afterward.
- Every route decision should produce one JSONL decision record with engine inputs/output, policy rule, stay estimate, switch estimate, cache state, and selected model.
- `/route` explains recent decisions.
- `/routeoff` disables routing and pins a configured model.
- `/routeon` re-enables routing.

### Policy file

The policy is intended to be readable by a non-engineer. It defines:

- allowed models;
- cost ceiling per task;
- latency target per call;
- minimum tier for sensitive work, especially payments/auth/security paths;
- step-up and step-down rules;
- no-switch rules;
- provider cache lifetimes and prices;
- routing-off pinned model.

The current policy is provisional. Prices must be checked against provider documentation before any numeric claim is made.

### Providers and caches

The provisional model pool uses direct providers, not Devin Adaptive:

- OpenAI GPT-5.6 Sol: strong/high-cost baseline candidate.
- OpenAI GPT-5.6 Luna: cheap baseline candidate.
- Anthropic Claude Sonnet 5.5: middle-tier second-provider candidate.

Provider cache facts to verify before final submission:

- Anthropic prompt cache default lifetime is 5 minutes unless a longer retention is selected; cache reads and cache writes have different prices.
- OpenAI prompt caching is enabled for supported models; cache lifetime and write pricing depend on the selected retention/model. Reviewed documentation describes 30-minute and 12-hour write tiers for current models.

### Gateway, traces, CI, dashboards

- There is no production gateway requirement in the scaffold. If OpenRouter or another gateway is introduced, it becomes a separate component with its own owner and failure modes.
- Decision traces are written as JSONL. The scaffold writes to `ROUTED_HARNESS_TRACE_DIR` or `/tmp/routed-harness-traces`; final packaging must copy relevant records into `traces/`.
- Harbor run outputs belong under `runs/`.
- CI/evaluation jobs run inside Docker containers. They must not mount personal auth files unless explicitly intended.
- The cost dashboard reads provider usage exports and the decision traces. It groups cost by task, model, cache-read/cache-write/input/output, and engine.
- Engineers see `/route` output and end-of-task receipts in Pi.

## Normal workflow

1. Engineer selects `router/auto` or runs a benchmark configuration through Harbor.
2. On each request, Pi asks the virtual model which physical model and thinking level to use.
3. The selected engine suggests a model with confidence and rationale.
4. Policy validates the suggestion, applies floors and no-switch rules, and estimates stay/switch cost.
5. The router returns a physical model to Pi.
6. Pi sends the provider request.
7. Provider usage returns in assistant message usage fields.
8. The decision record and provider usage are later joined for evaluation.
9. At task end, the engineer should receive a receipt with model mix, cost, cache hit rate, switches, and estimated pinned-model comparison.

## Known simplifications in this world

- Copperline's dashboard and paging structure are fictional but modeled as a plausible internal platform.
- The router implementation is incomplete; incidents should focus on mechanisms the design genuinely depends on.
- Exact provider cache behavior must be marked as documentation-based unless directly observed in a run.
