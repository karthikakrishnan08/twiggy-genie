import { Address, AppError, Dish, OrderStatus, Profile, Restaurant } from "../types";
import { sha256Hex } from "./security";

export const HIGH_VALUE_THRESHOLD_INR = 2000;
export const DEFAULT_BUDGET_INR = 500;
export const DEFAULT_CONFIRMATION_TTL_SECONDS = 300; // 5 minutes
export const MAX_CONFIRMATION_TTL_SECONDS = 900; // 15 minutes

// ETA & delivery distance constants (documented intra-city bounds)
export const URBAN_DELIVERY_SPEED_KMH = 22;
export const MIN_TRAVEL_MINUTES = 5;
export const MAX_REALISTIC_DELIVERY_DISTANCE_KM = 40; // valid dataset city diagonals are ~22 km
export const DEFAULT_FALLBACK_DISTANCE_KM = 5;
export const DEFAULT_FALLBACK_TRAVEL_MINUTES = 20;
export const DEFAULT_FALLBACK_PREP_MINUTES = 15;

export function normalizeCity(city: string): string {
  return city.trim().toLowerCase();
}

export function isSameCity(cityA: string, cityB: string): boolean {
  const a = normalizeCity(cityA);
  const b = normalizeCity(cityB);
  return a.length > 0 && b.length > 0 && a === b;
}

export function isValidCoordinatePair(lat: unknown, lng: unknown): boolean {
  return (
    typeof lat === "number" &&
    typeof lng === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180 &&
    !(lat === 0 && lng === 0)
  );
}

// Server-side eval/demo hours policy (never controlled by client requests)
export const ENFORCE_OPEN_HOURS = process.env.ENFORCE_OPEN_HOURS === "true";

export function isDishAllowedForProfile(
  dish: Dish,
  profile: Pick<Profile, "diet" | "allergens">
): { allowed: boolean; reason?: string } {
  if (!dish.is_available) {
    return { allowed: false, reason: "Dish is currently unavailable." };
  }

  if (profile.diet === "jain" && !(dish.jain_friendly && dish.veg_type === "veg")) {
    return { allowed: false, reason: "Dish is not Jain-friendly vegetarian." };
  }
  if (profile.diet === "veg" && dish.veg_type !== "veg") {
    return { allowed: false, reason: `Dish is ${dish.veg_type}, incompatible with veg diet.` };
  }
  if (profile.diet === "eggetarian" && dish.veg_type === "nonveg") {
    return { allowed: false, reason: "Dish is nonveg, incompatible with eggetarian diet." };
  }

  const conflictingAllergens = dish.allergens.filter((a) =>
    profile.allergens.includes(a)
  );
  if (conflictingAllergens.length > 0) {
    return {
      allowed: false,
      reason: `Contains allergen(s): ${conflictingAllergens.join(", ")}.`,
    };
  }

  return { allowed: true };
}

const OPEN_HOURS_RE =
  /^([01][0-9]|2[0-3]):([0-5][0-9])-([01][0-9]|2[0-3]):([0-5][0-9])$/;

export function isWithinOpenHours(
  openHours: string,
  now: Date = new Date()
): boolean {
  const m = OPEN_HOURS_RE.exec(openHours);
  if (!m) {
    throw new Error(`Invalid open_hours format: ${openHours}`);
  }
  const openMin = Number(m[1]) * 60 + Number(m[2]);
  const closeMin = Number(m[3]) * 60 + Number(m[4]);

  // Format current time in Asia/Kolkata (HH:mm)
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0) % 24;
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  const localMin = hour * 60 + minute;

  if (closeMin > openMin) {
    return localMin >= openMin && localMin < closeMin;
  }
  if (closeMin < openMin) {
    // Overnight window, e.g. 18:00-02:00
    return localMin >= openMin || localMin < closeMin;
  }
  // Equal open & close treated as 24-hour open
  return true;
}

export function canRestaurantAcceptOrders(
  restaurant: Restaurant,
  now: Date = new Date()
): { open: boolean; reason?: string } {
  // Hard gate: is_open === false ALWAYS blocks ordering (even in eval/demo mode)
  if (!restaurant.is_open) {
    return { open: false, reason: `${restaurant.name} is currently closed.` };
  }
  if (ENFORCE_OPEN_HOURS && !isWithinOpenHours(restaurant.open_hours, now)) {
    return {
      open: false,
      reason: `${restaurant.name} is outside opening hours (${restaurant.open_hours} IST).`,
    };
  }
  return { open: true };
}

export function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function computeEtaAndFee(
  restaurant: Restaurant,
  address: Pick<Address, "lat" | "lng">,
  dishesWithQty: Array<{ dish: Dish; quantity: number }>
): {
  subtotalInr: number;
  deliveryFeeInr: number;
  totalInr: number;
  prepMinutes: number;
  travelMinutes: number;
  etaMinutes: number;
  distanceKm: number;
  etaSource: "haversine" | "fallback";
} {
  const subtotalInr = dishesWithQty.reduce(
    (sum, item) => sum + item.dish.price * item.quantity,
    0
  );

  const validPrepValues = dishesWithQty
    .map((item) => item.dish.prep_minutes)
    .filter((m) => typeof m === "number" && Number.isFinite(m) && m > 0);
  const prepMinutes =
    validPrepValues.length > 0
      ? Math.ceil(Math.max(...validPrepValues))
      : DEFAULT_FALLBACK_PREP_MINUTES;

  const hasValidCoords =
    isValidCoordinatePair(restaurant.lat, restaurant.lng) &&
    isValidCoordinatePair(address.lat, address.lng);

  let distanceKm: number;
  let travelMinutes: number;
  let etaSource: "haversine" | "fallback";

  if (!hasValidCoords) {
    // Documented deterministic fallback when coordinates are missing/invalid
    distanceKm = DEFAULT_FALLBACK_DISTANCE_KM;
    travelMinutes = DEFAULT_FALLBACK_TRAVEL_MINUTES;
    etaSource = "fallback";
  } else {
    distanceKm = Number(
      haversineKm(restaurant.lat, restaurant.lng, address.lat, address.lng).toFixed(2)
    );
    if (!Number.isFinite(distanceKm) || distanceKm > MAX_REALISTIC_DELIVERY_DISTANCE_KM) {
      throw new AppError(
        422,
        "CROSS_CITY_DELIVERY_NOT_SUPPORTED",
        `Delivery distance (${distanceKm} km) exceeds the maximum intra-city delivery range of ${MAX_REALISTIC_DELIVERY_DISTANCE_KM} km.`,
        {
          distance_km: distanceKm,
          max_distance_km: MAX_REALISTIC_DELIVERY_DISTANCE_KM,
        }
      );
    }
    travelMinutes = Math.max(
      MIN_TRAVEL_MINUTES,
      Math.ceil((distanceKm / URBAN_DELIVERY_SPEED_KMH) * 60)
    );
    etaSource = "haversine";
  }

  const etaMinutes = prepMinutes + travelMinutes;
  // Deterministic MVP delivery fee: ₹29 flat + ₹5/km capped at ₹79 (0 if subtotal >= ₹500)
  const deliveryFeeInr =
    subtotalInr >= 500 ? 0 : Math.min(79, 29 + Math.round(distanceKm * 5));

  return {
    subtotalInr,
    deliveryFeeInr,
    totalInr: subtotalInr + deliveryFeeInr,
    prepMinutes,
    travelMinutes,
    etaMinutes,
    distanceKm,
    etaSource,
  };
}

export function computeCartSnapshotHash(params: {
  restaurantId: string;
  addressId: string;
  items: Array<{ dish_id: string; quantity: number; unit_price_inr: number }>;
}): string {
  const sortedItems = [...params.items].sort((a, b) =>
    a.dish_id.localeCompare(b.dish_id)
  );
  const canonical = JSON.stringify({
    restaurant_id: params.restaurantId,
    address_id: params.addressId,
    items: sortedItems.map((i) => ({
      dish_id: i.dish_id,
      quantity: i.quantity,
      unit_price_inr: i.unit_price_inr,
    })),
  });
  return sha256Hex(canonical);
}

const ALLOWED_ORDER_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  placed: ["accepted", "cancelled"],
  accepted: ["preparing", "cancelled"],
  preparing: ["out_for_delivery"],
  out_for_delivery: ["delivered"],
  delivered: [],
  cancelled: [],
};

export function canTransitionOrderStatus(
  from: OrderStatus,
  to: OrderStatus
): boolean {
  return ALLOWED_ORDER_TRANSITIONS[from].includes(to);
}

export const NEXT_ORDER_STATUS: Partial<Record<OrderStatus, OrderStatus>> = {
  placed: "accepted",
  accepted: "preparing",
  preparing: "out_for_delivery",
  out_for_delivery: "delivered",
};
