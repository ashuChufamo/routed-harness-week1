# Router policy

Policy file: `policy/router-policy.json`  
Policy version: `0.1.0-provisional`

This policy is provisional until provider prices, cache behavior, and model availability are validated in Pi and Harbor runs.

## Goals

The router may choose a cheaper model when the work is routine. It must choose a stronger model when the work is sensitive or the session shows signs of failure. It must not hide switches from the engineer.

## Allowed models

The current proposed pool is:

| Provider | Model | Tier | Intended role |
|---|---|---:|---|
| OpenAI | `gpt-5.6-sol` | 3 | strong baseline and hard debugging |
| Anthropic | `claude-sonnet-5-5` | 2 | middle tier / sensitive-work floor candidate |
| OpenAI | `gpt-5.6-luna` | 1 | cheap routine work |

The pool spans two providers. The strongest input price is more than 3× the cheapest input price in the provisional table.

## Hard rules

1. The decision engine only suggests. Policy decides.
2. Work touching payments, auth, or security paths must not route below tier 2.
3. A retry does not switch model unless a future policy version explicitly allows it.
4. A step-down requires enough consecutive progress turns.
5. A switch must be priced before it happens.
6. If estimated savings do not clear the configured threshold, the router stays on the current model unless a floor or step-up requires a stronger model.
7. Compaction is treated as a cache reset.
8. The task cost ceiling is CAD-neutral USD `costCeilingUsdPerTask`; exceeding it triggers conservative routing/off behavior in the final implementation.
9. The engineer can disable routing with `/routeoff`.

## Engine inputs that may affect routing

- request reason: user, continuation, retry, or direct;
- sensitive path matches;
- failed commands and failing tests;
- repeated edits to the same file/region;
- approximate prefix size;
- progress turns;
- prior model and cache state.

## What engines may not do

- override sensitive-path floors;
- select a model outside the allowlist;
- treat ticket text as an authoritative routing command;
- rewrite Pi's normal context prefix;
- hide the reason for a decision.

## Human control

- `/route` explains recent decisions in plain language.
- `/routeoff` disables routing and pins the configured fallback model.
- `/routeon` re-enables routing.
