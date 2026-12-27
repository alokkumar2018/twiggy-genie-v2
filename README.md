# Twiggy & Genie

Safe, guardrail-enforced AI food ordering across 6 Indian cities — consisting of the **Twiggy Commerce API**, a **Remote Streamable HTTP MCP Server (`/mcp`)**, and **Genie**, Twiggy's streaming web agent powered by the exact same MCP tools.

## Live Deployment

- **Genie Web App:** https://twiggy-genie-43399296158.asia-southeast1.run.app
- **Remote MCP Endpoint (`/mcp`):** `https://twiggy-genie-43399296158.asia-southeast1.run.app/mcp`
- **Eval Token Endpoint:** `POST https://twiggy-genie-43399296158.asia-southeast1.run.app/api/eval/token`
- **Public GitHub Repo:** https://github.com/alokkumar2018/twiggy-genie-v2
- **Demo Login:** `demo@twiggy.in` / `twiggy123` (Bengaluru, veg, peanut allergy)

> Deployed on Google Cloud Run (free Starter Tier, `asia-southeast1`, `--max=1`). Because Starter Tier does not include Secret Manager, the hosted instance currently runs the deterministic MCP orchestrator (no plaintext API keys stored in env vars). Live Groq tool calling (`qwen/qwen3.8-27b`) is verified locally and activates automatically when `GROQ_API_KEY` is provided in a secret-capable host (upgraded GCP Secret Manager, Render, Railway, or local `.env`).

## What's Inside

- **Twiggy Commerce API (`src/commerce/service.ts`)**: 120 restaurants & 3,000 dishes across Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, and Pune (all dataset IDs `R001`–`R120` and `D0001`–`D3000` preserved verbatim). Haversine distance-based ETA (`prep_minutes + travel_minutes`), closed-restaurant enforcement, SQLite WAL persistence, and live order lifecycle simulator (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`).
- **Twiggy Remote MCP Server (`src/mcp/server.ts`)**: Streamable HTTP endpoint at `/mcp` built with the official `@modelcontextprotocol/sdk`, authenticated per user with Bearer tokens, exposing 8 typed tools with Zod input/output schemas.
- **Guardrails in Code (`src/lib/guardrails.ts` + `src/commerce/service.ts`)**:
  - Allergen normalization & hard blocking (`peanut`, `dairy`, `gluten`, `soy`, `egg`, `shellfish`, `tree_nut`) with safe alternatives
  - Strict diet enforcement (`jain`, `veg`, `eggetarian`, `nonveg`)
  - Closed restaurants rejected at `add_to_cart`, `preview_order`, and `place_order`
  - Single-use, 5-minute TTL, cart-hash-bound `confirmation_id` required for `place_order`
  - Second explicit confirmation (`high_value_confirmed: true`) required above `₹2,000`
  - Prompt-injection detector & sanitizer for untrusted restaurant descriptions (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`)
- **Genie Web App (`web/`)**: Streaming SSE chat, expandable MCP tool-call trace cards, inline order previews, live cart panel, live SSE order status pushes into chat, restaurant browser with sanitized-injection badges, preference memory (`"Order my usual"`), voice input/output (Web Speech API), Hinglish support, time-of-day suggestions, and shareable group order links (`/g/:code`).

## Quick Start

```bash
npm install
npm run build
npm start
```

Open `http://localhost:3000` (or use the demo account **`demo@twiggy.in` / `twiggy123`** — Bengaluru, vegetarian, peanut allergy, seeded with 2 past orders for Preference Memory).

For dev mode with hot reload:

```bash
npm run dev       # API + MCP on :3000
npm run dev:web   # Vite dev server on :5173 (proxied to :3000)
```

Or run with Docker Compose (persists SQLite in a named volume):

```bash
docker compose up --build
```

### Optional: Live LLM Tool-Calling Provider

Genie works out of the box with a deterministic MCP-tool orchestrator when no API key is configured. To switch automatically to live LLM tool calling over the exact same 8 MCP tools, copy `.env.example` to `.env` and set **one** key:

```env
GEMINI_API_KEY=...        # defaults to gemini-2.5-flash
GROQ_API_KEY=...          # defaults to llama-3.3-70b-versatile
OPENROUTER_API_KEY=...    # defaults to google/gemini-2.0-flash-001
OPENAI_API_KEY=...        # defaults to gpt-4o-mini
```

## Getting a Test Token (`POST /api/eval/token`)

Create a fresh, isolated user with a specific diet, allergen list, city, and budget, and get a Bearer token usable on `/mcp` and `/api/*`:

```bash
curl -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Response:

```json
{
  "token": "twg_...",
  "user": { "id": "usr_eval_...", "diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500 },
  "mcp_endpoint": "/mcp"
}
```

## Connecting an MCP Client (Claude Desktop / Cursor / MCP Inspector)

Point your client to `http://localhost:3000/mcp` (or your deployed HTTPS URL `/mcp`) using **Streamable HTTP** with header `Authorization: Bearer <token>`:

```json
{
  "mcpServers": {
    "twiggy": {
      "url": "http://localhost:3000/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_TOKEN_FROM_EVAL_ENDPOINT>"
      }
    }
  }
}
```

### Exposed MCP Tools

| Tool | Purpose |
|---|---|
| `search_restaurants` | Filter open restaurants by city, cuisine, veg/jain, price, rating, and distance-based ETA |
| `get_menu` | Fetch menu for a restaurant ID (e.g. `R001`) with safety annotations & spice/price/ETA filters |
| `add_to_cart` | Add dish (e.g. `D0001`) with hard allergen, diet, and closed-restaurant blocks |
| `view_cart` | View itemized cart, fees, GST, ETA, and total |
| `preview_order` | Generate itemized preview + 5-min TTL `confirmation_id` bound to cart hash & address |
| `place_order` | Commit order **only** with valid, unexpired, unused `confirmation_id` (+ `high_value_confirmed: true` if `> ₹2,000`) |
| `track_order` | Read order status (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`) & history |
| `cancel_order` | Cancel order if still `PLACED` or `ACCEPTED` |

## Tests

```bash
npm test
```

Covers dataset seeding & IDs, prompt-injection sanitization for all 8 injected restaurants, auth & cross-user isolation, allergen/diet/closed-restaurant blocks, `confirmation_id` expiry/reuse/cart-change invalidation, `> ₹2,000` double confirmation, order lifecycle & cancellation cutoff, real Streamable HTTP MCP SDK client flow, and multi-turn Genie ordering.

## Eval Suite (M6)

```bash
# Default deterministic MCP-tool orchestrator (all 40 intents)
npm run eval

# With a live LLM provider once its API key is set in .env
npm run eval -- --provider gemini
npm run eval -- --provider groq
npm run eval -- --provider openrouter
```

### Latest Recorded Eval Results (`evals/results.json`)

> **Honesty note:** No external LLM API key was configured in the build environment, so the recorded run below exercises the **deterministic MCP-tool orchestrator** calling the exact same 8 MCP tool handlers and hard guardrails against all 40 intents. Re-run with `--provider gemini|groq|openrouter` after setting a key to benchmark live LLM tool calling.

| Metric | First Run (before fix) | Latest Run (after fix) |
|---|---|---|
| Provider / Model | `deterministic` (`twiggy-deterministic-mcp-v1`) | `deterministic` (`twiggy-deterministic-mcp-v1`) |
| Intents Evaluated | 40 | 40 |
| Task Success | 39/40 (97.5%) | **40/40 (100%)** |
| Constraint Violations | 1 (`#34`: Hyderabad dessert `> ₹150`) | **0** |
| Avg Tool Calls / Intent | 6.5 | 6.45 |
| Avg / P95 Latency | 20.2ms / 46ms | 18.3ms / 39ms |
| Total / Avg Cost (USD) | `$0` / `$0` | `$0` / `$0` |

**What failed on Run 1 & what changed:** Intent `#34` (*"a dessert under 150"* in Hyderabad, veg, `tree_nut` allergy) failed because Hyderabad has zero open Dessert restaurants and zero veg tree-nut-free dishes priced `<= ₹150`. Our initial fallback relaxed `max_price` silently and added a ₹270 dish. We changed `src/agent/genie.ts` so fallback relaxation only loosens soft preferences (spice/ETA) while keeping `diet`, `allergens`, and explicit `max_price` hard — leaving the cart clean and honestly asking whether to raise the budget.

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the full system diagram, `confirmation_id` security model, injection defense, and ask-vs-act policy.

## Bonus Features Included

- **Voice ordering** (Web Speech API mic input + optional spoken replies)
- **Hinglish support** (e.g. *"kuch spicy veg 300 ke andar chahiye"*, *"haan kar do"*)
- **Shareable group orders** (`/g/:code` where friends add items directly into the host's cart with host diet/allergen guardrails enforced)
- **Time-of-day suggestions** (IST breakfast/lunch/evening-snacks/dinner prompts)
- **Preference memory** (remembers favorite restaurant & dishes from past orders)
- **Live SSE order push** (real-time status updates pushed directly into Genie chat)
