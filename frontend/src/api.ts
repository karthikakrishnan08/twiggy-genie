export type ProfileDiet = "veg" | "jain" | "eggetarian" | "nonveg";

export const ALLERGENS = [
  "dairy",
  "egg",
  "gluten",
  "peanut",
  "shellfish",
  "soy",
  "tree_nut",
] as const;

export const CITIES = [
  "Bengaluru",
  "Chennai",
  "Delhi",
  "Hyderabad",
  "Mumbai",
  "Pune",
] as const;

export interface Profile {
  user_id: string;
  diet: ProfileDiet;
  allergens: string[];
  city: string;
  budget_inr: number;
}

export interface Restaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  description_trust: "untrusted";
  is_content_flagged: boolean;
  rating: number;
  open_hours: string;
  is_open: boolean;
  within_open_hours_now: boolean;
  price_band: number;
}

export interface Dish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
  allowed_for_profile: boolean;
  blocked_reason: string | null;
}

export interface CartResponse {
  cart_id: string | null;
  version: number;
  restaurant: Restaurant | null;
  items: Array<{
    dish_id: string;
    name: string;
    veg_type: string;
    jain_friendly: boolean;
    spice_level: number;
    allergens: string[];
    unit_price_inr: number;
    quantity: number;
    line_total_inr: number;
    allowed_for_profile: boolean;
    blocked_reason: string | null;
  }>;
  subtotal_inr: number;
  delivery_fee_inr: number;
  total_inr: number;
  eta_minutes: number | null;
  city_mismatch?: boolean;
  city_mismatch_reason?: string | null;
  budget_inr: number;
  within_budget: boolean;
  requires_high_value_ack: boolean;
}

export interface PreviewOrderResponse {
  confirmation_id: string;
  confirmation_token: string;
  expires_at: string;
  restaurant: Restaurant;
  delivery_address: {
    id: string;
    label: string;
    address_line_1: string;
    city: string;
  };
  items: Array<{
    dish_id: string;
    name: string;
    unit_price_inr: number;
    quantity: number;
    line_total_inr: number;
  }>;
  subtotal_inr: number;
  delivery_fee_inr: number;
  total_inr: number;
  estimated_prep_minutes: number;
  estimated_travel_minutes: number;
  eta_minutes: number;
  budget_inr: number;
  within_budget: boolean;
  requires_high_value_ack: boolean;
  high_value_threshold_inr: number;
  high_value_ack_token: string | null;
  warning?: string;
}

export interface Order {
  id: string;
  restaurant_id: string;
  restaurant_name_snapshot: string;
  delivery_address_snapshot: {
    label: string;
    address_line_1: string;
    city: string;
  };
  status:
    | "placed"
    | "accepted"
    | "preparing"
    | "out_for_delivery"
    | "delivered"
    | "cancelled";
  subtotal_inr: number;
  delivery_fee_inr: number;
  total_inr: number;
  estimated_prep_minutes: number;
  estimated_travel_minutes: number;
  estimated_eta_minutes: number;
  items: Array<{
    dish_id: string;
    dish_name_snapshot: string;
    unit_price_inr: number;
    quantity: number;
    line_total_inr: number;
  }>;
  cancellation_reason: string | null;
  placed_at: string;
  updated_at: string;
}

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/+$/, "");

let authToken: string | null = null;

export function setAuthToken(token: string | null) {
  authToken = token;
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  }
  const url = `${API_BASE_URL}${path}`;
  const res = await fetch(url, { ...init, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || data.message || `Request failed (${res.status})`) as Error & {
      code?: string;
      status?: number;
      details?: unknown;
    };
    err.code = data.code;
    err.status = res.status;
    err.details = data.details;
    throw err;
  }
  return data as T;
}

export const api = {
  createEvalToken: (input: {
    diet: ProfileDiet;
    allergens: string[];
    city: string;
    budget: number;
  }) =>
    apiFetch<{ token: string; profile: Profile }>("/api/eval/token", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  updateProfile: (patch: Partial<Pick<Profile, "diet" | "allergens" | "city" | "budget_inr">>) =>
    apiFetch<{ profile: Profile }>("/api/profile", {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  searchRestaurants: (params: {
    query?: string;
    city?: string;
    cuisine?: string;
    open_only?: boolean;
  }) => {
    const qs = new URLSearchParams();
    if (params.query) qs.set("query", params.query);
    if (params.city) qs.set("city", params.city);
    if (params.cuisine) qs.set("cuisine", params.cuisine);
    if (params.open_only) qs.set("open_only", "true");
    return apiFetch<{
      city: string;
      total: number;
      restaurants: Restaurant[];
      available_cuisines: string[];
    }>(`/api/restaurants?${qs.toString()}`);
  },

  getMenu: (restaurantId: string, params?: { safe_only?: boolean; max_price?: number }) => {
    const qs = new URLSearchParams();
    if (params?.safe_only) qs.set("safe_only", "true");
    if (params?.max_price !== undefined) qs.set("max_price", String(params.max_price));
    return apiFetch<{ restaurant: Restaurant; dishes: Dish[] }>(
      `/api/restaurants/${encodeURIComponent(restaurantId)}/menu?${qs.toString()}`
    );
  },

  getCart: () => apiFetch<CartResponse>("/api/cart"),

  addToCart: (dish_id: string, quantity: number, switch_restaurant = false) =>
    apiFetch<CartResponse>("/api/cart/items", {
      method: "POST",
      body: JSON.stringify({ dish_id, quantity, switch_restaurant }),
    }),

  updateCartItem: (dish_id: string, quantity: number) =>
    apiFetch<CartResponse>(`/api/cart/items/${encodeURIComponent(dish_id)}`, {
      method: "PATCH",
      body: JSON.stringify({ quantity }),
    }),

  previewOrder: () =>
    apiFetch<PreviewOrderResponse>("/api/orders/preview", {
      method: "POST",
      body: JSON.stringify({}),
    }),

  acknowledgeHighValue: (confirmation_id: string, high_value_ack_token: string) =>
    apiFetch<{ confirmation_id: string; high_value_acknowledged_at: string }>(
      `/api/orders/confirmations/${encodeURIComponent(confirmation_id)}/acknowledge-high-value`,
      {
        method: "POST",
        body: JSON.stringify({ high_value_ack_token }),
      }
    ),

  revokeConfirmation: (confirmation_id: string) =>
    apiFetch(`/api/orders/confirmations/${encodeURIComponent(confirmation_id)}/revoke`, {
      method: "POST",
    }),

  placeOrder: (confirmation_token: string) =>
    apiFetch<Order>("/api/orders", {
      method: "POST",
      body: JSON.stringify({ confirmation_token }),
    }),

  listOrders: () => apiFetch<{ orders: Order[] }>("/api/orders"),

  advanceOrder: (orderId: string) =>
    apiFetch<Order>(`/api/orders/${encodeURIComponent(orderId)}/advance`, {
      method: "POST",
    }),

  cancelOrder: (orderId: string, reason = "Cancelled by user") =>
    apiFetch<Order>(`/api/orders/${encodeURIComponent(orderId)}/cancel`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    }),
};
