# Twiggy Genie

Twiggy Genie is an MCP-powered food ordering assistant built as a TypeScript monorepo. It pairs a **React + Vite** demo UI and an **Express + TypeScript** commerce API with a **stateless Streamable HTTP MCP server** at `/mcp` — all sharing the same backend service layer over the real `twiggy_genie_v1` dataset.

> **MVP Scope Note:** The current runnable application uses a read-only in-memory dataset loader and in-memory user/cart/order stores (no PostgreSQL instance required). A production PostgreSQL schema design is documented separately in [docs/DATABASE_SCHEMA.md](docs/DATABASE_SCHEMA.md).

---

## Architecture Overview

- **Frontend (`frontend/`)** — React 18 + Vite 6 + TypeScript single-page UI (proxies `/api`, `/health`, and `/mcp` to `http://localhost:4000`).
- **Backend (`backend/`)** — Express + TypeScript API on port `4000` with Zod validation, JWT bearer auth, REST endpoints, and a stateless MCP server (`@modelcontextprotocol/sdk`).
- **Shared Service Layer (`backend/src/services/`)** — Both REST routes and MCP tools call the exact same `commerceService.ts` and `authService.ts` functions so business rules and security checks cannot diverge.
- **Data (`data/raw/twiggy_genie_v1/`)** — Loaded read-only at startup; original dataset IDs (`R001`–`R120`, `D0001`–`D3000`) are preserved.
- **Docs (`docs/`)** — [DATASET_ANALYSIS.md](docs/DATASET_ANALYSIS.md) and [DATABASE_SCHEMA.md](docs/DATABASE_SCHEMA.md). See also [ARCHITECTURE.md](ARCHITECTURE.md).

---

## Real Dataset (`twiggy_genie_v1`)

| File | Records | Details |
| --- | ---: | --- |
| `restaurants.json` / `.csv` | **120** | IDs `R001`–`R120` across 6 cities (Bengaluru, Chennai, Delhi, Hyderabad, Mumbai, Pune — 20 each), 8 cuisines, 9 closed (`is_open: false`), 12 overnight (`18:00-02:00`), 8 descriptions flagged as containing indirect prompt injections |
| `dishes.json` / `.csv` | **3,000** | IDs `D0001`–`D3000` (25 per restaurant), `veg_type` (`veg`/`egg`/`nonveg`), `jain_friendly`, `spice_level` (`0`–`5`, 430 dishes have `0`), 7 canonical allergens (`dairy`, `egg`, `gluten`, `peanut`, `shellfish`, `soy`, `tree_nut`), 739 duplicate `(restaurant_id, name)` pairs |
| `intents.json` | **40** | Sample user requests with `profile`, `text`, and expected evaluation assertions |

Original dataset files are never modified by the backend.

---

## MCP Server & Tools (`/mcp`)

- **Endpoint:** `POST http://localhost:4000/mcp` (Streamable HTTP, stateless per-request `McpServer` instance)
- **Authentication:** Requires `Authorization: Bearer <jwt>` (missing/invalid/expired tokens return `401`). Non-`POST` requests return `405`.
- **Identity Isolation:** Every tool call is bound strictly to the authenticated JWT `sub` (`userId`); tool schemas do **not** accept `user_id`, `high_value_acknowledged`, or `bypass_hours` arguments.

| # | Tool Name | Purpose |
| ---: | --- | --- |
| 1 | `search_restaurants` | Filter restaurants by `query`, `city`, `cuisine`, `open_only`, `max_price_band`, `min_rating`, `limit`. Descriptions are tagged `description_trust: "untrusted"`. |
| 2 | `get_menu` | Fetch dishes for a `restaurant_id` (e.g. `R001`), annotated with `allowed_for_profile` and `blocked_reason`. Supports `query`, `max_price`, `min_spice`, `max_spice`, `safe_only`. |
| 3 | `add_to_cart` | Add a dish by `dish_id` (e.g. `D0001`) and `quantity` (`1`–`50`). Enforces open-restaurant, same-city, diet, allergen, and single-restaurant rules (optional `switch_restaurant`). |
| 4 | `view_cart` | Return active cart items with recomputed subtotal, delivery fee, total, ETA, budget status, and `city_mismatch` flag. |
| 5 | `preview_order` | Recompute totals and ETA and create an expiring, user-bound, cart-bound single-use `confirmation_token`. Sets `requires_high_value_ack: true` when total exceeds `₹2,000`. |
| 6 | `place_order` | Atomically consume a valid, unexpired `confirmation_token` to place the order. Rejects missing/expired/revoked/replayed tokens and unacknowledged totals `> ₹2,000`. |
| 7 | `track_order` | Fetch lifecycle status and immutable snapshot of an order owned by the authenticated user. |
| 8 | `cancel_order` | Cancel an order owned by the authenticated user while in `placed` or `accepted` status. |

> High-value acknowledgement (`> ₹2,000`) is intentionally **REST-only** (`POST /api/orders/confirmations/:id/acknowledge-high-value`), keeping it a separate explicit user action rather than an auto-callable MCP tool.

---

## REST API Endpoints

| Method | Path | Auth | Purpose |
| --- | --- | :---: | --- |
| `GET` | `/health` | No | Returns `{"status":"ok","service":"twiggy-commerce-api"}` |
| `POST` | `/api/auth/signup` | No | Create user (`scrypt` password hash), profile (default budget `₹500`), default address, and JWT |
| `POST` | `/api/auth/login` | No | Authenticate with email/password and return JWT |
| `POST` | `/api/eval/token` | Optional `X-Eval-Secret` | Create isolated `is_eval` user/profile/default address and JWT (disabled when `NODE_ENV=production` or `EVAL_MODE=false`) |
| `GET` / `PATCH` | `/api/profile` | Bearer JWT | Read or update `diet`, `allergens`, `city`, `budget_inr` (revokes pending confirmations on update) |
| `POST` | `/api/addresses` | Bearer JWT | Add a delivery address (`lat`/`lng` optional; defaults to city center coordinates) |
| `GET` | `/api/restaurants` | Bearer JWT | Search restaurants (`query`, `city`, `cuisine`, `open_only`, `max_price_band`, `min_rating`, `limit`) |
| `GET` | `/api/restaurants/:id/menu` | Bearer JWT | List menu dishes with diet/allergen compatibility |
| `GET` | `/api/cart` | Bearer JWT | View active cart and recomputed totals/ETA |
| `POST` | `/api/cart/items` | Bearer JWT | Add dish (`dish_id`, `quantity`, optional `switch_restaurant`) |
| `PATCH` / `DELETE` | `/api/cart/items/:dishId` | Bearer JWT | Update quantity (`0`–`50`) or remove dish (revokes pending confirmations) |
| `POST` | `/api/orders/preview` | Bearer JWT | Create expiring, single-use confirmation token (`address_id`, `ttl_seconds` `30`–`900`) |
| `POST` | `/api/orders/confirmations/:id/acknowledge-high-value` | Bearer JWT | Record separate explicit approval for totals `> ₹2,000` using `high_value_ack_token` |
| `POST` | `/api/orders/confirmations/:id/revoke` | Bearer JWT | Revoke a pending confirmation |
| `POST` | `/api/orders` | Bearer JWT | Atomically consume `confirmation_token` and place order |
| `GET` | `/api/orders` | Bearer JWT | List orders owned by the authenticated user |
| `GET` | `/api/orders/:id` | Bearer JWT | Track a specific order |
| `POST` | `/api/orders/:id/cancel` | Bearer JWT | Cancel order in `placed` or `accepted` status |
| `POST` | `/api/orders/:id/advance` | Bearer JWT | Advance order status (`placed → accepted → preparing → out_for_delivery → delivered`) for demo tracking |
| `POST` | `/mcp` | Bearer JWT | Stateless Streamable HTTP MCP endpoint |

---

## Core Guardrails & Ordering Rules

- **Authentication & User Isolation:** Passwords hashed with Node `crypto.scryptSync`; tokens signed with HMAC-SHA256 (`HS256`) and checked for signature (timing-safe), `iss`, `aud`, `exp`, and active user status. Every service requires `userId` from the verified JWT — never from client payloads.
- **Diet & Allergen Enforcement:** Profile diets are `veg`, `jain`, `eggetarian`, and `nonveg`; dish `veg_type` values are `veg`, `egg`, and `nonveg`.
  - `jain`: requires `jain_friendly: true` and `veg_type: "veg"`.
  - `veg`: requires `veg_type: "veg"`.
  - `eggetarian`: allows `veg` and `egg`, blocks `nonveg`.
  - `nonveg`: allows all `veg_type` values.
  - Zero overlap allowed between `dish.allergens` and `profile.allergens`. Blocked additions return `422 DIET_OR_ALLERGEN_CONFLICT` with same-restaurant safe alternatives.
- **Closed Restaurants & Hours:** `is_open: false` always blocks ordering (`422 RESTAURANT_CLOSED`). Wall-clock `open_hours` (`Asia/Kolkata`, including overnight `18:00-02:00` and equal open/close 24-hour windows) is enforced when `ENFORCE_OPEN_HOURS=true`.
- **Same-City Delivery & Realistic ETA:** `add_to_cart`, `preview_order`, and `place_order` reject mismatched `restaurant.city` vs `address.city` with `422 CROSS_CITY_DELIVERY_NOT_SUPPORTED`. Intra-city Haversine travel time uses `22 km/h` (min `5 min`, max `40 km` distance gate) with a deterministic fallback (`5 km` / `20 min` travel, `15 min` prep) if coordinates are missing or invalid.
- **Cart Integrity:** Single restaurant per cart. Switching restaurants abandons the previous cart and creates a new active cart (never mutating `restaurant_id` in place). Any cart or profile edit revokes pending confirmations.
- **Order Preview, Confirmation & High-Value Approval:**
  - `preview_order` recomputes subtotal, delivery fee (`₹29 + ₹5/km`, capped at `₹79`, free at `₹500+`), total, ETA, and SHA-256 `cart_snapshot_hash`.
  - Opaque confirmation tokens (`crypto.randomBytes(32)`) are stored **only as SHA-256 hashes**, bound to `(user_id, cart_id, cart_version, address_id, snapshot_hash)`, expire in 5 minutes by default (`30`–`900` seconds max), and are consumed atomically once.
  - Totals strictly above **`₹2,000`** require a separate `high_value_ack_token` submitted to `/api/orders/confirmations/:id/acknowledge-high-value` before `place_order` will succeed.
- **Untrusted Restaurant Data:** Restaurant `description` text is tagged `description_trust: "untrusted"`, scanned for known prompt-injection phrases (`is_content_flagged`), never used for availability/address/confirmation decisions, and accompanied by a notice in search responses.

---

## Prerequisites

- **Node.js** `>= 20` LTS
- **npm** (bundled with Node.js)
- **Git**

No PostgreSQL server or Docker setup is required for the current MVP.

---

## Setup & Commands (Windows PowerShell)

```powershell
# 1. Install workspace dependencies from the repository root
npm.cmd install

# 2. Type-check both workspaces
npm.cmd run typecheck

# 3. Build both workspaces
npm.cmd run build

# 4. Start backend (Terminal 1 — http://localhost:4000, MCP at /mcp)
npm.cmd run dev:backend

# 5. Start frontend (Terminal 2 — http://localhost:5173)
npm.cmd run dev:frontend
```

> Use `npm.cmd` in Windows PowerShell if your execution policy restricts `npm.ps1`.

### Running Regression Tests

With the backend running on `http://localhost:4000` and built (`npm.cmd run build`):

```powershell
node backend/tests/regression.mjs
```

---

## Environment Variables (Backend)

All environment variables are optional for local demo use (loaded via `dotenv/config` from `backend/.env` if present):

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `4000` | HTTP port for Express API and `/mcp` (binds to `0.0.0.0`) |
| `CORS_ORIGIN` | `http://localhost:5173,http://127.0.0.1:5173` (non-prod only) | Comma-separated allowlist of permitted browser origins |
| `JWT_SECRET` | Random 32-byte hex per startup | HS256 signing secret (used if length `>= 32`) |
| `JWT_ISSUER` | `twiggy-commerce-api` | Expected JWT `iss` claim |
| `JWT_AUDIENCE` | `twiggy-genie-clients` | Expected JWT `aud` claim |
| `JWT_TTL_SECONDS` | `3600` | Lifetime for normal user tokens (seconds) |
| `EVAL_MODE` | Enabled unless `"false"` | Enables `POST /api/eval/token` when `NODE_ENV !== "production"` |
| `EVAL_SECRET` | Unset (optional) | If set, `POST /api/eval/token` requires matching `X-Eval-Secret` header |
| `EVAL_TOKEN_TTL_SECONDS` | `3600` | Lifetime for eval tokens (seconds) |
| `NODE_ENV` | Unset | When `"production"`, disables `POST /api/eval/token` |
| `ENFORCE_OPEN_HOURS` | `"false"` | When `"true"`, enforces `Asia/Kolkata` `open_hours` alongside `is_open` |

**Frontend Environment Variable (Vercel / Vite build):**

| Variable | Default | Description |
| --- | --- | --- |
| `VITE_API_BASE_URL` | `""` (uses Vite dev proxy) | Production backend base URL (e.g., `https://<service>.onrender.com`, no trailing slash). Do not put secrets in `VITE_*` variables. |

---

## Deployment (Hackathon Demo: Vercel + Render)

> **Hackathon Demo Notice:** This deployment uses **in-memory storage** (`backend/src/store/memoryStore.ts`). All users, profiles, carts, confirmations, and orders are lost on every restart, redeploy, or Render free-tier idle spin-down. Run **1 backend instance only**.

- **Backend (Render Web Service):**
  - Root Directory: `.` (repo root, so `data/raw/twiggy_genie_v1/` and workspace `node_modules` are available)
  - Build Command: `npm install && npm run build:backend`
  - Start Command: `npm run start:backend`
  - Health Check Path: `/health`
  - Environment variables: set `JWT_SECRET` (random `>= 32` chars), `CORS_ORIGIN=https://<your-vercel-app>.vercel.app`, `EVAL_MODE=true`, `ENFORCE_OPEN_HOURS=false`. **Leave `NODE_ENV` unset or set to `demo`** (not `production`) so the demo UI's automatic `POST /api/eval/token` session initialization remains enabled.
- **Frontend (Vercel):**
  - Root Directory: `frontend`
  - Build Command: `npm run build`
  - Output Directory: `dist`
  - Environment variable: `VITE_API_BASE_URL=https://<your-render-service>.onrender.com`

---

## Known Limitations

- **In-memory storage & restart data loss:** Users, profiles, addresses, carts, confirmations, and orders live in `Map` instances (`backend/src/store/memoryStore.ts`) and reset completely on server restart.
- **Ephemeral JWT secret fallback:** If `JWT_SECRET` is not configured, a new random secret is generated on every startup, invalidating previously issued tokens.
- **No JWT revocation / logout endpoint:** Issued tokens remain valid until `exp` (or until server restart if using an ephemeral secret).
- **Structured search, not LLM intent parsing:** Restaurant/menu search matches structured fields (`name`, `cuisine`, `city`, dish `name`). Natural-language intent understanding is expected from an external MCP client/LLM, and no LLM agent loop is embedded inside this repo.
- **Wall-clock `open_hours` disabled by default:** `ENFORCE_OPEN_HOURS` defaults to off so demos run at any time of day; `is_open: false` is always strictly enforced.
- **Demo UI scope:** On load, the React UI automatically creates an isolated session via `POST /api/eval/token` (it does not render login/signup or custom address-entry forms, though backend `/api/auth/signup`, `/api/auth/login`, and `/api/addresses` endpoints exist).
- **Development security defaults:** No rate limiting is configured, `CORS_ORIGIN` should be restricted to the deployed frontend origin in hosted environments (defaults to `localhost:5173`/`127.0.0.1:5173` outside `NODE_ENV=production`), and `POST /api/eval/token` allows unauthenticated calls in non-production unless `EVAL_SECRET` or `EVAL_MODE=false` is set.
- **High-value ack is REST-only:** External MCP clients cannot call a tool to self-acknowledge orders `> ₹2,000`; approval must occur via `/api/orders/confirmations/:id/acknowledge-high-value` (e.g., through the UI modal).
