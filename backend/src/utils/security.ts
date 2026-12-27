import crypto from "node:crypto";
import { AppError } from "../types";

// Ephemeral fallback secret for local MVP demo only (never hardcoded)
const JWT_SECRET =
  process.env.JWT_SECRET && process.env.JWT_SECRET.length >= 32
    ? process.env.JWT_SECRET
    : crypto.randomBytes(32).toString("hex");

const JWT_ISSUER = process.env.JWT_ISSUER || "twiggy-commerce-api";
const JWT_AUDIENCE = process.env.JWT_AUDIENCE || "twiggy-genie-clients";
const DEFAULT_JWT_TTL_SECONDS = Number(process.env.JWT_TTL_SECONDS) || 3600;

export function generateOpaqueToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

export function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

export function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, hashHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return safeEqualHex(derived, hashHex);
}

interface JwtPayload {
  sub: string;
  iss: string;
  aud: string;
  iat: number;
  exp: number;
  jti: string;
  is_eval?: boolean;
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

function base64UrlDecode(input: string): string {
  return Buffer.from(input, "base64url").toString("utf8");
}

export function signJwt(
  userId: string,
  options?: { ttlSeconds?: number; isEval?: boolean }
): { token: string; expiresAt: string } {
  const nowSec = Math.floor(Date.now() / 1000);
  const ttl = options?.ttlSeconds ?? DEFAULT_JWT_TTL_SECONDS;
  const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payloadObj: JwtPayload = {
    sub: userId,
    iss: JWT_ISSUER,
    aud: JWT_AUDIENCE,
    iat: nowSec,
    exp: nowSec + ttl,
    jti: crypto.randomUUID(),
    is_eval: options?.isEval ?? false,
  };
  const payload = base64UrlEncode(JSON.stringify(payloadObj));
  const signingInput = `${header}.${payload}`;
  const sig = crypto
    .createHmac("sha256", JWT_SECRET)
    .update(signingInput, "utf8")
    .digest("base64url");

  return {
    token: `${signingInput}.${sig}`,
    expiresAt: new Date((nowSec + ttl) * 1000).toISOString(),
  };
}

export function verifyJwt(token: string): JwtPayload {
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new AppError(401, "INVALID_TOKEN", "Malformed bearer token.");
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const signingInput = `${headerB64}.${payloadB64}`;
  const expectedSig = crypto
    .createHmac("sha256", JWT_SECRET)
    .update(signingInput, "utf8")
    .digest("base64url");

  if (!safeEqualHex(sigB64, expectedSig)) {
    throw new AppError(401, "INVALID_TOKEN", "Invalid bearer token signature.");
  }

  let header: { alg?: string };
  let payload: JwtPayload;
  try {
    header = JSON.parse(base64UrlDecode(headerB64));
    payload = JSON.parse(base64UrlDecode(payloadB64));
  } catch {
    throw new AppError(401, "INVALID_TOKEN", "Unable to parse bearer token.");
  }

  if (header.alg !== "HS256") {
    throw new AppError(401, "INVALID_TOKEN", "Unsupported token algorithm.");
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (
    !payload.sub ||
    payload.iss !== JWT_ISSUER ||
    payload.aud !== JWT_AUDIENCE ||
    typeof payload.exp !== "number" ||
    payload.exp <= nowSec
  ) {
    throw new AppError(401, "INVALID_TOKEN", "Bearer token expired or invalid claims.");
  }

  return payload;
}

export function extractBearerToken(authHeader?: string): string {
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    throw new AppError(401, "UNAUTHORIZED", "Missing Bearer authorization token.");
  }
  const token = authHeader.slice("Bearer ".length).trim();
  if (!token) {
    throw new AppError(401, "UNAUTHORIZED", "Empty Bearer authorization token.");
  }
  return token;
}

export function isEvalModeEnabled(): boolean {
  return process.env.EVAL_MODE !== "false" && process.env.NODE_ENV !== "production";
}
