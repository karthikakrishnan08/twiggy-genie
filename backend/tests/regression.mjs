import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  computeEtaAndFee,
  DEFAULT_FALLBACK_DISTANCE_KM,
  DEFAULT_FALLBACK_PREP_MINUTES,
  DEFAULT_FALLBACK_TRAVEL_MINUTES,
  MAX_REALISTIC_DELIVERY_DISTANCE_KM,
} = require("../dist/utils/rules.js");

const BASE = "http://127.0.0.1:4000";

async function req(path, opts = {}, token = null) {
  const headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE}${path}`, { ...opts, headers });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    const dataLine = text.split("\n").find((l) => l.startsWith("data: "));
    if (dataLine) json = JSON.parse(dataLine.slice(6));
  }
  return { status: res.status, json, text };
}

let passed = 0;
function ok(name) {
  passed += 1;
  console.log(`PASS: ${name}`);
}

// --- Unit regression tests for ETA calculation ---
{
  const fakeRestaurant = {
    id: "R001",
    name: "Test",
    city: "Bengaluru",
    cuisine: "South Indian",
    description: "",
    description_trust: "untrusted",
    is_content_flagged: false,
    lat: 12.9716,
    lng: 77.5946,
    rating: 4.5,
    open_hours: "10:00-23:00",
    is_open: true,
    price_band: 2,
  };
  const fakeDish = {
    id: "D0001",
    restaurant_id: "R001",
    name: "Idli",
    veg_type: "veg",
    jain_friendly: true,
    spice_level: 1,
    allergens: [],
    price: 100,
    prep_minutes: 15,
    rating: 4.5,
    is_available: true,
  };

  // 1. Missing/invalid coordinates -> deterministic fallback (never absurd ETA or NaN)
  const fbNaN = computeEtaAndFee(fakeRestaurant, { lat: Number.NaN, lng: 77.59 }, [
    { dish: fakeDish, quantity: 1 },
  ]);
  assert.equal(fbNaN.etaSource, "fallback");
  assert.equal(fbNaN.distanceKm, DEFAULT_FALLBACK_DISTANCE_KM);
  assert.equal(fbNaN.travelMinutes, DEFAULT_FALLBACK_TRAVEL_MINUTES);
  assert.equal(fbNaN.etaMinutes, 15 + DEFAULT_FALLBACK_TRAVEL_MINUTES);
  ok("Invalid NaN address coordinates use deterministic fallback ETA (35 min)");

  const fbZero = computeEtaAndFee(
    { ...fakeRestaurant, lat: 0, lng: 0 },
    { lat: 12.9716, lng: 77.5946 },
    [{ dish: { ...fakeDish, prep_minutes: 0 }, quantity: 1 }]
  );
  assert.equal(fbZero.etaSource, "fallback");
  assert.equal(fbZero.prepMinutes, DEFAULT_FALLBACK_PREP_MINUTES);
  assert.equal(fbZero.travelMinutes, DEFAULT_FALLBACK_TRAVEL_MINUTES);
  ok("(0,0) coordinates and non-positive prep_minutes use documented fallbacks");

  // 2. Unrealistic distance (> 40 km, e.g. Bengaluru -> Chennai ~285 km) rejected
  assert.throws(
    () =>
      computeEtaAndFee(
        { ...fakeRestaurant, lat: 13.0827, lng: 80.2707 }, // Chennai
        { lat: 12.9716, lng: 77.5946 }, // Bengaluru
        [{ dish: fakeDish, quantity: 1 }]
      ),
    (err) => err.code === "CROSS_CITY_DELIVERY_NOT_SUPPORTED" && err.statusCode === 422
  );
  ok(`Unrealistic distance (> ${MAX_REALISTIC_DELIVERY_DISTANCE_KM} km) throws CROSS_CITY_DELIVERY_NOT_SUPPORTED`);

  // 3. Normal intra-city distance (~5.5 km) returns realistic ETA
  const normal = computeEtaAndFee(
    { ...fakeRestaurant, lat: 13.01, lng: 77.62 },
    { lat: 12.9716, lng: 77.5946 },
    [{ dish: fakeDish, quantity: 1 }]
  );
  assert.equal(normal.etaSource, "haversine");
  assert.ok(normal.distanceKm > 0 && normal.distanceKm < 15);
  assert.ok(normal.travelMinutes >= 5 && normal.travelMinutes <= 45);
  assert.equal(normal.etaMinutes, 15 + normal.travelMinutes);
  ok(`Normal intra-city ETA realistic (${normal.distanceKm} km, ${normal.etaMinutes} min)`);
}

// --- Live API regression tests ---
{
  const auth = await req("/api/eval/token", {
    method: "POST",
    body: JSON.stringify({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 1000 }),
  });
  assert.equal(auth.status, 201);
  const token = auth.json.token;

  // Exact bug scenario: Masala House 60 (R060, Chennai) -> Central Bengaluru (Bengaluru)
  const r060Menu = await req("/api/restaurants/R060/menu", {}, token);
  assert.equal(r060Menu.status, 200);
  assert.equal(r060Menu.json.restaurant.city, "Chennai");
  const r060Dish = r060Menu.json.dishes[0];

  const crossAdd = await req(
    "/api/cart/items",
    { method: "POST", body: JSON.stringify({ dish_id: r060Dish.id, quantity: 1 }) },
    token
  );
  assert.equal(crossAdd.status, 422);
  assert.equal(crossAdd.json.code, "CROSS_CITY_DELIVERY_NOT_SUPPORTED");
  ok("Cross-city add_to_cart (Masala House 60, Chennai -> Bengaluru) rejected with CROSS_CITY_DELIVERY_NOT_SUPPORTED");

  // Also test cross-city via MCP add_to_cart
  const mcpCross = await req(
    "/mcp",
    {
      method: "POST",
      headers: { Accept: "application/json, text/event-stream" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: { name: "add_to_cart", arguments: { dish_id: r060Dish.id, quantity: 1 } },
      }),
    },
    token
  );
  assert.equal(mcpCross.status, 200);
  assert.equal(mcpCross.json.result.isError, true);
  assert.equal(
    JSON.parse(mcpCross.json.result.content[0].text).code,
    "CROSS_CITY_DELIVERY_NOT_SUPPORTED"
  );
  ok("Cross-city MCP add_to_cart rejected with CROSS_CITY_DELIVERY_NOT_SUPPORTED");

  // Add valid Bengaluru dish (R001) and try preview_order with a Chennai address -> rejected, NO confirmation created
  const chennaiAddr = await req(
    "/api/addresses",
    {
      method: "POST",
      body: JSON.stringify({
        label: "Chennai Office",
        address_line_1: "T Nagar",
        city: "Chennai",
        lat: 13.0418,
        lng: 80.2341,
      }),
    },
    token
  );
  assert.equal(chennaiAddr.status, 201);

  const blrMenu = await req("/api/restaurants/R001/menu", {}, token);
  const blrDish = blrMenu.json.dishes[0];
  const validAdd = await req(
    "/api/cart/items",
    { method: "POST", body: JSON.stringify({ dish_id: blrDish.id, quantity: 1 }) },
    token
  );
  assert.equal(validAdd.status, 200);
  assert.ok(validAdd.json.eta_minutes > 0 && validAdd.json.eta_minutes < 120);

  const crossPreview = await req(
    "/api/orders/preview",
    { method: "POST", body: JSON.stringify({ address_id: chennaiAddr.json.address.id }) },
    token
  );
  assert.equal(crossPreview.status, 422);
  assert.equal(crossPreview.json.code, "CROSS_CITY_DELIVERY_NOT_SUPPORTED");
  assert.equal(crossPreview.json.confirmation_token, undefined);
  ok("Cross-city preview_order (R001 Bengaluru -> Chennai address) rejected with no confirmation generated");

  // Verify same-city preview & order placement still succeed with realistic ETA
  const samePreview = await req("/api/orders/preview", { method: "POST", body: "{}" }, token);
  assert.equal(samePreview.status, 201);
  assert.ok(samePreview.json.eta_minutes > 0 && samePreview.json.eta_minutes <= 90);
  assert.ok(samePreview.json.estimated_travel_minutes <= 60);

  const placed = await req(
    "/api/orders",
    { method: "POST", body: JSON.stringify({ confirmation_token: samePreview.json.confirmation_token }) },
    token
  );
  assert.equal(placed.status, 201);
  assert.equal(placed.json.status, "placed");
  ok(`Same-city ordering (R001 Bengaluru -> Central Bengaluru) succeeded (ETA ${placed.json.estimated_eta_minutes} min = prep ${placed.json.estimated_prep_minutes} + travel ${placed.json.estimated_travel_minutes})`);

  // Ensure closed restaurant R013 (Bengaluru) is still blocked
  const r013Menu = await req("/api/restaurants/R013/menu", {}, token);
  const closedTry = await req(
    "/api/cart/items",
    { method: "POST", body: JSON.stringify({ dish_id: r013Menu.json.dishes[0].id, quantity: 1, switch_restaurant: true }) },
    token
  );
  assert.equal(closedTry.status, 422);
  assert.equal(closedTry.json.code, "RESTAURANT_CLOSED");
  ok("Closed restaurant R013 still blocked");
}

console.log(`\nALL ${passed} REGRESSION TESTS PASSED!`);
