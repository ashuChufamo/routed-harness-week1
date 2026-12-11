# Predictions

Predictions for the **3 admitted Sim Hours scenarios** from the Week 1 Interim submission (`copperline-429-storm`, `copperline-router-release`, `copperline-stale-key`), committed before any held-out SWE-rebench run.

| Scenario ID | Scenario Title | Probability | Reason |
|---|---|---:|---|
| `copperline-429-storm` | Agents stuck on rate limits after scaling | 0.70 | Both configured providers use free/low-quota tiers (`openrouter` `:free` is capped at 50 requests/day and `google` free tier has strict RPM/RPD limits; a live `503` spike already occurred during `runs/smoke`). Running multi-turn Harbor trials without cross-process rate limiting makes 429/503 throttling highly probable. |
| `copperline-router-release` | Agent tasks vanishing after the router release | 0.15 | `enforceFloors` (`src/router.ts`) always supplies `allowed-model-fallback` for unknown models and `defaultMinimumTier` is mandatory in `validatePolicy`, preventing missing-floor crashes. Residual risk remains if a route selects an unauthenticated catalog entry or hits an unexpected Pi message shape in a container. |
| `copperline-stale-key` | Agents failing after the key rotation | 0.10 | Each Harbor trial in `adapters/routed_pi.py` launches an isolated short-lived Docker container populated from host `os.environ` at trial start, rather than caching keys in a long-running daemon. Residual risk is limited to rotating keys mid-batch while containers are running. |
