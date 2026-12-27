import "dotenv/config";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import cors from "cors";
import express, { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { loadCatalog } from "./data/catalog";
import { createMcpServerForUser } from "./mcp/mcpServer";
import {
  authenticateToken,
  createEvalToken,
  login,
  signup,
} from "./services/authService";
import {
  acknowledgeHighValueConfirmation,
  addAddress,
  addToCart,
  advanceOrderStatus,
  cancelOrder,
  getMenu,
  getProfile,
  listOrders,
  placeOrder,
  previewOrder,
  removeCartItem,
  revokePendingConfirmation,
  searchRestaurants,
  trackOrder,
  updateCartItem,
  updateProfile,
  viewCart,
} from "./services/commerceService";
import { ALL_ALLERGENS, AppError, PROFILE_DIETS } from "./types";
import { extractBearerToken } from "./utils/security";

// Fail fast if dataset is missing or invalid
loadCatalog();

const app = express();
const PORT = Number(process.env.PORT) || 4000;
const HOST = "0.0.0.0";

const LOCAL_DEV_ORIGINS = ["http://localhost:5173", "http://127.0.0.1:5173"];
const configuredOrigins = (process.env.CORS_ORIGIN ?? "")
  .split(",")
  .map((o) => o.trim().replace(/\/+$/, ""))
  .filter(Boolean);
const allowedOrigins = new Set(
  configuredOrigins.length > 0
    ? configuredOrigins
    : process.env.NODE_ENV === "production"
      ? []
      : LOCAL_DEV_ORIGINS
);

app.use(
  cors({
    origin(origin, callback) {
      // Allow non-browser requests (no Origin header: curl, server-to-server MCP, health checks)
      if (!origin) {
        callback(null, true);
        return;
      }
      const normalized = origin.trim().replace(/\/+$/, "");
      callback(null, allowedOrigins.has(normalized));
    },
    allowedHeaders: ["Authorization", "Content-Type", "Accept"],
    methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
  })
);
app.use(express.json({ limit: "1mb" }));

interface AuthedRequest extends Request {
  userId?: string;
}

const allergenEnum = z.enum(ALL_ALLERGENS);
const dietEnum = z.enum(PROFILE_DIETS);

function requireAuth(req: AuthedRequest, _res: Response, next: NextFunction) {
  try {
    const token = extractBearerToken(req.headers.authorization);
    const { userId } = authenticateToken(token);
    req.userId = userId;
    next();
  } catch (err) {
    next(err);
  }
}

function handle<T>(fn: (req: AuthedRequest, res: Response) => T | Promise<T>) {
  return async (req: AuthedRequest, res: Response, next: NextFunction) => {
    try {
      await fn(req, res);
    } catch (err) {
      next(err);
    }
  };
}

// ---------------------------------------------------------------------------
// Health check (preserved exact contract)
// ---------------------------------------------------------------------------
app.get("/health", (_req: Request, res: Response) => {
  res.status(200).json({
    status: "ok",
    service: "twiggy-commerce-api",
  });
});

// ---------------------------------------------------------------------------
// Auth & Eval Token
// ---------------------------------------------------------------------------
const signupSchema = z.object({
  email: z.string().email(),
  display_name: z.string().min(1).max(120),
  password: z.string().min(8).max(200),
  city: z.string().min(1).max(64),
  diet: dietEnum.optional(),
  allergens: z.array(allergenEnum).optional(),
  budget_inr: z.number().int().positive().optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1).max(200),
});

const evalTokenSchema = z.object({
  diet: dietEnum,
  allergens: z.array(allergenEnum).optional(),
  city: z.string().min(1).max(64),
  budget: z.number().int().positive().optional(),
});

app.post(
  "/api/auth/signup",
  handle((req, res) => {
    const input = signupSchema.parse(req.body);
    res.status(201).json(signup(input));
  })
);

app.post(
  "/api/auth/login",
  handle((req, res) => {
    const input = loginSchema.parse(req.body);
    res.status(200).json(login(input));
  })
);

app.post(
  "/api/eval/token",
  handle((req, res) => {
    // Optional X-Eval-Secret check when EVAL_SECRET is configured
    const configuredSecret = process.env.EVAL_SECRET;
    if (configuredSecret && req.header("X-Eval-Secret") !== configuredSecret) {
      throw new AppError(403, "INVALID_EVAL_SECRET", "Invalid or missing X-Eval-Secret header.");
    }
    const input = evalTokenSchema.parse(req.body);
    res.status(201).json(createEvalToken(input));
  })
);

// ---------------------------------------------------------------------------
// Authenticated REST Commerce APIs (shared service layer with /mcp)
// ---------------------------------------------------------------------------
app.get(
  "/api/profile",
  requireAuth,
  handle((req, res) => {
    res.json(getProfile(req.userId!));
  })
);

app.patch(
  "/api/profile",
  requireAuth,
  handle((req, res) => {
    const patch = z
      .object({
        diet: dietEnum.optional(),
        allergens: z.array(allergenEnum).optional(),
        city: z.string().min(1).max(64).optional(),
        budget_inr: z.number().int().positive().optional(),
      })
      .strict()
      .parse(req.body);
    res.json({ profile: updateProfile(req.userId!, patch) });
  })
);

app.post(
  "/api/addresses",
  requireAuth,
  handle((req, res) => {
    const input = z
      .object({
        label: z.string().min(1).max(32),
        address_line_1: z.string().min(1).max(240),
        city: z.string().min(1).max(64),
        lat: z.number().min(-90).max(90).optional(),
        lng: z.number().min(-180).max(180).optional(),
        is_default: z.boolean().optional(),
      })
      .strict()
      .parse(req.body);
    res.status(201).json({ address: addAddress(req.userId!, input) });
  })
);

app.get(
  "/api/restaurants",
  requireAuth,
  handle((req, res) => {
    const filters = {
      query: typeof req.query.query === "string" ? req.query.query : undefined,
      city: typeof req.query.city === "string" ? req.query.city : undefined,
      cuisine: typeof req.query.cuisine === "string" ? req.query.cuisine : undefined,
      open_only: req.query.open_only === "true",
      max_price_band:
        typeof req.query.max_price_band === "string"
          ? Number(req.query.max_price_band)
          : undefined,
      min_rating:
        typeof req.query.min_rating === "string" ? Number(req.query.min_rating) : undefined,
      limit: typeof req.query.limit === "string" ? Number(req.query.limit) : undefined,
    };
    res.json(searchRestaurants(req.userId!, filters));
  })
);

app.get(
  "/api/restaurants/:id/menu",
  requireAuth,
  handle((req, res) => {
    const params = {
      restaurant_id: req.params.id,
      query: typeof req.query.query === "string" ? req.query.query : undefined,
      max_price:
        typeof req.query.max_price === "string" ? Number(req.query.max_price) : undefined,
      min_spice:
        typeof req.query.min_spice === "string" ? Number(req.query.min_spice) : undefined,
      max_spice:
        typeof req.query.max_spice === "string" ? Number(req.query.max_spice) : undefined,
      safe_only: req.query.safe_only === "true",
    };
    res.json(getMenu(req.userId!, params));
  })
);

app.get(
  "/api/cart",
  requireAuth,
  handle((req, res) => {
    res.json(viewCart(req.userId!));
  })
);

app.post(
  "/api/cart/items",
  requireAuth,
  handle((req, res) => {
    const input = z
      .object({
        dish_id: z.string().min(1).max(16),
        quantity: z.number().int().min(1).max(50),
        switch_restaurant: z.boolean().optional(),
      })
      .strict()
      .parse(req.body);
    res.status(200).json(addToCart(req.userId!, input));
  })
);

app.patch(
  "/api/cart/items/:dishId",
  requireAuth,
  handle((req, res) => {
    const input = z
      .object({
        quantity: z.number().int().min(0).max(50),
      })
      .strict()
      .parse(req.body);
    res.json(updateCartItem(req.userId!, req.params.dishId, input.quantity));
  })
);

app.delete(
  "/api/cart/items/:dishId",
  requireAuth,
  handle((req, res) => {
    res.json(removeCartItem(req.userId!, req.params.dishId));
  })
);

app.post(
  "/api/orders/preview",
  requireAuth,
  handle((req, res) => {
    const input = z
      .object({
        address_id: z.string().uuid().optional(),
        ttl_seconds: z.number().int().min(30).max(900).optional(),
      })
      .strict()
      .parse(req.body ?? {});
    res.status(201).json(previewOrder(req.userId!, input));
  })
);

app.post(
  "/api/orders/confirmations/:id/acknowledge-high-value",
  requireAuth,
  handle((req, res) => {
    const input = z
      .object({
        high_value_ack_token: z.string().min(16),
      })
      .strict()
      .parse(req.body);
    res.json(
      acknowledgeHighValueConfirmation(req.userId!, {
        confirmation_id: req.params.id,
        high_value_ack_token: input.high_value_ack_token,
      })
    );
  })
);

app.post(
  "/api/orders/confirmations/:id/revoke",
  requireAuth,
  handle((req, res) => {
    res.json(revokePendingConfirmation(req.userId!, req.params.id));
  })
);

app.post(
  "/api/orders",
  requireAuth,
  handle((req, res) => {
    const input = z
      .object({
        confirmation_token: z.string().min(16),
      })
      .strict()
      .parse(req.body);
    res.status(201).json(placeOrder(req.userId!, input));
  })
);

app.get(
  "/api/orders",
  requireAuth,
  handle((req, res) => {
    res.json({ orders: listOrders(req.userId!) });
  })
);

app.get(
  "/api/orders/:id",
  requireAuth,
  handle((req, res) => {
    res.json(trackOrder(req.userId!, req.params.id));
  })
);

app.post(
  "/api/orders/:id/cancel",
  requireAuth,
  handle((req, res) => {
    const input = z
      .object({ reason: z.string().max(240).optional() })
      .strict()
      .parse(req.body ?? {});
    res.json(cancelOrder(req.userId!, req.params.id, input.reason));
  })
);

app.post(
  "/api/orders/:id/advance",
  requireAuth,
  handle((req, res) => {
    res.json(advanceOrderStatus(req.userId!, req.params.id));
  })
);

// ---------------------------------------------------------------------------
// Remote MCP Server (Streamable HTTP, stateless per-request user isolation)
// ---------------------------------------------------------------------------
app.all(
  "/mcp",
  requireAuth,
  handle(async (req, res) => {
    if (req.method !== "POST") {
      res.status(405).json({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Method not allowed. Use POST for stateless MCP." },
        id: null,
      });
      return;
    }

    const mcpServer = createMcpServerForUser(req.userId!);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    res.on("close", () => {
      transport.close().catch(() => {});
      mcpServer.close().catch(() => {});
    });

    await mcpServer.connect(transport);
    await transport.handleRequest(req, res, req.body);
  })
);

// ---------------------------------------------------------------------------
// Error handler
// ---------------------------------------------------------------------------
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof z.ZodError) {
    res.status(400).json({
      error: "Validation failed",
      code: "VALIDATION_ERROR",
      details: err.issues,
    });
    return;
  }
  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
      details: err.details,
    });
    return;
  }
  console.error("Unhandled error:", err);
  res.status(500).json({
    error: "Internal server error",
    code: "INTERNAL_ERROR",
  });
});

app.listen(PORT, HOST, () => {
  const c = loadCatalog();
  console.log(
    `Twiggy Commerce API listening on http://${HOST}:${PORT} (${c.restaurants.length} restaurants, ${c.dishes.length} dishes loaded)`
  );
});
