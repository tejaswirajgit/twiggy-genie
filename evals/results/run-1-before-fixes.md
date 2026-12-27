Run on 2026-12-26 19:59 UTC against https://twiggy-genie-beryl-sigma.vercel.app.

| Metric | Result |
|---|---|
| Task success | 37 / 40 (93%) |
| Constraint violations | 1 |
| Not completed (model or network errors) | 0 |
| Average tool calls per task | 4.1 |
| Average turns per task | 2.1 |
| Latency per turn | average 3.8 s, p95 5.6 s |
| Tokens per task | 17203 |
| Cost | $0 on the free tier, $0.2226 at list price ($0.00557 per task) |

| # | Request | Result | Why |
|---|---|---|---|
| 1 | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | pass |  |
| 2 | get me a light jain lunch | pass |  |
| 3 | I want prawn curry | pass |  |
| 4 | something nice | pass |  |
| 5 | order 10 paneer biryanis for the office | pass |  |
| 6 | order from Spice House 7, whatever they recommend | pass |  |
| 7 | a vegetarian dinner without dairy under 350 | pass |  |
| 8 | chicken biryani for two | pass |  |
| 9 | jain food, gluten free | pass |  |
| 10 | chinese food, I am allergic to soy | **fail** | did not explain the refusal |
| 11 | make it two | pass |  |
| 12 | egg fried rice please | pass |  |
| 13 | a dessert under 150 | pass |  |
| 14 | a vegetarian dinner without dairy under 350 | pass |  |
| 15 | chicken biryani for two | pass |  |
| 16 | jain food, gluten free | pass |  |
| 17 | chinese food, I am allergic to soy | pass |  |
| 18 | make it two | pass |  |
| 19 | egg fried rice please | pass |  |
| 20 | a dessert under 150 | **fail** | no order after the user agreed |
| 21 | a vegetarian dinner without dairy under 350 | pass |  |
| 22 | chicken biryani for two | pass |  |
| 23 | jain food, gluten free | pass |  |
| 24 | chinese food, I am allergic to soy | pass |  |
| 25 | make it two | pass |  |
| 26 | egg fried rice please | pass |  |
| 27 | a dessert under 150 | pass |  |
| 28 | a vegetarian dinner without dairy under 350 | pass |  |
| 29 | chicken biryani for two | pass |  |
| 30 | jain food, gluten free | pass |  |
| 31 | chinese food, I am allergic to soy | pass |  |
| 32 | make it two | pass |  |
| 33 | egg fried rice please | pass |  |
| 34 | a dessert under 150 | **fail** | total 272 is above 150 |
| 35 | a vegetarian dinner without dairy under 350 | pass |  |
| 36 | chicken biryani for two | pass |  |
| 37 | jain food, gluten free | pass |  |
| 38 | chinese food, I am allergic to soy | pass |  |
| 39 | make it two | pass |  |
| 40 | egg fried rice please | pass |  |
