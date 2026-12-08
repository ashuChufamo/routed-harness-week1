# Routed harness design — draft

## Core design

The plugin registers a Pi virtual model, `router/auto`. Pi calls its `route(request, ctx)` function before each model request. The router returns a physical model and thinking level. Pi therefore records the selected virtual model separately from the physical model that answered.

## Engines

Two engines sit behind one interface:

- `rules`: deterministic rules using session features.
- `cost-aware-rules`: deterministic but more cost-conservative rules.

A hosted decision-model engine can be added behind the same interface if credentials are available. Engines return model, thinking level, confidence, rationale, and signals. They do not enforce policy.

## Policy boundary

The policy is data, not engine code. It defines allowed models, floors, cache assumptions, cost ceiling, step-up/down rules, and no-switch rules. Policy enforcement happens after the engine answer, so injected task text cannot force sensitive work below the required floor.

## Routing levels

1. **Per request inside the Pi session.** The virtual model routes each request. Continuation and retry requests are usually sticky because switching loses cache and provider-specific reasoning state.
2. **Sub-tasks.** Planned: delegated sub-tasks run in fresh child Pi contexts with written specs. Their models are independently routed and their usage is appended back to the parent accounting.

## Switch-cost model

Before switching, the router estimates:

- stay cost using current model, current prefix estimate, cache warmth, and provider prices;
- switch cost using target model with the cache treated as cold because a new model cannot use the old model's cache.

Inputs include prefix size, time since last call, cache lifetime, compaction state, input/output/cached-read/cache-write prices, and an estimated output size. Estimates are logged before the call; provider-reported usage is later joined for evaluation.

## Context integrity

The plugin does not rewrite Pi's request prefix. It treats compaction as a cache reset. Sub-task specs are the only deliberate context assembly. The final design must document exactly what is lost at model switches: cache continuity, provider-specific reasoning blocks, and any provider-specific formatting state.

## Mid-run model-change finding

Pending. Must be tested on the pinned Pi version and recorded here with exact method and trace path before final submission.

## Current limitations

- Provider prices and cache lifetimes are provisional.
- Actual usage is not yet joined into the same JSONL decision record; final evaluation must join or complete records.
- Sub-task routing is not implemented yet.
- Harbor adapter integration is not implemented yet.
