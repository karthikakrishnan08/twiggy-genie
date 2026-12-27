export type ProfileDiet = "veg" | "jain" | "eggetarian" | "nonveg";
export type DishVegType = "veg" | "egg" | "nonveg";
export type Allergen =
  | "dairy"
  | "egg"
  | "gluten"
  | "peanut"
  | "shellfish"
  | "soy"
  | "tree_nut";

export const ALL_ALLERGENS: readonly Allergen[] = [
  "dairy",
  "egg",
  "gluten",
  "peanut",
  "shellfish",
  "soy",
  "tree_nut",
] as const;

export const PROFILE_DIETS: readonly ProfileDiet[] = [
  "veg",
  "jain",
  "eggetarian",
  "nonveg",
] as const;

export type OrderStatus =
  | "placed"
  | "accepted"
  | "preparing"
  | "out_for_delivery"
  | "delivered"
  | "cancelled";

export type ConfirmationStatus = "pending" | "consumed" | "expired" | "revoked";
export type CartStatus = "active" | "checked_out" | "abandoned";

export interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface Restaurant extends RawRestaurant {
  description_trust: "untrusted";
  is_content_flagged: boolean;
}

export interface Dish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: DishVegType;
  jain_friendly: boolean;
  spice_level: number; // 0..5 in v1 dataset
  allergens: Allergen[];
  price: number; // INR integer
  prep_minutes: number;
  rating: number;
  is_available: boolean;
}

export interface User {
  id: string;
  email: string;
  display_name: string;
  password_hash: string;
  is_eval: boolean;
  is_active: boolean;
  created_at: string;
}

export interface Profile {
  user_id: string;
  diet: ProfileDiet;
  allergens: Allergen[];
  city: string;
  budget_inr: number;
  updated_at: string;
}

export interface Address {
  id: string;
  user_id: string;
  label: string;
  address_line_1: string;
  city: string;
  lat: number;
  lng: number;
  is_default: boolean;
  created_at: string;
}

export interface CartItem {
  dish_id: string;
  restaurant_id: string;
  quantity: number;
}

export interface Cart {
  id: string;
  user_id: string;
  restaurant_id: string | null;
  status: CartStatus;
  version: number;
  items: CartItem[];
  created_at: string;
  updated_at: string;
}

export interface OrderConfirmation {
  id: string;
  token_hash: string;
  user_id: string;
  cart_id: string;
  restaurant_id: string;
  address_id: string;
  cart_version: number;
  cart_snapshot_hash: string;
  expected_subtotal_inr: number;
  expected_delivery_fee_inr: number;
  expected_total_inr: number;
  estimated_prep_minutes: number;
  estimated_travel_minutes: number;
  estimated_eta_minutes: number;
  requires_high_value_ack: boolean;
  high_value_ack_token_hash: string | null;
  high_value_acknowledged_at: string | null;
  status: ConfirmationStatus;
  expires_at: string;
  consumed_at: string | null;
  created_at: string;
}

export interface OrderItemSnapshot {
  dish_id: string;
  restaurant_id: string;
  dish_name_snapshot: string;
  veg_type_snapshot: DishVegType;
  jain_snapshot: boolean;
  allergens_snapshot: Allergen[];
  unit_price_inr: number;
  quantity: number;
  line_total_inr: number;
}

export interface Order {
  id: string;
  user_id: string;
  restaurant_id: string;
  restaurant_name_snapshot: string;
  address_id: string;
  delivery_address_snapshot: Omit<Address, "user_id" | "created_at">;
  confirmation_id: string;
  status: OrderStatus;
  subtotal_inr: number;
  delivery_fee_inr: number;
  total_inr: number;
  estimated_prep_minutes: number;
  estimated_travel_minutes: number;
  estimated_eta_minutes: number;
  items: OrderItemSnapshot[];
  cancellation_reason: string | null;
  placed_at: string;
  updated_at: string;
}

export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "AppError";
  }
}
