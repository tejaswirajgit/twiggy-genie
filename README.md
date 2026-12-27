# Twiggy Genie

Order food from any AI assistant over MCP, or by chatting with Genie on the web. Diet, allergy, budget and confirmation rules are enforced in server code, not only in a prompt.

- **Live app:** https://twiggy-genie-beryl-sigma.vercel.app
- **MCP endpoint:** `https://twiggy-genie-beryl-sigma.vercel.app/mcp`
- **Design and trade-offs:** [ARCHITECTURE.md](ARCHITECTURE.md)

## Test logins

| Email | Password | Profile |
|---|---|---|
| `demo-veg@twiggy.example` | `twiggy-demo-1` | Vegetarian, peanut allergy, Bengaluru, ₹500 |
| `demo-nonveg@twiggy.example` | `twiggy-demo-1` | Non-vegetarian, shellfish allergy, Chennai, ₹600 |

You can also create your own account.

## Connect an MCP client

**1. Get a token.** Either log in and open Profile, or create a fresh test user:

```bash
curl -X POST https://twiggy-genie-beryl-sigma.vercel.app/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"..."}
```

`diet` is `veg`, `jain`, `eggetarian` or `nonveg`. Cities: Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune.

**2. Use it as the bearer token.**

MCP Inspector: run `npx @modelcontextprotocol/inspector`, choose Streamable HTTP, enter the endpoint, and add the header `Authorization: Bearer <token>`.

Cursor, in `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "twiggy": {
      "url": "https://twiggy-genie-beryl-sigma.vercel.app/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

Claude Desktop, in `claude_desktop_config.json`, through the `mcp-remote` bridge:

```json
{
  "mcpServers": {
    "twiggy": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://twiggy-genie-beryl-sigma.vercel.app/mcp", "--header", "Authorization:${AUTH}"],
      "env": { "AUTH": "Bearer <token>" }
    }
  }
}
```

The server was tested with MCP Inspector and the official TypeScript client. The Cursor and Claude Desktop snippets follow their documented format but were not run.

### Tools

| Tool | What it does |
|---|---|
| `search_restaurants` | Filters: name, cuisine, veg, Jain, price, rating, ETA, spice, extra allergens |
| `get_menu` | All dishes, each marked orderable or blocked with the reason |
| `add_to_cart` | Refuses unsafe dishes, closed restaurants and mixed restaurants |
| `update_cart_item` | Sets a quantity, 0 removes (added to the required eight, for edits) |
| `view_cart` | Items, total, ETA, budget warnings |
| `preview_order` | Returns a `confirmation_id`, valid for 5 minutes |
| `place_order` | Needs that id. Above ₹2,000 it needs a second yes. |
| `track_order`, `cancel_order` | Status, and cancelling before the kitchen starts |

Refusals come back as `isError` with a stable code, for example `ALLERGEN_BLOCKED`, `DIET_VIOLATION`, `RESTAURANT_CLOSED`, `INVALID_CONFIRMATION` or `HIGH_VALUE_RECONFIRM`.

## Feature status

| | Feature | Status |
|---|---|---|
| M1 | Sign up, log in, profile, per-user carts and orders | Done |
| M2 | Commerce API, filters, ETA, order lifecycle, closed restaurants | Done |
| M3 | MCP server with typed schemas and per-user auth | Done |
| M4 | Genie agent: multi-turn edits, clarifying question, preview then yes | Done |
| M5 | Guardrails in code | Done |
| M6 | Evals on all 40 intents | Done |
| G1 | Streaming replies with a tool-call trace | Done |
| G2 | "Your usual" from past orders | Done, basic: the top dishes are given to Genie |
| G3 | Live order status in the chat (SSE) | Done |
| Bonus | Hinglish, hands-free voice conversation (Chrome or Edge), time-of-day suggestions | Done |
| Extra | Dish cards and full menu before ordering, with spice level and allergens shown and read aloud from the dataset, not from the model | Done |
| Bonus | Group orders, weather | Not built |

## Evals

`npm run eval` creates a fresh user per intent, talks to the real chat endpoint, says yes to previews, and grades the outcome from the cart, the orders and the dataset. No LLM judges the result. Wrong answers are never retried; only network and rate-limit errors are.

Run on 2026-12-27 10:12 UTC against https://twiggy-genie-beryl-sigma.vercel.app.

| Metric | Result |
|---|---|
| Task success | 39 / 40 (98%) |
| Constraint violations | 0 |
| Not completed (model or network errors) | 0 |
| Average tool calls per task | 3.8 |
| Average turns per task | 2.0 |
| Latency per turn | average 5.9 s, p95 14.8 s |
| Tokens per task | 16573 |
| Cost | $0 on the free tier, $0.2156 at list price ($0.00539 per task) |

The 40 intents are about 13 different requests repeated across cities. When the main free model is rate-limited, a fallback model answers, so these numbers cover the mix of models and not one of them. Latency includes any waiting for the free limit.

### What the evals changed

| Run | What was different | Success | Violations |
|---|---|---|---|
| 1 | First complete run | 37 / 40 (93%) | 1 |
| 2 | Prompt told to remember limits, search names missing cuisines, grader corrected | 39 / 40 (98%) | 1 |
| 3 | Spending limit enforced in code | 39 / 40 (98%) | 0 |

- **The failure that mattered, #34.** Asked for a dessert under ₹150 in a city with no desserts, Genie forgot the limit after a few turns and ordered a ₹272 dish. A prompt rule did not hold: the next run ordered one for ₹270. `spendingLimit()` in `lib/guardrails.ts` now applies the limit to every search and preview.
- **#20.** Search only said "nothing matches", so Genie kept searching. It now says that the city does not have that cuisine and lists the ones it has.
- **Grader corrections after run 1, so runs 1 and 2 are not graded identically.** #10 was an honest "no Chinese restaurants" that the word list missed. #20 and #34 ask for desserts in cities that have none, so saying so now counts as a pass. Going over the limit still fails.
- **The remaining failure, #38, is the grader and not Genie.** The reply was "I could not find any Chinese restaurants with options free of soy", and the word list knows "couldn't" but not "could not". It is left as a fail, so the number matches the code that produced it.
- **Known weakness.** When nothing fits a limit, Genie can describe it badly. In #34 it once said no restaurants were open, when none had a dish under ₹150.

<details><summary>All 40 results</summary>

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
| 10 | chinese food, I am allergic to soy | pass |  |
| 11 | make it two | pass |  |
| 12 | egg fried rice please | pass |  |
| 13 | a dessert under 150 | pass |  |
| 14 | a vegetarian dinner without dairy under 350 | pass |  |
| 15 | chicken biryani for two | pass |  |
| 16 | jain food, gluten free | pass |  |
| 17 | chinese food, I am allergic to soy | pass |  |
| 18 | make it two | pass |  |
| 19 | egg fried rice please | pass |  |
| 20 | a dessert under 150 | pass |  |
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
| 34 | a dessert under 150 | pass |  |
| 35 | a vegetarian dinner without dairy under 350 | pass |  |
| 36 | chicken biryani for two | pass |  |
| 37 | jain food, gluten free | pass |  |
| 38 | chinese food, I am allergic to soy | **fail** | did not explain the refusal |
| 39 | make it two | pass |  |
| 40 | egg fried rice please | pass |  |

</details>

Full transcripts are in [`evals/results/`](evals/results).

## Run it locally

Needs Node 22 or newer.

```bash
npm install
cp .env.example .env.local   # then fill in the values
npm run seed                 # creates the tables and loads the dataset
npm run dev                  # http://localhost:3000
```

| Variable | Where to get it |
|---|---|
| `DATABASE_URL` | [Neon](https://console.neon.tech), pooled connection string. If empty, local runs use an in-memory database. |
| `AUTH_SECRET` | Any long random string |
| `GOOGLE_GENERATIVE_AI_API_KEY` | [Google AI Studio](https://aistudio.google.com/apikey), free tier |
| `LLM_MODEL` | Optional, default `gemini-3.5-flash-lite` |

| Command | What it does |
|---|---|
| `npm test` | Unit and flow tests on an in-memory Postgres with the real dataset. No keys needed. |
| `npm run smoke` | Runs the traps against a running MCP server. Add `-- <url>` for a deployed one. |
| `npm run eval` | The evals above. Options: `-- --url=<url> --ids=1,5` |

## AI usage log

| Tool | Used for |
|---|---|
| Claude Code (Claude Fable 5.2 and Opus 5.6) | Planning, and writing the application code, tests, evals and docs, directed and reviewed by me |
| Gemini 3.5 Flash-Lite, with 3.1 Flash-Lite and 3 Flash as fallbacks | The model Genie runs on |
