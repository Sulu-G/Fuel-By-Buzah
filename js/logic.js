/**
 * Fuel by BuZah — core business logic.
 *
 * Pure functions only (no DOM, no storage) so they can be unit-tested in Node
 * and reused by the browser UI. Loaded as a plain <script> in the browser
 * (exposes `window.FuelLogic`) and via `require()` in Node.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.FuelLogic = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const MACRO_KEYS = ["cal", "protein", "carbs", "fat"];
  const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

  // ---------- Money & numbers ----------

  /** Round to cents without floating-point drift (e.g. 1.005 -> 1.01). */
  function round2(n) {
    return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  }

  function formatMoney(n) {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(round2(n));
  }

  // ---------- Dates (local time, ISO "YYYY-MM-DD" strings) ----------

  function parseDate(str) {
    const [y, m, d] = String(str).split("-").map(Number);
    if (!y || !m || !d) throw new Error(`Invalid date: ${str}`);
    return new Date(y, m - 1, d);
  }

  function toISODate(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function addDays(dateStr, n) {
    const d = parseDate(dateStr);
    d.setDate(d.getDate() + n);
    return toISODate(d);
  }

  /** Monday of the week containing `dateStr` (weeks run Monday → Sunday). */
  function weekStart(dateStr) {
    const d = parseDate(dateStr);
    const daysSinceMonday = (d.getDay() + 6) % 7;
    d.setDate(d.getDate() - daysSinceMonday);
    return toISODate(d);
  }

  /** Key dates for an order week: orders Mon–Thu, shop/prep Saturday, cook & deliver Sunday. */
  function weekSchedule(weekOf) {
    return {
      weekOf,
      ordersOpen: weekOf,
      ordersClose: addDays(weekOf, 3), // Thursday
      lateDay: addDays(weekOf, 4), // Friday
      shopDay: addDays(weekOf, 5), // Saturday
      deliveryDay: addDays(weekOf, 6), // Sunday
    };
  }

  function formatDate(dateStr, opts) {
    return parseDate(dateStr).toLocaleDateString("en-US", opts || { weekday: "short", month: "short", day: "numeric" });
  }

  // ---------- Order window ----------

  /**
   * Decide which delivery week an order placed on `dateStr` belongs to.
   *  - Mon–Thu: open, this week, no fee
   *  - Friday:  late — either a premium fee (settings.lateOrders === "fee")
   *             or rolled to next week (settings.lateOrders === "block")
   *  - Sat–Sun: this week's cutoff has passed, rolls to next week
   */
  function orderWindow(dateStr, settings) {
    const day = parseDate(dateStr).getDay();
    const thisWeek = weekStart(dateStr);
    const nextWeek = addDays(thisWeek, 7);

    if (day >= 1 && day <= 4) {
      return { status: "open", weekOf: thisWeek, lateFee: 0, message: "Orders are open for this Sunday's delivery." };
    }
    if (day === 5) {
      if (settings.lateOrders === "fee") {
        return {
          status: "late",
          weekOf: thisWeek,
          lateFee: round2(settings.lateFee),
          message: `Friday order — a ${formatMoney(settings.lateFee)} late fee applies.`,
        };
      }
      return { status: "closed", weekOf: nextWeek, lateFee: 0, message: "Friday orders aren't accepted — this goes to next week." };
    }
    return { status: "closed", weekOf: nextWeek, lateFee: 0, message: `${DAY_NAMES[day]} — this week is closed, order goes to next week.` };
  }

  // ---------- Pricing ----------

  function indexById(list) {
    const map = new Map();
    for (const item of list || []) map.set(item.id, item);
    return map;
  }

  /**
   * Full price breakdown for one order.
   * Pickup discount is a % off the food subtotal; delivery is a flat fee.
   * Tax applies to food only (after discount), not to delivery or late fees.
   */
  /**
   * Quantity pricing: the more of ONE meal in an order, the less each costs.
   * settings.qtyTiers = [{ minQty: 3, off: 1 }, { minQty: 5, off: 2 }] → $1 off each at 3+, $2 off each at 5+.
   * Meals priced under settings.qtyTierMinPrice (e.g. a $5 add-on) stay full price.
   * Same rule as fuel_private.tier_unit_price in the database.
   */
  function qtyTiers(settings) {
    return ((settings && settings.qtyTiers) || [])
      .map((t) => ({ minQty: Math.round(Number(t.minQty)), off: round2(Number(t.off)) }))
      .filter((t) => t.minQty >= 2 && t.off > 0)
      .sort((a, b) => a.minQty - b.minQty);
  }

  /**
   * Add-ons: meals priced under settings.qtyTierMinPrice (e.g. a $5 parfait). They get no quantity
   * deals and don't count toward the order minimum or free delivery.
   */
  function isAddOn(price, settings) {
    return (Number(price) || 0) < (Number(settings && settings.qtyTierMinPrice) || 0);
  }

  /**
   * Delivery rules from settings (same rules as fuel_private.price_order / place_order):
   *  pickupOnline      false → online orders are delivery only (default true)
   *  minMeals          online orders need at least this many full meals (add-ons don't count); 0 = no minimum
   *  freeDeliveryMeals delivery is free once an order has this many full meals; 0 = never free
   */
  function deliveryRules(settings) {
    const s = settings || {};
    const whole = (v) => Math.max(0, Math.round(Number(v) || 0));
    return { pickupOnline: s.pickupOnline !== false, minMeals: whole(s.minMeals), freeDeliveryMeals: whole(s.freeDeliveryMeals) };
  }

  function tierUnitPrice(price, qty, settings) {
    const p = Number(price) || 0;
    if (isAddOn(p, settings)) return p;
    let off = 0;
    for (const t of qtyTiers(settings)) if (qty >= t.minQty) off = Math.max(off, t.off);
    return round2(Math.max(p - off, 0));
  }

  /** Lowest price per meal any tier reaches ("as low as"), or null if tiers don't apply to this meal. */
  function lowestTierPrice(price, settings) {
    const tiers = qtyTiers(settings);
    if (!tiers.length) return null;
    const low = tierUnitPrice(price, tiers[tiers.length - 1].minQty, settings);
    return low < Number(price) ? low : null;
  }

  // ---------- Meal choices (e.g. Bacon: beef / turkey / none) ----------
  // meal.options = [{ id, label, choices: [{ id, label, price?, macros?, swap? }] }] — only the first group is used.
  // The first choice is the default and matches the meal's own price, macros and ingredients. Others list changes:
  // price (+/- $), macros (+/- per macro), swap { item, to } (swap an ingredient, or to "" to leave it out).
  // Same rules as fuel_private.price_order in the database.

  function mealChoices(meal) {
    const g = meal && Array.isArray(meal.options) ? meal.options[0] : null;
    return g && Array.isArray(g.choices) ? g.choices.filter((c) => c && c.id) : [];
  }

  function optionLabel(meal) {
    const g = meal && Array.isArray(meal.options) ? meal.options[0] : null;
    return (g && g.label) || "Option";
  }

  /** The choice an order item uses: its own if it still exists, else the default. null for meals without choices. */
  function itemChoice(meal, choiceId) {
    const list = mealChoices(meal);
    if (!list.length) return null;
    return list.find((c) => c.id === choiceId) || list[0];
  }

  function itemPrice(meal, choice) {
    return round2((Number(meal.price) || 0) + (Number(choice && choice.price) || 0));
  }

  function itemMacros(meal, choice) {
    const out = {};
    for (const k of MACRO_KEYS) out[k] = Math.max(0, (Number(meal.macros && meal.macros[k]) || 0) + (Number(choice && choice.macros && choice.macros[k]) || 0));
    return out;
  }

  function itemIngredients(meal, choice) {
    const swap = choice && choice.swap;
    return (meal.ingredients || []).flatMap((ing) => {
      if (!swap || String(ing.item).toLowerCase() !== String(swap.item || "").toLowerCase()) return [ing];
      return swap.to ? [{ ...ing, item: swap.to }] : [];
    });
  }

  const itemName = (meal, choice) => (choice ? `${meal.name} (${choice.label})` : meal.name);

  // ---------- Meal choices <-> the manager's form ----------
  // The form shows each choice's FULL price and macros (easier than +/-); the meal stores the differences.
  const CHOICE_ROWS = 5;

  /** A meal's choices as form rows: { label, rows: [{ id, name, price, cal, protein, carbs, fat, swapFrom, swapTo }] }. */
  function choicesToForm(meal) {
    const list = mealChoices(meal);
    const rows = list.map((c) => {
      const m = itemMacros(meal, c);
      return { id: c.id, name: c.label || "", price: itemPrice(meal, c), ...m,
        swapFrom: (c.swap && c.swap.item) || "", swapTo: (c.swap && c.swap.to) || "" };
    });
    while (rows.length < CHOICE_ROWS) rows.push({ id: "", name: "", price: "", cal: "", protein: "", carbs: "", fat: "", swapFrom: "", swapTo: "" });
    return { label: list.length ? optionLabel(meal) : "", rows };
  }

  const slugId = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30) || "choice";

  /**
   * Form rows → meal.options. Rows without a name are skipped. The first named row is the default
   * (the meal exactly as listed). Blank numbers mean "same as the meal". Returns { options, errors }.
   * `oldMeal` keeps existing choice ids when a name is unchanged, so past orders still match.
   */
  function formToOptions(form, meal, oldMeal) {
    const errors = [];
    const label = String((form && form.label) || "").trim();
    const named = ((form && form.rows) || []).map((r) => ({ ...r, name: String(r.name || "").trim() })).filter((r) => r.name);
    if (!named.length) return { options: [], errors };
    if (named.length < 2) errors.push("Choices: add at least two (for example Beef bacon and No bacon), or clear them all.");
    if (!label) errors.push('Choices: give them a name, like "Bacon" or "Rice".');
    const oldIds = new Map(mealChoices(oldMeal).map((c) => [String(c.label).toLowerCase(), c.id]));
    const used = new Set();
    const ingItems = new Set((meal.ingredients || []).map((i) => String(i.item).toLowerCase()));
    const blank = (v) => v === "" || v == null;
    const choices = named.map((r, i) => {
      let id = oldIds.get(r.name.toLowerCase()) || slugId(r.name);
      while (used.has(id)) id = `${id}-${i + 1}`;
      used.add(id);
      const c = { id, label: r.name };
      if (i === 0) return c; // default = the meal as listed
      const price = blank(r.price) ? meal.price : Number(r.price);
      if (!(price > 0)) errors.push(`Choices: "${r.name}" needs a price above $0.`);
      if (round2(price - meal.price)) c.price = round2(price - meal.price);
      const macros = {};
      for (const k of MACRO_KEYS) {
        if (blank(r[k])) continue;
        const v = Number(r[k]);
        if (!(v >= 0)) { errors.push(`Choices: "${r.name}" ${k} must be 0 or more.`); continue; }
        const d = Math.round(v - (Number(meal.macros[k]) || 0));
        if (d) macros[k] = d;
      }
      if (Object.keys(macros).length) c.macros = macros;
      const from = String(r.swapFrom || "").trim().toLowerCase();
      if (from) {
        if (!ingItems.has(from)) errors.push(`Choices: "${r.name}" swaps "${from}", but that isn't in the ingredient list.`);
        c.swap = { item: from, to: String(r.swapTo || "").trim().toLowerCase() };
      }
      return c;
    });
    return { options: [{ id: slugId(label), label, choices }], errors };
  }

  function orderTotals(order, menuById, settings) {
    // Quantity deals count every choice of a meal together (2 beef + 1 turkey bagels = 3 bagels).
    const mealQty = new Map();
    for (const it of order.items) mealQty.set(it.mealId, (mealQty.get(it.mealId) || 0) + (Number(it.qty) || 0));
    const lines = order.items
      .map((it) => {
        const meal = menuById.get(it.mealId);
        if (!meal) return null;
        const choice = itemChoice(meal, it.choice);
        const price = itemPrice(meal, choice);
        const addOn = isAddOn(meal.price, settings);
        const unitPrice = addOn ? price : round2(Math.max(tierUnitPrice(meal.price, mealQty.get(it.mealId), settings) + (price - meal.price), 0));
        return {
          mealId: meal.id, choice: choice ? choice.id : null, name: itemName(meal, choice), qty: it.qty, basePrice: price, unitPrice, addOn,
          lineTotal: round2(unitPrice * it.qty), lineSavings: round2((price - unitPrice) * it.qty),
        };
      })
      .filter(Boolean);

    const qtySavings = round2(lines.reduce((s, l) => s + l.lineSavings, 0));
    const subtotal = round2(lines.reduce((s, l) => s + l.lineTotal, 0));
    const pickupDiscount = order.fulfillment === "pickup" ? round2((subtotal * (settings.pickupDiscountPct || 0)) / 100) : 0;
    const taxable = round2(subtotal - pickupDiscount);
    const tax = round2((taxable * (settings.taxRatePct || 0)) / 100);
    const mealCount = lines.reduce((s, l) => s + l.qty, 0);
    const fullMeals = lines.reduce((s, l) => s + (l.addOn ? 0 : l.qty), 0);
    const rules = deliveryRules(settings);
    const freeDelivery = order.fulfillment === "delivery" && rules.freeDeliveryMeals > 0 && fullMeals >= rules.freeDeliveryMeals;
    const deliveryFee = order.fulfillment === "delivery" && !freeDelivery ? round2(settings.deliveryFee || 0) : 0;
    const lateFee = round2(order.lateFee || 0);
    const total = round2(taxable + tax + deliveryFee + lateFee);

    return { lines, mealCount, fullMeals, subtotal, qtySavings, pickupDiscount, tax, deliveryFee, freeDelivery, lateFee, total };
  }

  // ---------- Macros ----------

  function emptyMacros() {
    return { cal: 0, protein: 0, carbs: 0, fat: 0 };
  }

  function orderMacros(order, menuById) {
    const totals = emptyMacros();
    for (const it of order.items) {
      const meal = menuById.get(it.mealId);
      if (!meal) continue;
      const m = itemMacros(meal, itemChoice(meal, it.choice));
      for (const k of MACRO_KEYS) totals[k] += m[k] * it.qty;
    }
    return totals;
  }

  function sumMacros(list) {
    const totals = emptyMacros();
    for (const m of list) for (const k of MACRO_KEYS) totals[k] += m[k] || 0;
    return totals;
  }

  /**
   * Compare a customer's meal-prep macros to their daily targets over `days`.
   * Returns per-macro { actual, target, pct } — pct is how much of the target
   * the prepped meals cover (not capped, so >100% shows overshoot).
   */
  function macroProgress(actual, dailyTargets, days) {
    const out = {};
    for (const k of MACRO_KEYS) {
      const target = (dailyTargets && dailyTargets[k] ? dailyTargets[k] : 0) * days;
      out[k] = { actual: Math.round(actual[k]), target, pct: target > 0 ? Math.round((actual[k] / target) * 100) : null };
    }
    return out;
  }

  // ---------- Kitchen: shopping list & prep counts ----------

  const UNIT_ALIASES = {
    lbs: "lb", pound: "lb", pounds: "lb",
    ounce: "oz", ounces: "oz",
    cups: "cup", tbsp: "tbsp", tablespoon: "tbsp", tablespoons: "tbsp",
    tsp: "tsp", teaspoon: "tsp", teaspoons: "tsp",
    grams: "g", gram: "g", kg: "kg",
    each: "ea", ea: "ea", pc: "ea", pcs: "ea",
    can: "can", cans: "can", clove: "clove", cloves: "clove",
  };
  const KNOWN_UNITS = new Set(["lb", "oz", "cup", "tbsp", "tsp", "g", "kg", "ea", "can", "clove"]);

  function normalizeUnit(u) {
    const key = String(u || "").toLowerCase();
    return UNIT_ALIASES[key] || key;
  }

  /**
   * Parse "1.5 lb chicken breast" → { qty: 1.5, unit: "lb", item: "chicken breast" }.
   * Unit is optional: "2 avocados" → { qty: 2, unit: "ea", item: "avocados" }.
   * Fractions like "1/2 cup rice" are supported. Returns null for unparseable lines.
   */
  function parseIngredientLine(line) {
    const m = String(line).trim().match(/^(\d+(?:\.\d+)?|\d+\/\d+)\s+(.+)$/);
    if (!m) return null;
    let qty;
    if (m[1].includes("/")) {
      const [a, b] = m[1].split("/").map(Number);
      if (!b) return null;
      qty = a / b;
    } else qty = Number(m[1]);

    const rest = m[2].trim().split(/\s+/);
    const maybeUnit = normalizeUnit(rest[0]);
    if (KNOWN_UNITS.has(maybeUnit) && rest.length > 1) {
      return { qty: round2(qty), unit: maybeUnit, item: rest.slice(1).join(" ").toLowerCase() };
    }
    return { qty: round2(qty), unit: "ea", item: rest.join(" ").toLowerCase() };
  }

  function formatIngredient(ing) {
    return ing.unit === "ea" ? `${ing.qty} ${ing.item}` : `${ing.qty} ${ing.unit} ${ing.item}`;
  }

  /** Aggregate ingredients across all orders (per-serving amounts × qty). */
  function shoppingList(orders, menuById) {
    const map = new Map();
    for (const order of orders) {
      for (const it of order.items) {
        const meal = menuById.get(it.mealId);
        if (!meal) continue;
        for (const ing of itemIngredients(meal, itemChoice(meal, it.choice))) {
          const key = `${ing.item.toLowerCase()}|${ing.unit}`;
          const row = map.get(key) || { item: ing.item.toLowerCase(), unit: ing.unit, qty: 0, usedIn: new Set() };
          row.qty = round2(row.qty + ing.qty * it.qty);
          row.usedIn.add(meal.name);
          map.set(key, row);
        }
      }
    }
    return [...map.values()]
      .map((r) => ({ ...r, usedIn: [...r.usedIn].sort() }))
      .sort((a, b) => a.item.localeCompare(b.item));
  }

  /** How many of each meal to cook this week, most first. */
  function prepCounts(orders, menuById) {
    const counts = new Map();
    for (const order of orders) {
      for (const it of order.items) {
        const meal = menuById.get(it.mealId);
        if (!meal) continue;
        const choice = itemChoice(meal, it.choice);
        const key = `${it.mealId}|${choice ? choice.id : ""}`;
        const row = counts.get(key) || { mealId: it.mealId, choice: choice ? choice.id : null, name: itemName(meal, choice), qty: 0 };
        row.qty += it.qty;
        counts.set(key, row);
      }
    }
    return [...counts.values()]
      .sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name));
  }

  // ---------- Sunday delivery sheet ----------

  function fulfillmentSheet(orders, customersById, menuById, settings) {
    const rows = orders.map((o) => {
      const c = customersById.get(o.customerId) || { name: "Unknown customer", address: "", phone: "" };
      const t = orderTotals(o, menuById, settings);
      const ct = o.contact || {};
      return {
        orderId: o.id,
        customerId: o.customerId,
        customer: c.name,
        // Online orders keep the address the customer typed for that order.
        address: (o.fulfillment === "delivery" && ct.address) || c.address,
        phone: ct.phone || c.phone,
        meals: t.mealCount,
        total: t.total,
        notes: o.notes || "",
        fulfillment: o.fulfillment,
        paid: !!o.paid,
        paymentMethod: o.paymentMethod || "",
      };
    });
    return {
      delivery: rows.filter((r) => r.fulfillment === "delivery").sort((a, b) => a.address.localeCompare(b.address)),
      pickup: rows.filter((r) => r.fulfillment === "pickup").sort((a, b) => a.customer.localeCompare(b.customer)),
    };
  }

  // ---------- Weekly summary ----------

  // ---------- Insights (promotion stats) ----------

  /** Pull a 5-digit ZIP out of an address ("…Richmond, TX 77407" → "77407"). */
  function zipOf(address) {
    const m = String(address || "").match(/\b(\d{5})(?:-\d{4})?\b(?!.*\b\d{5}\b)/);
    return m ? m[1] : "";
  }

  function countBy(list, keyFn, valFn = () => 1) {
    const map = new Map();
    for (const x of list) {
      const k = keyFn(x);
      if (k == null || k === "") continue;
      map.set(k, (map.get(k) || 0) + valFn(x));
    }
    return [...map.entries()].map(([key, value]) => ({ key, value })).sort((a, b) => b.value - a.value || String(a.key).localeCompare(String(b.key)));
  }

  /**
   * All-time numbers for promotion, from confirmed orders on or after `since` (YYYY-MM-DD).
   * Uses the price the customer was quoted when there is one, else today's prices.
   */
  function insights(orders, menuById, customersById, settings, since) {
    const list = (orders || []).filter((o) => (!o.status || o.status === "confirmed") && (!since || o.weekOf >= since));
    let revenue = 0;
    let meals = 0;
    let protein = 0;
    let tierMeals = 0;
    const perOrder = [];
    for (const o of list) {
      const t = orderTotals(o, menuById, settings);
      const total = o.quotedTotal != null ? o.quotedTotal : t.total;
      revenue += total;
      meals += t.mealCount;
      protein += orderMacros(o, menuById).protein;
      for (const l of t.lines) if (l.lineSavings > 0) tierMeals += l.qty;
      perOrder.push({ o, t, total });
    }

    const byCustomer = countBy(list, (o) => o.customerId);
    const customers = byCustomer.length;
    const repeat = byCustomer.filter((c) => new Set(list.filter((o) => o.customerId === c.key).map((o) => o.weekOf)).size >= 2).length;

    const bestSellers = prepCounts(list, menuById).slice(0, 8);
    const weeks = countBy(perOrder, (x) => x.o.weekOf, (x) => x.t.mealCount).sort((a, b) => a.key.localeCompare(b.key)).slice(-8);
    const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const byDayMap = new Map(DAYS.map((d) => [d, 0]));
    for (const o of list) {
      const d = o.createdAt ? new Date(o.createdAt) : parseDate(o.createdOn);
      byDayMap.set(DAYS[d.getDay()], byDayMap.get(DAYS[d.getDay()]) + 1);
    }
    const byDay = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => ({ key: d, value: byDayMap.get(d) }));
    const timed = list.filter((o) => o.createdAt);
    const SLOTS = [["Morning", 5, 12], ["Afternoon", 12, 17], ["Evening", 17, 21], ["Late night", 21, 29]];
    const byTime = timed.length ? SLOTS.map(([key, from, to]) => ({
      key, value: timed.filter((o) => { const h = new Date(o.createdAt).getHours(); const hh = h < 5 ? h + 24 : h; return hh >= from && hh < to; }).length,
    })) : [];
    const zips = countBy(list.filter((o) => o.fulfillment === "delivery"), (o) => {
      const c = customersById && customersById.get(o.customerId);
      return zipOf((o.contact && o.contact.address) || (c && c.address));
    }).slice(0, 8);
    const heardFrom = countBy(list, (o) => (o.contact && o.contact.heardFrom) || null);

    return {
      orders: list.length,
      meals,
      revenue: round2(revenue),
      avgOrder: list.length ? round2(revenue / list.length) : 0,
      avgMeals: list.length ? Math.round((meals / list.length) * 10) / 10 : 0,
      protein: Math.round(protein),
      customers,
      repeatCustomers: repeat,
      repeatRate: customers ? Math.round((repeat / customers) * 100) : 0,
      deliveries: list.filter((o) => o.fulfillment === "delivery").length,
      pickups: list.filter((o) => o.fulfillment === "pickup").length,
      tierMeals,
      tierShare: meals ? Math.round((tierMeals / meals) * 100) : 0,
      bestSellers,
      weeks,
      byDay,
      byTime,
      zips,
      heardFrom,
    };
  }

  /** One week's recap for the Instagram graphic. */
  function weekRecap(weekOrders, menuById) {
    const list = (weekOrders || []).filter((o) => !o.status || o.status === "confirmed");
    const counts = prepCounts(list, menuById);
    let protein = 0;
    for (const o of list) protein += orderMacros(o, menuById).protein;
    return {
      meals: counts.reduce((n, c) => n + c.qty, 0),
      protein: Math.round(protein),
      customers: new Set(list.map((o) => o.customerId)).size,
      top: counts[0] || null,
      runnersUp: counts.slice(1, 3),
    };
  }

  function weekSummary(orders, menuById, settings) {
    let revenue = 0;
    let meals = 0;
    let deliveries = 0;
    for (const o of orders) {
      const t = orderTotals(o, menuById, settings);
      revenue += t.total;
      meals += t.mealCount;
      if (o.fulfillment === "delivery") deliveries++;
    }
    return {
      orders: orders.length,
      meals,
      revenue: round2(revenue),
      avgOrder: orders.length ? round2(revenue / orders.length) : 0,
      deliveries,
      pickups: orders.length - deliveries,
    };
  }

  // ---------- Validation ----------

  function validateOrder(order, menuById, customersById) {
    const errors = [];
    if (!customersById.has(order.customerId)) errors.push("Pick a customer.");
    const items = (order.items || []).filter((it) => it.qty > 0);
    if (items.length === 0) errors.push("Add at least one meal.");
    for (const it of items) {
      if (!Number.isInteger(it.qty)) errors.push("Meal quantities must be whole numbers.");
      if (!menuById.has(it.mealId)) errors.push("One of the meals is no longer on the menu.");
    }
    if (!["delivery", "pickup"].includes(order.fulfillment)) errors.push("Choose delivery or pickup.");
    return [...new Set(errors)];
  }

  function validateMeal(meal) {
    const errors = [];
    if (!meal.name || !meal.name.trim()) errors.push("Meal needs a name.");
    if (!(meal.price > 0)) errors.push("Price must be greater than $0.");
    for (const k of MACRO_KEYS) {
      if (!(meal.macros[k] >= 0)) errors.push(`${k} must be 0 or more.`);
    }
    return errors;
  }

  function uid(prefix) {
    return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  }

  // ---------- v6: allergens, weekly limits, weekly plans ----------

  /** The 9 major US food allergens (FDA). Keys match the database check constraint. */
  const ALLERGENS = [
    ["milk", "Milk"], ["eggs", "Eggs"], ["fish", "Fish"], ["shellfish", "Shellfish"], ["tree_nuts", "Tree nuts"],
    ["peanuts", "Peanuts"], ["wheat", "Wheat"], ["soy", "Soy"], ["sesame", "Sesame"],
  ];
  const ALLERGEN_LABELS = Object.fromEntries(ALLERGENS);

  // "How did you hear about us?" answers at checkout. Same list as public.place_order.
  const HEARD_FROM = [
    ["instagram", "Instagram"], ["tiktok", "TikTok"], ["facebook", "Facebook"], ["friend", "A friend or family member"],
    ["coworker", "A coworker"], ["card", "A business card or QR code"], ["flyer", "A flyer"], ["other", "Somewhere else"],
  ];
  const HEARD_FROM_LABELS = Object.fromEntries(HEARD_FROM);

  /** Meals already ordered for a week (pending + confirmed), as Map(mealId → qty). Same rule as the database. */
  function soldForWeek(orders, weekOf) {
    const sold = new Map();
    for (const o of orders || []) {
      if (o.weekOf !== weekOf || (o.status && o.status !== "pending" && o.status !== "confirmed")) continue;
      for (const it of o.items || []) sold.set(it.mealId, (sold.get(it.mealId) || 0) + (Number(it.qty) || 0));
    }
    return sold;
  }

  /**
   * The next week (Monday) a weekly plan will create an order for, or null if it isn't active.
   * Plan orders are created Mondays at 6 AM, so before then this Monday is still ahead.
   */
  function planNextWeek(plan, todayStr, beforeMondayCutoff) {
    if (!plan || plan.status !== "active") return null;
    let w = weekStart(todayStr);
    const isMonday = parseDate(todayStr).getDay() === 1;
    if (!(isMonday && beforeMondayCutoff)) w = addDays(w, 7);
    if (plan.lastWeek && w <= plan.lastWeek) w = addDays(plan.lastWeek, 7);
    const skip = new Set(plan.skipWeeks || []);
    while (skip.has(w)) w = addDays(w, 7);
    return w;
  }

  return {
    ALLERGENS,
    ALLERGEN_LABELS,
    HEARD_FROM,
    HEARD_FROM_LABELS,
    soldForWeek,
    planNextWeek,
    MACRO_KEYS,
    DAY_NAMES,
    round2,
    formatMoney,
    parseDate,
    toISODate,
    addDays,
    weekStart,
    weekSchedule,
    formatDate,
    orderWindow,
    indexById,
    zipOf,
    insights,
    weekRecap,
    orderTotals,
    orderMacros,
    sumMacros,
    macroProgress,
    parseIngredientLine,
    qtyTiers,
    tierUnitPrice,
    lowestTierPrice,
    isAddOn,
    deliveryRules,
    mealChoices,
    optionLabel,
    itemChoice,
    itemPrice,
    itemMacros,
    itemIngredients,
    itemName,
    CHOICE_ROWS,
    choicesToForm,
    formToOptions,
    formatIngredient,
    shoppingList,
    prepCounts,
    fulfillmentSheet,
    weekSummary,
    validateOrder,
    validateMeal,
    uid,
  };
});
