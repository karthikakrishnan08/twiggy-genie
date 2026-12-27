import crypto from "node:crypto";
import { DEFAULT_CITY_COORDS } from "../data/catalog";
import { store } from "../store/memoryStore";
import { Address, Allergen, AppError, Profile, ProfileDiet, User } from "../types";
import { DEFAULT_BUDGET_INR } from "../utils/rules";
import {
  hashPassword,
  isEvalModeEnabled,
  signJwt,
  verifyJwt,
  verifyPassword,
} from "../utils/security";

export interface AuthResult {
  token: string;
  token_type: "Bearer";
  expires_at: string;
  user: {
    id: string;
    email: string;
    display_name: string;
    is_eval: boolean;
  };
  profile: Profile;
  default_address: Address;
}

function createDefaultAddress(userId: string, city: string): Address {
  const coords = DEFAULT_CITY_COORDS[city] ?? { lat: 12.9716, lng: 77.5946 };
  const addr: Address = {
    id: crypto.randomUUID(),
    user_id: userId,
    label: "Home",
    address_line_1: `Central ${city}`,
    city,
    lat: coords.lat,
    lng: coords.lng,
    is_default: true,
    created_at: new Date().toISOString(),
  };
  store.addressesById.set(addr.id, addr);
  return addr;
}

export function signup(input: {
  email: string;
  display_name: string;
  password: string;
  city: string;
  diet?: ProfileDiet;
  allergens?: Allergen[];
  budget_inr?: number;
}): AuthResult {
  const normalizedEmail = input.email.trim().toLowerCase();
  if (store.userIdByEmail.has(normalizedEmail)) {
    throw new AppError(409, "EMAIL_EXISTS", "An account with this email already exists.");
  }

  const now = new Date().toISOString();
  const user: User = {
    id: crypto.randomUUID(),
    email: normalizedEmail,
    display_name: input.display_name.trim(),
    password_hash: hashPassword(input.password),
    is_eval: false,
    is_active: true,
    created_at: now,
  };
  const profile: Profile = {
    user_id: user.id,
    diet: input.diet ?? "nonveg",
    allergens: [...new Set(input.allergens ?? [])],
    city: input.city.trim(),
    budget_inr: input.budget_inr ?? DEFAULT_BUDGET_INR,
    updated_at: now,
  };

  store.usersById.set(user.id, user);
  store.userIdByEmail.set(normalizedEmail, user.id);
  store.profilesByUserId.set(user.id, profile);
  const defaultAddress = createDefaultAddress(user.id, profile.city);
  const { token, expiresAt } = signJwt(user.id, { isEval: false });

  return {
    token,
    token_type: "Bearer",
    expires_at: expiresAt,
    user: {
      id: user.id,
      email: user.email,
      display_name: user.display_name,
      is_eval: user.is_eval,
    },
    profile,
    default_address: defaultAddress,
  };
}

export function login(input: { email: string; password: string }): AuthResult {
  const normalizedEmail = input.email.trim().toLowerCase();
  const userId = store.userIdByEmail.get(normalizedEmail);
  const user = userId ? store.usersById.get(userId) : undefined;

  if (!user || !user.is_active || !verifyPassword(input.password, user.password_hash)) {
    throw new AppError(401, "INVALID_CREDENTIALS", "Invalid credentials.");
  }

  const profile = store.profilesByUserId.get(user.id);
  if (!profile) {
    throw new AppError(500, "PROFILE_MISSING", "User profile is missing.");
  }
  const defaultAddress =
    store.getDefaultAddressForUser(user.id) ?? createDefaultAddress(user.id, profile.city);
  const { token, expiresAt } = signJwt(user.id, { isEval: user.is_eval });

  return {
    token,
    token_type: "Bearer",
    expires_at: expiresAt,
    user: {
      id: user.id,
      email: user.email,
      display_name: user.display_name,
      is_eval: user.is_eval,
    },
    profile,
    default_address: defaultAddress,
  };
}

export function createEvalToken(input: {
  diet: ProfileDiet;
  allergens?: Allergen[];
  city: string;
  budget?: number;
}): AuthResult {
  if (!isEvalModeEnabled()) {
    throw new AppError(403, "EVAL_DISABLED", "Evaluation token endpoint is disabled.");
  }

  const id = crypto.randomUUID();
  const email = `eval-${id}@eval.twiggy-genie.local`;
  const now = new Date().toISOString();
  const user: User = {
    id,
    email,
    display_name: "Eval User",
    password_hash: hashPassword(crypto.randomBytes(24).toString("hex")),
    is_eval: true,
    is_active: true,
    created_at: now,
  };
  const profile: Profile = {
    user_id: user.id,
    diet: input.diet,
    allergens: [...new Set(input.allergens ?? [])],
    city: input.city.trim(),
    budget_inr: input.budget ?? DEFAULT_BUDGET_INR,
    updated_at: now,
  };

  store.usersById.set(user.id, user);
  store.userIdByEmail.set(email, user.id);
  store.profilesByUserId.set(user.id, profile);
  const defaultAddress = createDefaultAddress(user.id, profile.city);
  const { token, expiresAt } = signJwt(user.id, {
    ttlSeconds: Number(process.env.EVAL_TOKEN_TTL_SECONDS) || 3600,
    isEval: true,
  });

  return {
    token,
    token_type: "Bearer",
    expires_at: expiresAt,
    user: {
      id: user.id,
      email: user.email,
      display_name: user.display_name,
      is_eval: true,
    },
    profile,
    default_address: defaultAddress,
  };
}

export function authenticateToken(token: string): { userId: string; user: User } {
  const payload = verifyJwt(token);
  const user = store.usersById.get(payload.sub);
  if (!user || !user.is_active) {
    throw new AppError(401, "UNAUTHORIZED", "User not found or inactive.");
  }
  return { userId: user.id, user };
}
