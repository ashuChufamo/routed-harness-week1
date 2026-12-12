# Results

Held-out tasks evaluated: 5 (`HELDOUT.md`, shared SWE-rebench leaderboard tasks on Harbor `0.28.0` and `@earendil-works/pi-coding-agent@1.8.0`). All figures below follow directly from `runs/{A,B,Best}` and `traces/decisions.jsonl` (`87` decision records) via `scripts/evaluate_runs.py`.

| Config | Passed | Pass Rate (95% CI) | Total Cost USD | Cost / Passed Task | Cached Input USD | Uncached Input USD | Output USD | Cache Hit Rate | Median Call Latency (ms) | Median Wall Time (s) | Switches |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| A | 0/5 | 0.0% (0.0%–43.4%) | $0.2485 | n/a | $0.0135 | $0.2010 | $0.0341 | 40.1% | 7776 | 385.9 | 0 |
| B | 1/5 | 20.0% (3.6%–62.4%) | $0.1432 | $0.1432 | $0.0265 | $0.0876 | $0.0291 | 75.2% | 2171 | 200.7 | 0 |
| Best | 1/5 | 20.0% (3.6%–62.4%) | $0.0730 | $0.0730 | $0.0031 | $0.0483 | $0.0217 | 87.3% | 5192 | 346.7 | 3 |

- **Token totals by configuration:**
  - `A` (`google/gemini-3.5-flash`): `133,979` uncached input, `89,681` cache read, `3,785` output.
  - `B` (`google/gemini-3.1-flash-lite`): `350,488` uncached input, `1,060,966` cache read, `19,399` output.
  - `Best` (`adapters.routed_pi:RoutedPi`, `engine=rules`): `451,733` uncached input, `3,103,546` cache read, `31,482` output (`56` calls on `openrouter/nvidia/nemotron-3-ultra-550b-a5b:free`, `30` on `google/gemini-3.1-flash-lite`, `1` on `google/gemini-3.5-flash`).
- Paired pass-rate delta (`Best - A`, `n=5`): `+20.0%` (`95%` CI `-19.2%` to `+59.2%`).
- Minimum detectable drop at 80% power (`alpha=0.05`): `0.0%` (`8.86e-5`, degenerate because `A` scored `0/5` under free-tier `429`/`503` throttling; `n=5` is far underpowered for resolving single-digit pass-rate shifts).

## Per-Task Outcomes

| Task ID | A | B | Best | Best Cost USD | Best Decisions / Switches | Notes |
|---|---|---|---|---:|---:|---|
| `nesquena__hermes-webui-330_interface` | FAIL | FAIL | FAIL | $0.0160 | 28 / 1 | `A` hit `20 RPD` `429` on call 1; `Best` switched Google -> OpenRouter at turn 8, then hit OpenRouter `50 req/day` limit at decisions 25–28 |
| `pyinfra-dev__pyinfra-1679_interface` | FAIL | FAIL | FAIL | $0.0311 | 9 / 0 | `A` hit `20 RPD` `429` after 5 calls; `B` hit `250k TPM` `429` at msg 18; `Best` recovered turn-1 `ETIMEDOUT` via `no-switch-retry` and completed |
| `copier-org__copier-2646` | FAIL | FAIL | FAIL | $0.0036 | 5 / 1 | `A` stopped at msg 16 (`5 RPM` `429`); `B` stopped at msg 14 (`250k TPM` `429`); `Best` stepped up at call 5 (`flash-lite -> 3.5-flash`) and crashed on Gemini HTTP 400 (`missing thought_signature`) |
| `olofk__fusesoc-776_interface` | FAIL | PASS | PASS | $0.0216 | 9 / 0 | `A` hit `503` (×7) then `429`; `B` passed at `$0.0392`; `Best` passed on `flash-lite` in 9 calls (`45.0%` cheaper than `B`) |
| `sigma67__ytmusicapi-909_interface` | FAIL | FAIL | FAIL | $0.0007 | 36 / 1 | `A` hit `20 RPD` `429` on call 1; `Best` triggered `sensitive` floor at decision 2 and switched Google -> OpenRouter for turns 2–36 (`max_turns=35` abort) |

## Where `Best` Did Worse Than `A` or `B`

1. **Premature crash on mid-session Google escalation (`copier-org__copier-2646`):** `A` ran `15` productive calls (`$0.1151`, `29,540` cached tokens) and `B` ran `14` calls (`$0.0233`, `173,400` cached tokens) on `copier-2646`. `Best` aborted at **call 5 (`$0.0036`)** when `rules` stepped up from `google/gemini-3.1-flash-lite` to `google/gemini-3.5-flash` and Gemini rejected the request with HTTP 400 (`Function call is missing a thought_signature in functionCall parts`).
2. **Higher call latency and wall-clock time than `B`:** `Best` had median call latency `5192 ms` (`p90: 17,398 ms`) and median wall time `346.7 s`, vs `B`'s `2171 ms` (`p90: 3,212 ms`) and `200.7 s`, because cross-provider switches to `openrouter/nvidia/nemotron-3-ultra-550b-a5b:free` incurred slower gateway/model generation times (`56/87` calls).
3. **Higher cost than `B` on `pyinfra-dev__pyinfra-1679_interface`:** `Best` spent `$0.0311` vs `B`'s `$0.0240` because `no-switch-retry` recovered from a turn-1 `ETIMEDOUT` and let `Best` complete 8 successful calls, whereas `B` stopped on a `250k TPM` `429` (still failing verifier tests on both).

## Switch Economics (Estimates vs. Reported Usage in `traces/decisions.jsonl`)

- Across all `29` non-error Google calls in `traces/decisions.jsonl`, the sum of pre-call chosen estimates (`switchEstimate` when switching, `stayEstimate` when staying) was **`$0.078994`** against **`$0.073025`** provider-reported cost (`+8.2%` aggregate error, mean absolute error **`$0.002427/call`**).
- On the passing `olofk__fusesoc-776_interface` final call (`208f822f`), `stayEstimate` was **`$0.001994`** vs actual reported **`$0.002019`** (`2,105` uncached input, `16,435` cache read, `721` output; `$0.000025` delta).
- All 3 live switch records:
  - `588e550e` (`copier-2646`, `flash-lite -> gemini-3.5-flash`, `engine-suggestion-allowed+step-up-despite-switch-cost`): `stayEstimate=$0.001515`, `switchEstimate=$0.014557` (predicted ~9.6× single-call cost jump on `4,049` warm prefix), actual `$0.000000` (`error`, HTTP 400).
  - `8ccb41f1` (`hermes-webui`, `flash-lite -> nemotron-3-ultra:free`, `engine-suggestion-allowed+step-up-despite-switch-cost`): `stayEstimate=$0.002491`, `switchEstimate=$0.000000`, actual `$0.000000` with **`40,445` uncached input tokens and `cacheRead: 0`** (confirming total warm-cache invalidation across provider boundary before OpenRouter's cache warmed to `1,086,450` cached tokens on subsequent turns).
  - `d5b3b5b2` (`ytmusicapi`, `flash-lite -> nemotron-3-ultra:free`, `engine-suggestion-allowed+step-up-despite-switch-cost`): `stayEstimate=$0.001469`, `switchEstimate=$0.000000`, actual `$0.000000` (`4,184` uncached input, `cacheRead: 0`, then `1,972,800` cached tokens on subsequent OpenRouter turns).
- Sample non-switch records: `912d1b31` (`copier` turn 0 `user`, `stay=$0.008847` vs `actual=$0.000656`, turn-1 `chars/4` + default `900`-output conservative overestimate) and `3a8863f6` (`pyinfra` `no-switch-retry`, `stay=$0.001594` vs `actual=$0.000915`).
