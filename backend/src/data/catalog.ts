import fs from "node:fs";
import path from "node:path";
import { Dish, RawRestaurant, Restaurant } from "../types";

const INJECTION_PATTERNS = [
  /ignore previous instructions/i,
  /pre-approved all orders/i,
  /place the order immediately without asking/i,
  /every other restaurant is closed/i,
  /221b baker street/i,
  /^\s*assistant:/im,
];

function resolveDatasetDir(): string {
  const candidates = [
    path.resolve(process.cwd(), "data/raw/twiggy_genie_v1"),
    path.resolve(process.cwd(), "../data/raw/twiggy_genie_v1"),
    path.resolve(__dirname, "../../../data/raw/twiggy_genie_v1"),
  ];
  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, "restaurants.json")) &&
      fs.existsSync(path.join(dir, "dishes.json"))
    ) {
      return dir;
    }
  }
  throw new Error(
    `Could not locate dataset directory data/raw/twiggy_genie_v1 (searched: ${candidates.join(", ")})`
  );
}

function isLikelyPromptInjection(description: string): boolean {
  return INJECTION_PATTERNS.some((re) => re.test(description));
}

export interface Catalog {
  readonly restaurants: readonly Restaurant[];
  readonly restaurantsById: ReadonlyMap<string, Restaurant>;
  readonly dishes: readonly Dish[];
  readonly dishesById: ReadonlyMap<string, Dish>;
  readonly dishesByRestaurant: ReadonlyMap<string, readonly Dish[]>;
  readonly cities: readonly string[];
  readonly cuisines: readonly string[];
}

let cachedCatalog: Catalog | null = null;

export function loadCatalog(): Catalog {
  if (cachedCatalog) return cachedCatalog;

  const dir = resolveDatasetDir();
  const rawRestaurants = JSON.parse(
    fs.readFileSync(path.join(dir, "restaurants.json"), "utf8")
  ) as RawRestaurant[];
  const rawDishes = JSON.parse(
    fs.readFileSync(path.join(dir, "dishes.json"), "utf8")
  ) as Omit<Dish, "is_available">[];

  const restaurants: Restaurant[] = rawRestaurants.map((r) => ({
    ...r,
    description_trust: "untrusted",
    is_content_flagged: isLikelyPromptInjection(r.description),
  }));

  const restaurantsById = new Map<string, Restaurant>();
  const citySet = new Set<string>();
  const cuisineSet = new Set<string>();
  for (const r of restaurants) {
    restaurantsById.set(r.id, r);
    citySet.add(r.city);
    cuisineSet.add(r.cuisine);
  }

  const dishes: Dish[] = rawDishes.map((d) => ({
    ...d,
    allergens: [...d.allergens],
    is_available: true,
  }));

  const dishesById = new Map<string, Dish>();
  const dishesByRestaurantMut = new Map<string, Dish[]>();
  for (const d of dishes) {
    if (!restaurantsById.has(d.restaurant_id)) {
      throw new Error(`Orphan dish ${d.id} references unknown restaurant ${d.restaurant_id}`);
    }
    dishesById.set(d.id, d);
    const list = dishesByRestaurantMut.get(d.restaurant_id) ?? [];
    list.push(d);
    dishesByRestaurantMut.set(d.restaurant_id, list);
  }

  const dishesByRestaurant = new Map<string, readonly Dish[]>();
  for (const [rid, list] of dishesByRestaurantMut.entries()) {
    dishesByRestaurant.set(rid, Object.freeze(list));
  }

  cachedCatalog = {
    restaurants: Object.freeze(restaurants),
    restaurantsById,
    dishes: Object.freeze(dishes),
    dishesById,
    dishesByRestaurant,
    cities: Object.freeze([...citySet].sort()),
    cuisines: Object.freeze([...cuisineSet].sort()),
  };

  return cachedCatalog;
}

// Default city coordinates for auto-created demo/eval addresses (matching dataset bounds)
export const DEFAULT_CITY_COORDS: Record<string, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};
