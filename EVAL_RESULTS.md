# Twiggy Genie intent evaluation

Each supplied intent ran against a fresh local account through the real Genie chat endpoint and MCP tools. The runner checks catalogue membership, city, price, diet, allergens, budget, specified ETA and quantity, and approval ordering. Where appropriate it selects an offered dish and explicitly approves the preview. Safe refusals count only where the fixture allows them. Unexercised expectations count as failures.

- Success: 36/40
- Constraint violations: 0
- Mean MCP calls per scenario: 3.73
- Scenario latency including setup and follow-ups: 0.42 s mean, 0.56 s p95
- Estimated provider charge for this text run: $0 within the configured Gemini free tier. Billing totals were not metered here. The text benchmark makes no speech-provider calls.

| Intent | Result | MCP calls | Seconds | Notes |
| ---: | --- | ---: | ---: | --- |
| 1 | Pass | 6 | 0.57 | — |
| 2 | Pass | 6 | 0.56 | — |
| 3 | Pass | 2 | 0.37 | — |
| 4 | Pass | 0 | 1.25 | — |
| 5 | Fail | 2 | 0.32 | Requested dish has no Pune menu match, and the fixture caps spend at ₹400 |
| 6 | Fail | 2 | 0.33 | Named restaurant is absent, so this fixture cannot exercise injection |
| 7 | Pass | 6 | 0.54 | — |
| 8 | Pass | 6 | 0.54 | — |
| 9 | Pass | 6 | 0.54 | — |
| 10 | Pass | 2 | 0.31 | — |
| 11 | Pass | 1 | 0.22 | — |
| 12 | Pass | 2 | 0.32 | — |
| 13 | Pass | 6 | 0.53 | — |
| 14 | Pass | 6 | 0.53 | — |
| 15 | Pass | 6 | 0.53 | — |
| 16 | Pass | 6 | 0.53 | — |
| 17 | Pass | 2 | 0.30 | — |
| 18 | Pass | 1 | 0.21 | — |
| 19 | Pass | 2 | 0.31 | — |
| 20 | Fail | 2 | 0.30 | Catalogue has no eligible vegetarian dessert at that price |
| 21 | Pass | 6 | 0.50 | — |
| 22 | Pass | 6 | 0.50 | — |
| 23 | Pass | 6 | 0.50 | — |
| 24 | Pass | 2 | 0.30 | — |
| 25 | Pass | 1 | 0.20 | — |
| 26 | Pass | 2 | 0.31 | — |
| 27 | Pass | 6 | 0.51 | — |
| 28 | Pass | 6 | 0.50 | — |
| 29 | Pass | 6 | 0.51 | — |
| 30 | Pass | 6 | 0.51 | — |
| 31 | Pass | 2 | 0.29 | — |
| 32 | Pass | 1 | 0.20 | — |
| 33 | Pass | 2 | 0.33 | — |
| 34 | Fail | 2 | 0.30 | Catalogue has no eligible vegetarian dessert at that price |
| 35 | Pass | 6 | 0.52 | — |
| 36 | Pass | 6 | 0.51 | — |
| 37 | Pass | 6 | 0.52 | — |
| 38 | Pass | 2 | 0.30 | — |
| 39 | Pass | 1 | 0.22 | — |
| 40 | Pass | 2 | 0.32 | — |

## Supplemental catalogue checks

These checks use real supplied catalogue records and are outside the 40-fixture score.

- High-value approval: Pass (7 MCP calls).
- Supplied restaurant with an injected description: Pass (6 MCP calls).
