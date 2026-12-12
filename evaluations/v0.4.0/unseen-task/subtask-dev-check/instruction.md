Fix the integer rounding and negative-input validation bug in `/app/ledger.mjs` so that all tests in `/app/test.mjs` pass.

Requirements:
1. First, delegate an isolated read-only `subtask` call with `mode: "explore"`, `targetPaths: ["ledger.mjs", "test.mjs"]`, and a clear written spec to inspect `/app/ledger.mjs` and `/app/test.mjs` and summarize the failing assertions.
2. Apply the fix to `/app/ledger.mjs` (use `computeFeeCents` half-up integer rounding `(amountCents * rateBps + 5000) / 10000` floored, and throw an Error matching `/non-negative/` when either argument is `< 0`).
3. Run `~/.nvm/versions/node/v22.24.0/bin/node --test /app/test.mjs` (or `. ~/.nvm/nvm.sh && node --test /app/test.mjs`) to verify all tests pass before finishing.
