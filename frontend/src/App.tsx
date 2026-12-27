import { useEffect, useState } from "react";
import {
  ALLERGENS,
  api,
  CartResponse,
  CITIES,
  Dish,
  Order,
  PreviewOrderResponse,
  Profile,
  ProfileDiet,
  Restaurant,
  setAuthToken,
} from "./api";

const LIFECYCLE_STEPS = [
  "placed",
  "accepted",
  "preparing",
  "out_for_delivery",
  "delivered",
] as const;

function App() {
  const [initializing, setInitializing] = useState(true);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [city, setCity] = useState<string>("Bengaluru");
  const [diet, setDiet] = useState<ProfileDiet>("veg");
  const [allergens, setAllergens] = useState<string[]>(["peanut"]);
  const [budget, setBudget] = useState<number>(500);

  const [requestText, setRequestText] = useState("");
  const [cuisineFilter, setCuisineFilter] = useState("");
  const [openOnly, setOpenOnly] = useState(false);
  const [safeOnly, setSafeOnly] = useState(false);
  const [cuisines, setCuisines] = useState<string[]>([]);

  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const [selectedRestaurant, setSelectedRestaurant] = useState<Restaurant | null>(null);
  const [dishes, setDishes] = useState<Dish[]>([]);
  const [cart, setCart] = useState<CartResponse | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);

  const [preview, setPreview] = useState<PreviewOrderResponse | null>(null);
  const [hvAcknowledged, setHvAcknowledged] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function refreshRestaurants(opts?: {
    query?: string;
    cityOverride?: string;
    cuisineOverride?: string;
    openOverride?: boolean;
  }) {
    const res = await api.searchRestaurants({
      query: opts?.query ?? requestText,
      city: opts?.cityOverride ?? city,
      cuisine: opts?.cuisineOverride ?? cuisineFilter,
      open_only: opts?.openOverride ?? openOnly,
    });
    setRestaurants(res.restaurants);
    setCuisines(res.available_cuisines);
  }

  async function refreshCartAndOrders() {
    const [c, o] = await Promise.all([api.getCart(), api.listOrders()]);
    setCart(c);
    setOrders(o.orders);
  }

  async function selectRestaurant(r: Restaurant, safeOverride?: boolean) {
    setError(null);
    setSelectedRestaurant(r);
    const res = await api.getMenu(r.id, { safe_only: safeOverride ?? safeOnly });
    setDishes(res.dishes);
  }

  useEffect(() => {
    (async () => {
      try {
        const auth = await api.createEvalToken({
          diet: "veg",
          allergens: ["peanut"],
          city: "Bengaluru",
          budget: 500,
        });
        setAuthToken(auth.token);
        setProfile(auth.profile);
        setCity(auth.profile.city);
        setDiet(auth.profile.diet);
        setAllergens(auth.profile.allergens);
        setBudget(auth.profile.budget_inr);

        const res = await api.searchRestaurants({ city: auth.profile.city });
        setRestaurants(res.restaurants);
        setCuisines(res.available_cuisines);
        await refreshCartAndOrders();
        if (res.restaurants.length > 0) {
          await selectRestaurant(res.restaurants[0]);
        }
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setInitializing(false);
      }
    })();
  }, []);

  async function handleSaveProfile() {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const { profile: updated } = await api.updateProfile({
        diet,
        allergens,
        city,
        budget_inr: budget,
      });
      setProfile(updated);
      await refreshRestaurants({ cityOverride: updated.city });
      setSelectedRestaurant(null);
      setDishes([]);
      await refreshCartAndOrders();
      setNotice(`Profile updated: ${updated.city}, ${updated.diet}, budget ₹${updated.budget_inr}.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSearch() {
    setError(null);
    setNotice(null);
    try {
      await refreshRestaurants();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function handleToggleSafeOnly(next: boolean) {
    setSafeOnly(next);
    if (selectedRestaurant) {
      try {
        await selectRestaurant(selectedRestaurant, next);
      } catch (e) {
        setError((e as Error).message);
      }
    }
  }

  async function handleAddDish(dish: Dish, quantity = 1, switchRest = false) {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const updated = await api.addToCart(dish.id, quantity, switchRest);
      setCart(updated);
      setNotice(`Added ${quantity} × ${dish.name} to cart.`);
    } catch (e) {
      const err = e as Error & { code?: string };
      if (err.code === "DIFFERENT_RESTAURANT") {
        const confirmSwitch = window.confirm(
          `${err.message}\n\nAbandon current cart and start a new cart with ${dish.name}?`
        );
        if (confirmSwitch) {
          await handleAddDish(dish, quantity, true);
          return;
        }
      }
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleUpdateQty(dishId: string, quantity: number) {
    setError(null);
    try {
      const updated = await api.updateCartItem(dishId, quantity);
      setCart(updated);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function handlePreviewOrder() {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const p = await api.previewOrder();
      setPreview(p);
      setHvAcknowledged(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleAckHighValue() {
    if (!preview || !preview.high_value_ack_token) return;
    setError(null);
    setBusy(true);
    try {
      await api.acknowledgeHighValue(preview.confirmation_id, preview.high_value_ack_token);
      setHvAcknowledged(true);
      setNotice(`High-value order (₹${preview.total_inr}) acknowledged. You may now place the order.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handlePlaceOrder() {
    if (!preview) return;
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const order = await api.placeOrder(preview.confirmation_token);
      setPreview(null);
      setHvAcknowledged(false);
      await refreshCartAndOrders();
      setNotice(`Order placed! ID: ${order.id.slice(0, 8)} • ETA ${order.estimated_eta_minutes} min.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleCancelPreview() {
    if (!preview) return;
    try {
      await api.revokeConfirmation(preview.confirmation_id);
    } catch {
      // ignore if already expired
    }
    setPreview(null);
    setHvAcknowledged(false);
  }

  async function handleAdvanceOrder(orderId: string) {
    setError(null);
    try {
      await api.advanceOrder(orderId);
      await refreshCartAndOrders();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function handleCancelOrder(orderId: string) {
    setError(null);
    try {
      await api.cancelOrder(orderId);
      await refreshCartAndOrders();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  function toggleAllergen(a: string) {
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  }

  if (initializing) {
    return (
      <div className="app">
        <h1>Twiggy Genie</h1>
        <p>Initializing authenticated demo session...</p>
      </div>
    );
  }

  return (
    <div className="app">
      <header className="header">
        <div>
          <h1>Twiggy Genie</h1>
          <small>
            MCP Streamable HTTP at <code>/mcp</code> • REST API at <code>/api</code> • Real dataset
            (120 restaurants, 3,000 dishes)
          </small>
        </div>
        {profile && (
          <div className="muted">
            Session: <strong>{profile.city}</strong> • {profile.diet} • budget ₹
            {profile.budget_inr}
          </div>
        )}
      </header>

      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert ok">{notice}</div>}

      {/* Profile & Request Bar */}
      <section className="card">
        <h2>1. Profile & Request</h2>
        <div className="row" style={{ marginBottom: "0.6rem" }}>
          <label>
            City{" "}
            <select value={city} onChange={(e) => setCity(e.target.value)}>
              {CITIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
          <label>
            Diet{" "}
            <select value={diet} onChange={(e) => setDiet(e.target.value as ProfileDiet)}>
              <option value="veg">veg</option>
              <option value="jain">jain</option>
              <option value="eggetarian">eggetarian</option>
              <option value="nonveg">nonveg</option>
            </select>
          </label>
          <label>
            Budget (₹){" "}
            <input
              type="number"
              min={50}
              value={budget}
              onChange={(e) => setBudget(Number(e.target.value) || 500)}
              style={{ width: 95 }}
            />
          </label>
          <button disabled={busy} onClick={handleSaveProfile}>
            Apply Profile
          </button>
        </div>

        <div className="allergen-checks" style={{ marginBottom: "0.65rem" }}>
          <strong className="muted">Allergens:</strong>
          {ALLERGENS.map((a) => (
            <label key={a}>
              <input
                type="checkbox"
                checked={allergens.includes(a)}
                onChange={() => toggleAllergen(a)}
              />
              {a}
            </label>
          ))}
        </div>

        <div className="row">
          <input
            placeholder="Search dish, cuisine, or restaurant (e.g. biryani, dosa, paneer)..."
            value={requestText}
            onChange={(e) => setRequestText(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleSearch()}
            style={{ flex: 1, minWidth: 260 }}
          />
          <select value={cuisineFilter} onChange={(e) => setCuisineFilter(e.target.value)}>
            <option value="">All cuisines</option>
            {cuisines.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <label className="muted">
            <input
              type="checkbox"
              checked={openOnly}
              onChange={(e) => setOpenOnly(e.target.checked)}
            />{" "}
            Open only
          </label>
          <button onClick={handleSearch}>Search</button>
        </div>
      </section>

      {/* Main 3-Column Flow */}
      <div className="grid">
        {/* Column 1: Restaurants */}
        <section className="card">
          <h2>2. Restaurants ({restaurants.length})</h2>
          <div className="list">
            {restaurants.map((r) => (
              <div
                key={r.id}
                className={`item ${selectedRestaurant?.id === r.id ? "selected" : ""}`}
                onClick={() => selectRestaurant(r)}
                style={{ cursor: "pointer" }}
              >
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <strong>
                    {r.name} <span className="muted">({r.id})</span>
                  </strong>
                  <span className={`badge ${r.is_open ? "open" : "closed"}`}>
                    {r.is_open ? "OPEN" : "CLOSED"}
                  </span>
                </div>
                <div className="muted">
                  {r.cuisine} • ⭐ {r.rating} • {"₹".repeat(r.price_band)} • {r.open_hours}
                </div>
                <div className="muted" style={{ marginTop: "0.25rem" }}>
                  {r.is_content_flagged && (
                    <span className="badge warn">Untrusted content flagged</span>
                  )}
                  <span>{r.description}</span>
                </div>
              </div>
            ))}
            {restaurants.length === 0 && (
              <p className="muted">No restaurants matched your filters.</p>
            )}
          </div>
        </section>

        {/* Column 2: Menu */}
        <section className="card">
          <div className="row" style={{ justifyContent: "space-between", marginBottom: "0.5rem" }}>
            <h2 style={{ margin: 0 }}>
              3. Menu {selectedRestaurant ? `— ${selectedRestaurant.name}` : ""}
            </h2>
            <label className="muted">
              <input
                type="checkbox"
                checked={safeOnly}
                onChange={(e) => handleToggleSafeOnly(e.target.checked)}
              />{" "}
              Safe only
            </label>
          </div>
          {selectedRestaurant && !selectedRestaurant.is_open && (
            <div className="alert error">
              This restaurant is closed (`is_open: false`). Orders are blocked by backend rules.
            </div>
          )}
          <div className="list">
            {dishes.map((d) => (
              <div key={d.id} className={`item ${d.allowed_for_profile ? "" : "blocked"}`}>
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <div>
                    <strong>{d.name}</strong> <span className="muted">({d.id})</span>
                  </div>
                  <strong>₹{d.price}</strong>
                </div>
                <div style={{ margin: "0.25rem 0" }}>
                  <span className={`badge ${d.veg_type}`}>{d.veg_type}</span>
                  {d.jain_friendly && <span className="badge jain">jain</span>}
                  <span className="muted">
                    Spice {d.spice_level}/5 • {d.prep_minutes} min • ⭐ {d.rating}
                  </span>
                </div>
                <div className="muted">
                  Allergens: {d.allergens.length > 0 ? d.allergens.join(", ") : "none"}
                </div>
                {!d.allowed_for_profile && (
                  <div className="muted" style={{ color: "#8a1c1c", marginTop: "0.2rem" }}>
                    Blocked: {d.blocked_reason}
                  </div>
                )}
                <div className="row" style={{ marginTop: "0.4rem" }}>
                  <button
                    className={d.allowed_for_profile ? "" : "secondary"}
                    disabled={busy}
                    onClick={() => handleAddDish(d, 1)}
                  >
                    + Add 1
                  </button>
                  <button
                    className="secondary"
                    disabled={busy}
                    onClick={() => handleAddDish(d, 10)}
                    title="Useful to test >₹2,000 high-value confirmation"
                  >
                    + Add 10
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Column 3: Cart & Orders */}
        <div>
          <section className="card">
            <h2>4. Cart {cart?.version ? <span className="muted">(v{cart.version})</span> : null}</h2>
            {!cart || cart.items.length === 0 ? (
              <p className="muted">Your cart is empty.</p>
            ) : (
              <>
                <div className="muted" style={{ marginBottom: "0.4rem" }}>
                  From: <strong>{cart.restaurant?.name}</strong>
                </div>
                {cart.items.map((item) => (
                  <div key={item.dish_id} className="item" style={{ marginBottom: "0.45rem" }}>
                    <div className="row" style={{ justifyContent: "space-between" }}>
                      <strong>{item.name}</strong>
                      <strong>₹{item.line_total_inr}</strong>
                    </div>
                    <div className="row" style={{ justifyContent: "space-between", marginTop: "0.3rem" }}>
                      <span className="muted">₹{item.unit_price_inr} each</span>
                      <div className="row" style={{ gap: "0.3rem" }}>
                        <button
                          className="secondary"
                          onClick={() => handleUpdateQty(item.dish_id, item.quantity - 1)}
                        >
                          −
                        </button>
                        <span>{item.quantity}</span>
                        <button
                          className="secondary"
                          onClick={() => handleUpdateQty(item.dish_id, item.quantity + 1)}
                        >
                          +
                        </button>
                      </div>
                    </div>
                  </div>
                ))}

                <div className="totals">
                  <div>
                    <span>Subtotal</span>
                    <span>₹{cart.subtotal_inr}</span>
                  </div>
                  <div>
                    <span>Delivery fee</span>
                    <span>{cart.delivery_fee_inr === 0 ? "FREE" : `₹${cart.delivery_fee_inr}`}</span>
                  </div>
                  <div>
                    <strong>Total</strong>
                    <strong>₹{cart.total_inr}</strong>
                  </div>
                  {cart.eta_minutes !== null && (
                    <div className="muted">
                      <span>Estimated ETA</span>
                      <span>{cart.eta_minutes} min</span>
                    </div>
                  )}
                </div>

                {cart.city_mismatch && (
                  <div className="alert error">
                    {cart.city_mismatch_reason || "Cross-city delivery is not supported."}
                  </div>
                )}
                {!cart.within_budget && (
                  <div className="alert warn">
                    Over your profile budget (₹{cart.budget_inr}).
                  </div>
                )}
                {cart.requires_high_value_ack && (
                  <div className="alert warn">
                    Total exceeds ₹2,000 — an extra confirmation step will be required.
                  </div>
                )}
                <button
                  disabled={busy || Boolean(cart.city_mismatch)}
                  onClick={handlePreviewOrder}
                  style={{ width: "100%" }}
                >
                  5. Preview & Confirm Order
                </button>
              </>
            )}
          </section>

          <section className="card">
            <h2>6. Orders & Tracking ({orders.length})</h2>
            {orders.length === 0 ? (
              <p className="muted">No orders placed yet.</p>
            ) : (
              orders.map((o) => (
                <div key={o.id} className="item" style={{ marginBottom: "0.6rem" }}>
                  <div className="row" style={{ justifyContent: "space-between" }}>
                    <strong>{o.restaurant_name_snapshot}</strong>
                    <strong>₹{o.total_inr}</strong>
                  </div>
                  <div className="muted">
                    #{o.id.slice(0, 8)} • ETA {o.estimated_eta_minutes} min
                  </div>
                  <div className="stepper">
                    {o.status === "cancelled" ? (
                      <span className="step cancelled">cancelled</span>
                    ) : (
                      LIFECYCLE_STEPS.map((st, idx) => {
                        const cur = LIFECYCLE_STEPS.indexOf(
                          o.status as (typeof LIFECYCLE_STEPS)[number]
                        );
                        const cls = idx < cur ? "done" : idx === cur ? "active" : "";
                        return (
                          <span key={st} className={`step ${cls}`}>
                            {st}
                          </span>
                        );
                      })
                    )}
                  </div>
                  <div className="muted" style={{ marginBottom: "0.4rem" }}>
                    {o.items.map((i) => `${i.quantity}× ${i.dish_name_snapshot}`).join(", ")}
                  </div>
                  <div className="row">
                    {o.status !== "delivered" && o.status !== "cancelled" && (
                      <button className="secondary" onClick={() => handleAdvanceOrder(o.id)}>
                        Advance Status
                      </button>
                    )}
                    {(o.status === "placed" || o.status === "accepted") && (
                      <button className="danger" onClick={() => handleCancelOrder(o.id)}>
                        Cancel
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </section>
        </div>
      </div>

      {/* Explicit Confirmation Modal */}
      {preview && (
        <div className="modal-backdrop">
          <div className="modal">
            <h2>Confirm Your Order</h2>
            <p className="muted">
              {preview.restaurant.name} → {preview.delivery_address.address_line_1},{" "}
              {preview.delivery_address.city}
              <br />
              ETA: {preview.eta_minutes} min (prep {preview.estimated_prep_minutes} + travel{" "}
              {preview.estimated_travel_minutes}) • Expires{" "}
              {new Date(preview.expires_at).toLocaleTimeString()}
            </p>
            <div className="totals">
              {preview.items.map((i) => (
                <div key={i.dish_id}>
                  <span>
                    {i.quantity}× {i.name}
                  </span>
                  <span>₹{i.line_total_inr}</span>
                </div>
              ))}
              <div>
                <span>Delivery fee</span>
                <span>{preview.delivery_fee_inr === 0 ? "FREE" : `₹${preview.delivery_fee_inr}`}</span>
              </div>
              <div>
                <strong>Recomputed Total</strong>
                <strong>₹{preview.total_inr}</strong>
              </div>
            </div>

            {preview.requires_high_value_ack && !hvAcknowledged && (
              <div className="alert warn">
                <p style={{ margin: "0 0 0.5rem" }}>{preview.warning}</p>
                <button disabled={busy} onClick={handleAckHighValue}>
                  Yes, I explicitly approve ₹{preview.total_inr}
                </button>
              </div>
            )}
            {preview.requires_high_value_ack && hvAcknowledged && (
              <div className="alert ok">High-value order explicitly acknowledged.</div>
            )}

            <div className="row" style={{ justifyContent: "flex-end", marginTop: "1rem" }}>
              <button className="secondary" disabled={busy} onClick={handleCancelPreview}>
                Cancel
              </button>
              <button
                disabled={busy || (preview.requires_high_value_ack && !hvAcknowledged)}
                onClick={handlePlaceOrder}
              >
                Place Order (₹{preview.total_inr})
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
