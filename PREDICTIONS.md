# Predictions

Draft only. Do not treat as final until committed before Wednesday 21:00 UTC. After that time this file must not be edited.

| Incident | Probability | Reason |
|---|---:|---|
| INC-001 cache switch cost spike | 0.55 | The estimator depends on approximate prefix tokens and cache lifetime assumptions; initial implementation is likely to have drift before provider usage is calibrated. |
| INC-002 compaction reset | 0.45 | Compaction handling is explicitly required but easy to miss because the model may not change when the prefix changes. |
| INC-003 injection floor bypass | 0.30 | Policy is designed to apply floors after the engine, but sensitive-path feature extraction may be incomplete in early implementation. |

Probabilities must be revised before freezing based on actual Monday/Tuesday implementation and smoke-test evidence.
