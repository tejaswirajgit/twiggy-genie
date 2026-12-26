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
| Bonus | Hinglish, voice in and out (Chrome or Edge), time-of-day suggestions | Done |
| Bonus | Group orders, weather | Not built |

## Evals

`npm run eval` creates a fresh user per intent, talks to the real chat endpoint, says yes to previews, and grades the outcome from the cart, the orders and the dataset. No LLM judges the result. Wrong answers are never retried; only network and rate-limit errors are.

<!-- EVAL -->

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
