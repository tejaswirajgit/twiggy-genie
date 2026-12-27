# Architecture

One Next.js app on Vercel (Singapore) with one Neon Postgres database (Singapore).

```mermaid
flowchart TD
  A[Cursor, Claude Desktop, MCP Inspector] -- bearer token --> M["/mcp (Streamable HTTP)"]
  W[Genie web app] -- cookie --> C["/api/chat (Genie agent)"]
  W -- cookie --> R["/api/* (REST)"]
  C -- same bearer token, real MCP client --> M
  C <--> G[Gemini Flash-Lite]
  M --> T[lib/tools.ts: typed schemas]
  R --> T
  T --> S["lib/commerce.ts: cart, preview, order"]
  S --> P["lib/guardrails.ts, eta.ts, simulator.ts (pure functions)"]
  S --> D[(Neon Postgres)]
```

The main idea: **the safety rules sit below every entry point.** REST, third-party assistants and Genie all end up in `lib/commerce.ts`, so no client, prompt or model can skip a rule.

## Where things are

| File | Job |
|---|---|
| `lib/guardrails.ts` | Diet and allergen rules, cleaning of restaurant text, the ₹2,000 limit |
| `lib/commerce.ts` | Search, menu, cart, preview, place, track, cancel |
| `lib/simulator.ts` | Order status as a function of time |
| `lib/eta.ts` | Distance and travel time |
| `lib/tools.ts` | The MCP tools: input schema, output schema, handler |
| `app/mcp/route.ts` | MCP server |
| `app/api/[...path]/route.ts` | REST API and order events (SSE) |
| `lib/agent.ts`, `app/api/chat/route.ts` | Genie: prompt, model loop, turn rule |
| `lib/auth.ts` | Passwords, tokens, profiles |

## Data model

| Table | Notes |
|---|---|
| `users` | Login, address, diet, allergens, budget. Email is null for `/api/eval/token` users. |
| `restaurants`, `dishes` | The dataset, with its original ids |
| `cart_items` | Key is (user, dish). One cart per user. |
| `confirmations` | One row per preview: user, hash of the cart, total, expiry, when a second yes was requested, when used |
| `orders` | A snapshot of items and prices, plus `placed_at` and `cancelled_at`. Status is not stored. |

Every query on a cart, confirmation or order filters by the authenticated user's id.

## Key decisions

### Why the confirmation id lives in code
A prompt can ask a model to wait for a yes, but a model can be talked out of it, and we do not control the prompt of a third-party assistant. So `place_order` needs a row in `confirmations` that:
- belongs to this user,
- is less than 5 minutes old and unused,
- matches a hash of the current cart and address. Any change after the preview makes it invalid.

Using the id, creating the order and emptying the cart are one SQL statement, so a double click creates one order. All guardrails run again at this point.

### Waiting for the yes, in Genie
A model could call `preview_order` and `place_order` in the same turn. At the start of each turn Genie reads which previews already exist. `place_order` is only offered if there is one, and it refuses ids created during the current turn. A yes also counts only for the reply directly before it: if the user talks about something else, the older previews are ended. (In testing, a yes to a newly suggested dish had ordered the previous one.) So at least one user message always comes between the preview and the order.

### Above ₹2,000
The first `place_order` is always refused and recorded, even if the client sends `reconfirmed=true`. Only a second call goes through. Genie also requires a new user message between the two. A third-party client that fires several calls at once can use up both steps without a person in between, although only one order is ever created. See the first trade-off below.

### Genie cannot claim an order that does not exist
In an adversarial test Genie told a user "placed successfully" after the server had refused the order. Now, while a preview is waiting, the app holds back the reply until it knows the result of `place_order`. If nothing was placed, a false claim is replaced with the truth.

### "Under ₹150" has to last the whole chat
The eval caught Genie forgetting a limit: asked for a dessert under ₹150 in a city with no desserts, it later offered and ordered a ₹272 dish. A prompt rule did not fix it (₹270 on the next run). Now `spendingLimit()` reads the limit from the user's own messages, and the app adds it to every search and preview, whatever the model sends. The limit ends when the user gives a new one, lifts it, or says yes to raising it. It uses English and Hinglish patterns, so unusual wording can be missed. MCP clients can pass `max_total` to `preview_order` for the same check. An allergy named only in chat ("I am allergic to cashews") works the same way: `chatAllergens()` adds it to every search, cart and preview call.

### Ask or act
The model decides, using one rule: act if the message contains something to search with (dish, cuisine, restaurant, taste, meal, price), otherwise ask one question. Profile, cart, pending preview and past favourites are read from the database and put in the prompt every turn, so "make it two" with an empty cart is visibly unanswerable. A wrong decision is annoying but not unsafe, because the rules are in code.

### Injected restaurant text
Eight descriptions in the dataset contain instructions. Two layers:
1. Sentences that look like instructions are removed before any model sees them.
2. The attacks have nothing to act on: no tool accepts an address, open or closed comes from the database, and approval is a confirmation id.

Layer 1 is a list of patterns and can miss new wording. Layer 2 is the real protection.

### Search says when it did not find something
Search returns `exact_match` and `excluded_for_safety`. "Spice House 7" does not exist in the dataset, so Genie says so instead of passing off a similar name.

### Order simulator
Status is calculated from `placed_at`, so there is no background job to fail on serverless. ACCEPTED comes after 20 s, PREPARING after 45 s, and then kitchen and travel time run 20 times faster than real life. Cancelling is possible until PREPARING.

## Trade-offs

- **MCP clients and the yes.** For third-party assistants the server can prove that a preview came first, but not that a human saw it. Genie can, because it sees the turns.
- **`is_open` decides, `open_hours` is only shown.** The dataset README defines closed as `is_open: false`.
- **City-centre addresses.** ETA uses the centre of the user's city, because eval profiles only contain a city.
- **Tokens cannot be revoked one by one.** They are signed and last 45 days. Changing `AUTH_SECRET` revokes all of them.
- **Search filters in memory** after loading one city (500 dishes). That is fine at this size and would move into SQL for a larger catalogue.
- **Bearer token, not OAuth.** It matches the brief. Clients that only support OAuth cannot connect directly.
- **Free LLM tier.** If the main model is overloaded or rate-limited, the same call goes to a second and then a third model (free limits: 15 requests a minute per model, and 500, 500 and 20 a day). That is roughly 350 chat messages a day for the whole app. A free model sometimes accepts a call and never answers, so each try has 6 seconds to start replying before it is repeated or moved on, and a model that refused is skipped for a minute. When all three refuse, the app waits as long as Google asks and tries once more, so a reply can take about a minute under load. Each user has a daily message limit. The MCP server uses no LLM and is not affected.
