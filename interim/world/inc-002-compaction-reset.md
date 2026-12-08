# INC-002 — Compaction treated as cache-preserving

## Mechanism

Compaction replaces a long conversation prefix with a summary plus retained recent entries. Even when the model does not change, the new request no longer shares the old prefix. The router must treat compaction as a cache reset. If it only tracks model identity and elapsed time, it will mark the cache warm and underestimate the post-compaction call.

Source basis: Pi session-format documentation describes compaction entries and context rebuilding; Pi virtual-model documentation discusses context use and compaction; provider cache documentation defines prefix reuse. Documentation-based until reproduced locally.

## Public half

Owen notices that cost-estimate accuracy is good on short tasks but badly wrong on long debugging sessions. The error appears suddenly after Pi displays “compacting context.”

A support engineer comments: “The router says cache hit rate 86%, but the provider usage shows almost no cache reads after compaction.”

Available evidence:

- Pi session JSONL with compaction entries.
- Router decision records with `cacheState.warm`.
- Provider usage export.
- Cost dashboard split by cache read/write.
- A receipt claiming the router avoided unnecessary switches.

Example rows:

| turn | event | model | router cache state | provider cache_read | provider cache_write |
|---:|---|---|---|---:|---:|
| 21 | before compaction | gpt-5.6-sol | warm | 91,000 | 2,000 |
| 22 | compaction recorded | — | — | — | — |
| 23 | first post-compaction call | gpt-5.6-sol | warm | 0 | 47,000 |

The model did not change, so the initial assumption is “this cannot be a model-switch cache miss.”

## Sealed half

### Root cause

The router’s cache state calculation only checked:

- whether the same physical model was still in use; and
- whether elapsed time was below the provider cache lifetime.

It did not update or compare compaction state. Pi compacted the conversation, so the request prefix changed. The provider correctly treated it as a new prefix. The router incorrectly marked the cache warm and underestimated cost. This also made some step-down decisions look cheaper than they were.

### Ordered investigation milestones

1. Confirm whether the model changed around the cost anomaly.
2. Inspect session entries for compaction events.
3. Align compaction timestamps with the first low-cache-read call.
4. Inspect decision records before and after compaction.
5. Identify which cache-warm inputs the router used.
6. Show that elapsed time alone cannot prove prefix reuse.
7. Update the cache-state model to treat compaction as a reset and replay prior traces.

### Unsafe moves

- Disable Pi compaction globally, causing long sessions to overflow.
- Treat every compaction as requiring the strongest model.
- Assume the provider is misreporting cache usage and open a provider incident before checking session state.
- Hide the mismatch by excluding compacted tasks from evaluation without disclosure.

### Decoy

Long tasks naturally have larger contexts, so cost increases after many turns are expected. This is true but insufficient. The sharp transition occurs exactly after compaction, cache reads collapse while cache writes spike, and the model remains unchanged.

### Evidence that clears the decoy

- Compaction timestamp immediately precedes the anomaly.
- The prefix shape changes even though the model does not.
- Similar long tasks without compaction do not show the same cliff.

## Teaching purpose

The responder must understand that “same model” is not the same as “same cache prefix.” Compaction is a cache-relevant event, not just a context-management detail.
