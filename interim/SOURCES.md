# Interim sources — draft

## Documentation sources

- Pi virtual models documentation: virtual model routing occurs before each request; physical model is recorded on assistant messages; switching between turns loses prompt-cache continuity; router state survives compaction; continuation/retry stickiness affects cache and thinking validity.
- Pi session format documentation: session entries, compaction entries, usage entries, assistant-message usage fields.
- Pi extensions documentation: extension hooks, commands, virtual-model registration, model selection, compaction events.
- Anthropic prompt-caching documentation: default cache lifetime, cache read/write pricing structure, cache refresh behavior.
- OpenAI prompt-caching documentation: cached-input discounts, cache-write pricing and cache retention tiers for supported models.
- Week 1 brief: warns that task text can influence routers, switch cost must include cache state, compaction must be treated as cache reset, and routing claims need held-out evaluation.

## Observation sources

- Pending. No local Pi/Harbor observation has been completed yet in this repository.
- Before final interim submission, run at least one controlled Pi experiment and replace this note with exact trace paths and findings.
