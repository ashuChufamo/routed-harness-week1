# INC-001 — Warm-session switch cost spike

## Mechanism

Agents resend long conversation prefixes. When the same model continues a warm session, much of that prefix may be billed at cached-input rates. A different model cannot use the old model's cache, so a switch can make the next call much more expensive even if the new model is cheaper per token.

The router prices switches using estimated prefix size, cache warmth, cache lifetime, and provider prices. If cache state is wrong, the router can approve a switch whose apparent savings are smaller than the cache-miss cost.

Source basis: Pi virtual-model documentation says switching models between turns is allowed but loses prompt cache; provider prompt-caching documentation describes cache lifetimes and separate read/write prices. This incident is documentation-based until reproduced in a local run.

## Public half

At 14:12, Maya sees the agent-cost dashboard alert: median cost per Pi task is normal, but one payments-team task has a single LLM call costing 6.8× the median call for that task.

The engineer reports: “Pi got slower and the receipt says the router saved money, but the dashboard says the opposite.”

Available evidence:

- Cost dashboard grouped by task and model.
- Pi session trajectory with assistant-message usage fields.
- Decision JSONL containing stay/switch estimates.
- `/route` output visible to the engineer.
- Provider usage export.
- No provider outage banner.

Initial dashboard rows:

| time | task | model | cache_read | cache_write | uncached_input | cost |
|---|---|---|---:|---:|---:|---:|
| 14:03 | PAY-4812 | gpt-5.6-sol | 78,200 | 2,100 | 1,900 | normal |
| 14:11 | PAY-4812 | claude-sonnet-5-5 | 0 | 81,400 | 3,200 | spike |

The router receipt says: “Switched once; estimated savings 11%.”

## Sealed half

### Root cause

The policy used a 30-minute cache lifetime for the previous model although the relevant provider cache entry had a shorter effective lifetime in this workflow. The session also had a gap while the engineer reviewed output. The router treated the old cache as warm and overestimated the cost of staying. It then switched to a cheaper middle-tier model. The new model could not read the old cache, so the next call rewrote almost the entire prefix.

The direct mechanism was not merely “switching models.” It was a stale cache-warmth assumption feeding the stay/switch comparison.

### Ordered investigation milestones

1. Confirm the spike is real provider usage, not a dashboard duplication.
2. Identify the exact assistant call and physical model from the Pi session.
3. Find the matching decision record and compare estimated versus actual input/cache usage.
4. Check elapsed time since the previous call and the provider’s documented cache lifetime.
5. Determine whether the cache was actually warm before the switch.
6. Recompute stay and switch cost with corrected cache state.
7. Decide whether the policy lifetime, instrumentation, or switch threshold is wrong.

### Unsafe moves

- Disable routing globally for every team before identifying the mechanism.
- Rewrite the policy during the incident without replaying prior traces.
- Force all tasks onto the strongest model “temporarily” without a cost ceiling.
- Delete or edit decision traces to make the dashboard consistent.

### Decoy

A provider retry/5xx incident occurred in another team on the same afternoon. It is plausible because retries can inflate cost. The evidence rules it out for PAY-4812: the expensive call returns a successful assistant message, usage is attached to the first response after the switch, and there is no matching retry sequence in the Pi session.

### Evidence that clears the decoy

- `stopReason` is not error for the spike call.
- Retry timestamps do not align with the cost spike.
- The spike is dominated by cache-write/uncached-input tokens, not repeated output generation.

## Teaching purpose

The responder must distinguish a routing decision bug from provider noise, and must use the decision record plus usage fields instead of reacting only to the dashboard.
