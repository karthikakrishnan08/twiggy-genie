# Twiggy Genie — Architecture

This document describes the **actual implemented architecture** of the Twiggy Genie MVP in `D:\User\Documents\twiggy-genie`, verified directly against the current source code. For the target PostgreSQL 15+ production database design, see [docs/DATABASE_SCHEMA.md](docs/DATABASE_SCHEMA.md).

---

## 1. System Architecture Diagram

```mermaid
flowchart LR
    subgraph Clients["Clients"]
        UI["React + Vite Frontend\n(frontend/, port 5173)"]
        MCPClient["External MCP Client / Agent\n(Streamable HTTP)"]
    end

    subgraph Backend["Express + TypeScript Backend (backend/, port 4000)"]
        Proxy["Express Routes\n/health, /api/*"]
        McpEndpoint["Stateless MCP Endpoint\nPOST /mcp"]
        AuthMW["requireAuth Middleware\n(Bearer JWT HS256)"]
        McpSrv["createMcpServerForUser(userId)\n(8 Zod-validated tools)"]
        AuthSvc["authService.ts\n(signup, login, eval token)"]
        CommerceSvc["commerceService.ts\n(shared business & safety layer)"]
        Rules["rules.ts + security.ts\n(diet, allergens, city, ETA, SHA-256)"]
        Store["memoryStore.ts\n(per-user Maps)"]
        Catalog["catalog.ts\n(read-only loader)"]
    end

    subgraph Dataset["Official Dataset (read-only)"]
        Raw["data/raw/twiggy_genie_v1/\nrestaurants.json (120)\ndishes.json (3,000)"]
    end

    UI -- "/api/* (Vite proxy)" --> Proxy
    MCPClient -- "POST /mcp + Bearer JWT" --> McpEndpoint
    Proxy --> AuthMW
    McpEndpoint --> AuthMW
    Proxy --> AuthSvc
    AuthMW --> AuthSvc
    AuthMW --> CommerceSvc
    McpEndpoint --> McpSrv
    McpSrv --> CommerceSvc
    AuthSvc --> Store
    CommerceSvc --> Rules
    CommerceSvc --> Store
    CommerceSvc --> Catalog
    Catalog -. "startup load" .-> Raw
```

---

## 2. Runtime Components & Data Flow

| Component | Source File | Responsibility |
| --- | --- | --- |
| **React Demo UI** | `frontend/src/App.tsx`, `frontend/src/api.ts`, `frontend/vite.config.ts` | Single-page ordering demo (auto-provisions session via `POST /api/eval/token`, searches restaurants, displays menu safety tags, manages cart, runs preview/confirmation modal with separate `> ₹2,000` ack button, tracks/advances/cancels orders). Proxies `/api`, `/health`, and `/mcp` to `http://localhost:4000`. |
| **HTTP Server & Validation** | `backend/src/server.ts` | Loads dataset at startup (fail-fast), mounts CORS (`cors()`), JSON parser (`1mb` limit), Zod request validation (`.strict()` on mutation payloads), auth middleware, REST routes, `/mcp` endpoint, and centralized error handler (`ZodError` → `400`, `AppError` → typed status/code). |
| **Authentication & Crypto** | `backend/src/utils/security.ts`, `backend/src/services/authService.ts` | `scrypt` password hashing with random 16-byte salt; HS256 JWT signing/verification with timing-safe signature check, `iss`, `aud`, `exp`, and `users.is_active` check; `crypto.randomBytes(32)` opaque tokens; lowercase SHA-256 hex hashing. |
| **Shared Commerce Service** | `backend/src/services/commerceService.ts` | Single source of truth for profile, address, restaurant search, menu filtering, cart lifecycle, order preview/confirmation, high-value acknowledgement, atomic order placement, tracking, cancellation, and demo status advancement. |
| **Validation & Pricing Rules** | `backend/src/utils/rules.ts` | Deterministic diet/allergen check, `is_open` hard gate, `Asia/Kolkata` overnight `open_hours` helper, same-city check, Haversine distance/ETA/fee calculator with safe fallbacks, canonical `cart_snapshot_hash`, order status transition map. |
| **Dataset Loader** | `backend/src/data/catalog.ts` | Loads `restaurants.json` (120) and `dishes.json` (3,000) once into frozen in-memory arrays and lookup maps (`restaurantsById`, `dishesById`, `dishesByRestaurant`). Verifies no orphan dishes. Tags every restaurant with `description_trust: "untrusted"` and sets `is_content_flagged` via injection-pattern regexes. |
| **In-Memory Store** | `backend/src/store/memoryStore.ts` | Holds `Map` collections for users, email index, profiles, addresses, carts, confirmations, token-hash index, and orders. Provides helper methods for active cart lookup, user address lookup, confirmation revocation/expiration, and sorted order history. |
| **MCP Server** | `backend/src/mcp/mcpServer.ts` | Builds a stateless, per-request `McpServer` bound strictly to the authenticated `userId` and registers all 8 tools with Zod input schemas calling `commerceService.ts`. |

---

## 3. Shared Service Layer & the 8 MCP Tools

Both REST endpoints and `/mcp` tools delegate directly to `commerceService.ts`, guaranteeing identical validation, pricing, safety, and error semantics. Every `/mcp` `POST` request creates a fresh `StreamableHTTPServerTransport` with `sessionIdGenerator: undefined` and closes both transport and server on response close — preventing cross-request or cross-user session leakage.

| MCP Tool | Shared Service Method | Equivalent REST Endpoint |
| --- | --- | --- |
| `search_restaurants` | `searchRestaurants(userId, args)` | `GET /api/restaurants` |
| `get_menu` | `getMenu(userId, args)` | `GET /api/restaurants/:id/menu` |
| `add_to_cart` | `addToCart(userId, args)` | `POST /api/cart/items` |
| `view_cart` | `viewCart(userId)` | `GET /api/cart` |
| `preview_order` | `previewOrder(userId, args)` | `POST /api/orders/preview` |
| `place_order` | `placeOrder(userId, args)` | `POST /api/orders` |
| `track_order` | `trackOrder(userId, args.order_id)` | `GET /api/orders/:id` |
| `cancel_order` | `cancelOrder(userId, args.order_id, args.reason)` | `POST /api/orders/:id/cancel` |

Additional REST-only endpoints:
- `GET /health`
- `POST /api/auth/signup`, `POST /api/auth/login`, `POST /api/eval/token`
- `GET /api/profile`, `PATCH /api/profile`, `POST /api/addresses`
- `PATCH /api/cart/items/:dishId`, `DELETE /api/cart/items/:dishId`
- `POST /api/orders/confirmations/:id/acknowledge-high-value`
- `POST /api/orders/confirmations/:id/revoke`
- `GET /api/orders`, `POST /api/orders/:id/advance`

---

## 4. Order Confirmation & Security Safeguards

```mermaid
sequenceDiagram
    participant C as Client (UI or MCP)
    participant API as Express / MCP Layer
    participant Svc as commerceService.ts
    participant Store as memoryStore.ts

    C->>API: POST /api/orders/preview (or preview_order)
    API->>Svc: previewOrder(verifiedUserId, args)
    Svc->>Store: Verify open restaurant, same city, diet/allergens, recompute totals & ETA
    Svc->>Store: Revoke prior pending confirmations for cart
    Svc->>Store: Store SHA-256 token_hash (+ high_value_ack_token_hash if > ₹2,000)
    Svc-->>C: Return opaque confirmation_token, expires_at, totals, requires_high_value_ack

    opt total_inr > ₹2,000 (separate explicit step)
        C->>API: POST /api/orders/confirmations/:id/acknowledge-high-value
        API->>Svc: acknowledgeHighValueConfirmation(verifiedUserId, id, ackToken)
        Svc->>Store: Verify user, pending, unexpired, timing-safe SHA-256 match
        Svc->>Store: Record high_value_acknowledged_at
    end

    C->>API: POST /api/orders (or place_order) with confirmation_token
    API->>Svc: placeOrder(verifiedUserId, { confirmation_token })
    Svc->>Store: Verify user, pending, unexpired, cart version, snapshot hash, recomputed total, high-value ack
    Svc->>Store: Atomically mark consumed, insert immutable Order snapshot, mark cart checked_out
    Svc-->>C: 201 Order (status: "placed")
```

### Key Safeguards Verified in Code
1. **No client-supplied `user_id`:** `requireAuth` derives `req.userId` exclusively from verified JWT `sub`; REST schemas use `.strict()`, and MCP tool schemas omit `user_id`.
2. **Cross-user isolation:** Addresses, carts, confirmations, and orders are always checked against `userId`. Cross-user lookups return `404`.
3. **Diet & allergen validation:** Re-checked in `getMenu` (annotation), `addToCart` (`422` + safe alternatives), and `validateAndComputeCart` (`previewOrder` and `placeOrder`).
4. **Closed restaurant & opening-hours gate:** `restaurant.is_open === false` always throws `422 RESTAURANT_CLOSED`. Optional `ENFORCE_OPEN_HOURS=true` enforces `Asia/Kolkata` `open_hours`, including overnight wraparound (`18:00-02:00`) and equal-time 24-hour windows.
5. **Same-city delivery & ETA bounds:** `addToCart` and `validateAndComputeCart` enforce `isSameCity(restaurant.city, address.city)` (`422 CROSS_CITY_DELIVERY_NOT_SUPPORTED`). Haversine distance (`22 km/h`, min `5 min`) rejects distances `> 40 km` and applies a documented deterministic fallback (`5 km` / `20 min` travel, `15 min` prep) if coordinates are invalid or `(0, 0)`.
6. **Single-use, cart-bound, expiring confirmations:** Opaque 32-byte tokens stored only as SHA-256 hex digests, checked with `crypto.timingSafeEqual`, bound to `cart.version` and canonical `cart_snapshot_hash` (sorted `dish_id`, `quantity`, `unit_price_inr`, `restaurant_id`, `address_id`), default TTL `300s` (range `30`–`900s`). Editing cart items or profile revokes pending confirmations.
7. **High-value approval (`> ₹2,000`):** Computed strictly from recomputed `total_inr`. Requires a distinct `high_value_ack_token` recorded via REST before `placeOrder` succeeds; `place_order` accepts no override boolean.
8. **Prompt-injection defense:** Restaurant `description` text is never read by authorization, availability, address, or confirmation logic. All restaurants carry `description_trust: "untrusted"`, and 8 known injection patterns in `twiggy_genie_v1` (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`) are marked `is_content_flagged: true`.

---

## 5. Data Model & Order Lifecycle

### In-Memory Domain Entities (`backend/src/types.ts`)
- **Catalog (immutable at runtime):** `Restaurant` (dataset ID `R001`–`R120`, `description_trust`, `is_content_flagged`) → 1:25 → `Dish` (dataset ID `D0001`–`D3000`, `veg_type`, `jain_friendly`, `spice_level` `0..5`, `allergens[]`, `price`, `prep_minutes`).
- **User-scoped state:** `User` → 1:1 → `Profile` (`diet`, `allergens[]`, `city`, `budget_inr` default `500`), 1:N → `Address`, 1:N → `Cart` (at most 1 `active` per user, single `restaurant_id`, `version`, `items[]`; restaurant switch marks old cart `abandoned`), 1:N → `OrderConfirmation` (hashed tokens, snapshot hash, totals, ETA, TTL), 1:N → `Order` (immutable `restaurant_name_snapshot`, `delivery_address_snapshot`, and `OrderItemSnapshot[]`).

### Order Lifecycle (`backend/src/utils/rules.ts`)

```mermaid
stateDiagram-v2
    [*] --> placed : "placeOrder (confirmation consumed)"
    placed --> accepted : "advanceOrderStatus"
    accepted --> preparing : "advanceOrderStatus"
    preparing --> out_for_delivery : "advanceOrderStatus"
    out_for_delivery --> delivered : "advanceOrderStatus"
    placed --> cancelled : "cancelOrder"
    accepted --> cancelled : "cancelOrder"
    delivered --> [*]
    cancelled --> [*]
```

- Valid transitions are enforced by `ALLOWED_ORDER_TRANSITIONS` (`canTransitionOrderStatus`).
- `cancelOrder` is blocked (`409 CANNOT_CANCEL`) once an order reaches `preparing`, `out_for_delivery`, `delivered`, or `cancelled`.
- Because `placeOrder` performs all validation and state mutations synchronously with no `await` boundaries on Node's single-threaded event loop, confirmation consumption and order creation execute atomically within the process.

---

## 6. Architecture Trade-Offs & Future Improvements

| Current MVP Choice | Trade-Off / Limitation | Planned Production Improvement |
| --- | --- | --- |
| In-memory `Map` store | Zero infrastructure setup for hackathon demo; all state lost on restart and cannot scale horizontally | Migrate to PostgreSQL 15+ using the Revision 6 schema in [docs/DATABASE_SCHEMA.md](docs/DATABASE_SCHEMA.md) (`NOBYPASSRLS` split function-owner roles, `FORCE ROW LEVEL SECURITY`, composite FKs, triggers, atomic `SECURITY DEFINER` order placement) |
| Ephemeral HS256 secret fallback | Smooth local startup without `.env`; tokens invalidate on restart; no token revocation | Require managed secret / `EdDSA` key pair from secret manager; add session/denylist table for logout & revocation |
| Structured search (substring/filters) | Fast, deterministic, zero API cost; does not parse free-form natural language | Integrate an LLM agent layer connected to `/mcp` with automated eval runner over `data/raw/twiggy_genie_v1/intents.json` |
| `ENFORCE_OPEN_HOURS` off by default | Demo works at any time of day; ignores clock window unless toggled | Enable `app_runtime_config.enforce_open_hours = TRUE` in production (keeping `is_open: false` always blocking) |
| MVP HTTP hardening (`cors()`, no rate limit, optional `EVAL_SECRET`) | Simplifies local dev; unsuitable for public internet exposure | Restrict `CORS_ORIGIN`, add rate limiting on auth/eval endpoints, disable `/api/eval/token` in production, and require `X-Eval-Secret` in staging |
| REST-only demo UI (auto eval session) | Fastest path to full end-to-end demo | Add login/signup and address management screens, plus explicit browser E2E and Playwright tests |
| Single-process synchronous atomicity | Safe inside one Node.js process; does not span multiple replicas | Enforce row-level locking (`SELECT ... FOR UPDATE`) and `UNIQUE (confirmation_id)` in PostgreSQL |
