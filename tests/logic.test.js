const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("../js/logic.js");

const settings = { deliveryFee: 5, pickupDiscountPct: 10, taxRatePct: 0, lateOrders: "fee", lateFee: 7.5 };

const menu = [
  {
    id: "m1",
    name: "Chicken & Rice",
    price: 12,
    macros: { cal: 550, protein: 45, carbs: 60, fat: 12 },
    ingredients: [
      { qty: 0.4, unit: "lb", item: "chicken breast" },
      { qty: 1, unit: "cup", item: "jasmine rice" },
    ],
  },
  {
    id: "m2",
    name: "Turkey Bowl",
    price: 13.5,
    macros: { cal: 600, protein: 42, carbs: 55, fat: 20 },
    ingredients: [
      { qty: 0.35, unit: "lb", item: "ground turkey" },
      { qty: 1, unit: "cup", item: "jasmine rice" },
    ],
  },
];
const menuById = L.indexById(menu);
const customers = [
  { id: "c1", name: "Ava", address: "200 Oak St", phone: "555-0101" },
  { id: "c2", name: "Ben", address: "100 Elm St", phone: "555-0102" },
];
const customersById = L.indexById(customers);

// Week of Mon 2026-10-05 → deliver Sun 2026-10-11
test("weekStart snaps any day to Monday", () => {
  assert.equal(L.weekStart("2026-10-05"), "2026-10-05"); // Mon
  assert.equal(L.weekStart("2026-10-08"), "2026-10-05"); // Thu
  assert.equal(L.weekStart("2026-10-11"), "2026-10-05"); // Sun belongs to same week
  assert.equal(L.weekStart("2026-01-01"), "2025-12-29"); // crosses year boundary
});

test("weekSchedule lays out Thu cutoff, Sat shop, Sun delivery", () => {
  const s = L.weekSchedule("2026-10-05");
  assert.equal(s.ordersClose, "2026-10-08");
  assert.equal(s.shopDay, "2026-10-10");
  assert.equal(s.deliveryDay, "2026-10-11");
});

test("orderWindow: Mon–Thu open, no fee", () => {
  for (const d of ["2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08"]) {
    const w = L.orderWindow(d, settings);
    assert.equal(w.status, "open");
    assert.equal(w.weekOf, "2026-10-05");
    assert.equal(w.lateFee, 0);
  }
});

test("orderWindow: Friday with fee policy charges late fee this week", () => {
  const w = L.orderWindow("2026-10-09", settings);
  assert.equal(w.status, "late");
  assert.equal(w.weekOf, "2026-10-05");
  assert.equal(w.lateFee, 7.5);
});

test("orderWindow: Friday with block policy rolls to next week", () => {
  const w = L.orderWindow("2026-10-09", { ...settings, lateOrders: "block" });
  assert.equal(w.status, "closed");
  assert.equal(w.weekOf, "2026-10-12");
});

test("orderWindow: weekend orders roll to next week", () => {
  assert.equal(L.orderWindow("2026-10-10", settings).weekOf, "2026-10-12");
  assert.equal(L.orderWindow("2026-10-11", settings).weekOf, "2026-10-12");
});

test("orderTotals: delivery adds flat fee", () => {
  const t = L.orderTotals({ items: [{ mealId: "m1", qty: 3 }, { mealId: "m2", qty: 2 }], fulfillment: "delivery", lateFee: 0 }, menuById, settings);
  assert.equal(t.subtotal, 63);
  assert.equal(t.deliveryFee, 5);
  assert.equal(t.pickupDiscount, 0);
  assert.equal(t.total, 68);
  assert.equal(t.mealCount, 5);
});

test("orderTotals: pickup gets % discount, late fee added, tax on food only", () => {
  const s = { ...settings, taxRatePct: 8.25 };
  const t = L.orderTotals({ items: [{ mealId: "m1", qty: 5 }], fulfillment: "pickup", lateFee: 7.5 }, menuById, s);
  assert.equal(t.subtotal, 60);
  assert.equal(t.pickupDiscount, 6);
  assert.equal(t.tax, 4.46); // 54 * 8.25% = 4.455 → 4.46
  assert.equal(t.deliveryFee, 0);
  assert.equal(t.total, 65.96); // 54 + 4.46 + 7.5
});

test("orderTotals ignores meals removed from the menu", () => {
  const t = L.orderTotals({ items: [{ mealId: "gone", qty: 2 }, { mealId: "m1", qty: 1 }], fulfillment: "pickup" }, menuById, { ...settings, pickupDiscountPct: 0 });
  assert.equal(t.lines.length, 1);
  assert.equal(t.total, 12);
});

test("orderMacros and macroProgress", () => {
  const m = L.orderMacros({ items: [{ mealId: "m1", qty: 5 }] }, menuById);
  assert.deepEqual(m, { cal: 2750, protein: 225, carbs: 300, fat: 60 });
  const p = L.macroProgress(m, { cal: 2500, protein: 180, carbs: 250, fat: 70 }, 7);
  assert.equal(p.protein.target, 1260);
  assert.equal(p.protein.pct, 18);
  assert.equal(L.macroProgress(m, {}, 7).cal.pct, null);
});

test("parseIngredientLine handles units, fractions, and unitless items", () => {
  assert.deepEqual(L.parseIngredientLine("1.5 lb Chicken Breast"), { qty: 1.5, unit: "lb", item: "chicken breast" });
  assert.deepEqual(L.parseIngredientLine("1/2 cups rice"), { qty: 0.5, unit: "cup", item: "rice" });
  assert.deepEqual(L.parseIngredientLine("2 avocados"), { qty: 2, unit: "ea", item: "avocados" });
  assert.equal(L.parseIngredientLine("salt to taste"), null);
  assert.equal(L.formatIngredient({ qty: 2, unit: "ea", item: "avocados" }), "2 avocados");
});

test("shoppingList merges the same ingredient across meals and orders", () => {
  const orders = [
    { items: [{ mealId: "m1", qty: 2 }] },
    { items: [{ mealId: "m1", qty: 1 }, { mealId: "m2", qty: 2 }] },
  ];
  const list = L.shoppingList(orders, menuById);
  const rice = list.find((r) => r.item === "jasmine rice");
  assert.equal(rice.qty, 5);
  assert.deepEqual(rice.usedIn, ["Chicken & Rice", "Turkey Bowl"]);
  assert.equal(list.find((r) => r.item === "chicken breast").qty, 1.2);
  assert.equal(list.find((r) => r.item === "ground turkey").qty, 0.7);
});

test("prepCounts sorts by quantity", () => {
  const counts = L.prepCounts([{ items: [{ mealId: "m2", qty: 1 }, { mealId: "m1", qty: 4 }] }], menuById);
  assert.deepEqual(counts.map((c) => [c.name, c.qty]), [["Chicken & Rice", 4], ["Turkey Bowl", 1]]);
});

test("fulfillmentSheet splits delivery/pickup and weekSummary totals", () => {
  const orders = [
    { id: "o1", customerId: "c1", items: [{ mealId: "m1", qty: 2 }], fulfillment: "delivery" },
    { id: "o2", customerId: "c2", items: [{ mealId: "m1", qty: 2 }], fulfillment: "delivery" },
    { id: "o3", customerId: "c1", items: [{ mealId: "m2", qty: 2 }], fulfillment: "pickup" },
  ];
  const sheet = L.fulfillmentSheet(orders, customersById, menuById, settings);
  assert.equal(sheet.delivery.length, 2);
  assert.equal(sheet.delivery[0].address, "100 Elm St"); // sorted by address
  assert.equal(sheet.pickup.length, 1);

  const s = L.weekSummary(orders, menuById, settings);
  assert.equal(s.orders, 3);
  assert.equal(s.meals, 6);
  assert.equal(s.revenue, 29 + 29 + 24.3);
  assert.equal(s.deliveries, 2);
  assert.equal(s.pickups, 1);
});

test("validateOrder catches common mistakes", () => {
  assert.deepEqual(L.validateOrder({ customerId: "c1", items: [{ mealId: "m1", qty: 1 }], fulfillment: "pickup" }, menuById, customersById), []);
  const errs = L.validateOrder({ customerId: "nope", items: [], fulfillment: "drone" }, menuById, customersById);
  assert.equal(errs.length, 3);
  assert.ok(L.validateOrder({ customerId: "c1", items: [{ mealId: "m1", qty: 1.5 }], fulfillment: "pickup" }, menuById, customersById).length);
});

test("round2 avoids float drift", () => {
  assert.equal(L.round2(1.005), 1.01);
  assert.equal(L.round2(0.1 + 0.2), 0.3);
});

test("delivery sheet uses the address typed on an online order", () => {
  const orders = [{ id: "w1", customerId: "c1", items: [{ mealId: "m1", qty: 1 }], fulfillment: "delivery", contact: { address: "9 New Rd", phone: "555" } }];
  const sheet = L.fulfillmentSheet(orders, customersById, menuById, settings);
  assert.equal(sheet.delivery[0].address, "9 New Rd");
  assert.equal(sheet.delivery[0].phone, "555");
});

test("v6: sold for week counts pending + confirmed only", () => {
  const L = require("../js/logic.js");
  const o = (weekOf, status, items) => ({ weekOf, status, items });
  const sold = L.soldForWeek([
    o("2026-10-05", "confirmed", [{ mealId: "m1", qty: 3 }, { mealId: "m2", qty: 1 }]),
    o("2026-10-05", "pending", [{ mealId: "m1", qty: 2 }]),
    o("2026-10-05", "declined", [{ mealId: "m1", qty: 9 }]),
    o("2026-10-12", "confirmed", [{ mealId: "m1", qty: 9 }]),
    { weekOf: "2026-10-05", items: [{ mealId: "m2", qty: 4 }] }, // v1 orders have no status → confirmed
  ], "2026-10-05");
  assert.equal(sold.get("m1"), 5);
  assert.equal(sold.get("m2"), 5);
  assert.equal(L.ALLERGENS.length, 9);
  assert.equal(L.ALLERGEN_LABELS.tree_nuts, "Tree nuts");
});

test("v6: next plan week matches the database rule", () => {
  const L = require("../js/logic.js");
  const plan = { status: "active", lastWeek: "2026-10-05", skipWeeks: [] };
  assert.equal(L.planNextWeek(plan, "2026-10-07", false), "2026-10-12"); // Wednesday → next Monday
  assert.equal(L.planNextWeek({ ...plan, lastWeek: "2026-09-28" }, "2026-10-05", true), "2026-10-05"); // Monday before 6 AM
  assert.equal(L.planNextWeek({ ...plan, lastWeek: "2026-09-28" }, "2026-10-05", false), "2026-10-12"); // Monday after 6 AM
  assert.equal(L.planNextWeek({ ...plan, lastWeek: "2026-10-12" }, "2026-10-07", false), "2026-10-19"); // ordered ahead
  assert.equal(L.planNextWeek({ ...plan, skipWeeks: ["2026-10-12", "2026-10-19"] }, "2026-10-07", false), "2026-10-26");
  assert.equal(L.planNextWeek({ ...plan, status: "paused" }, "2026-10-07", false), null);
});

test("quantity pricing: $1 off each at 3+, $2 off at 5+, add-ons under the minimum stay full price", () => {
  const s = { pickupDiscountPct: 0, taxRatePct: 0, deliveryFee: 0, qtyTiers: [{ minQty: 5, off: 2 }, { minQty: 3, off: 1 }], qtyTierMinPrice: 8 };
  const menu = L.indexById([{ id: "a", name: "Chipotle", price: 15 }, { id: "p", name: "Parfait", price: 5 }]);
  assert.equal(L.tierUnitPrice(15, 2, s), 15);
  assert.equal(L.tierUnitPrice(15, 3, s), 14);
  assert.equal(L.tierUnitPrice(15, 5, s), 13);
  assert.equal(L.tierUnitPrice(5, 6, s), 5);
  assert.equal(L.lowestTierPrice(15, s), 13);
  assert.equal(L.lowestTierPrice(5, s), null);
  const t = L.orderTotals({ items: [{ mealId: "a", qty: 5 }, { mealId: "p", qty: 3 }], fulfillment: "pickup" }, menu, s);
  assert.equal(t.subtotal, 80);
  assert.equal(t.qtySavings, 10);
  assert.equal(t.lines[0].unitPrice, 13);
  assert.equal(t.total, 80);
});

test("quantity pricing is off when no tiers are set", () => {
  const menu = L.indexById([{ id: "a", name: "A", price: 15 }]);
  const t = L.orderTotals({ items: [{ mealId: "a", qty: 6 }], fulfillment: "pickup" }, menu, { pickupDiscountPct: 0 });
  assert.equal(t.subtotal, 90);
  assert.equal(t.qtySavings, 0);
  assert.equal(L.lowestTierPrice(15, {}), null);
});

test("insights: counts confirmed orders since a date, repeat customers, ZIPs and how people heard", () => {
  const m = L.indexById([{ id: "a", name: "Chipotle", price: 15, macros: { protein: 63 } }, { id: "b", name: "Bagel", price: 13, macros: { protein: 46 } }]);
  const s = { qtyTiers: [{ minQty: 3, off: 1 }], qtyTierMinPrice: 8 };
  const orders = [
    { id: "old", customerId: "x", weekOf: "2026-10-05", createdOn: "2026-10-05", items: [{ mealId: "a", qty: 9 }], fulfillment: "pickup", status: "confirmed" },
    { id: "1", customerId: "c1", weekOf: "2026-12-21", createdOn: "2026-12-22", items: [{ mealId: "a", qty: 4 }], fulfillment: "delivery", status: "confirmed", contact: { address: "1 Main St, Richmond, TX 77407", heardFrom: "instagram" } },
    { id: "2", customerId: "c1", weekOf: "2026-12-28", createdOn: "2026-12-29", items: [{ mealId: "b", qty: 1 }], fulfillment: "pickup", status: "confirmed", contact: {} },
    { id: "3", customerId: "c2", weekOf: "2026-12-28", createdOn: "2026-12-30", items: [{ mealId: "b", qty: 2 }], fulfillment: "pickup", status: "confirmed", contact: { heardFrom: "card" } },
    { id: "4", customerId: "c3", weekOf: "2026-12-28", createdOn: "2026-12-30", items: [{ mealId: "a", qty: 5 }], fulfillment: "pickup", status: "pending" },
  ];
  const r = L.insights(orders, m, new Map(), s, "2026-12-21");
  assert.equal(r.orders, 3);
  assert.equal(r.meals, 7);
  assert.equal(r.customers, 2);
  assert.equal(r.repeatCustomers, 1);
  assert.equal(r.repeatRate, 50);
  assert.equal(r.tierMeals, 4);
  assert.equal(r.protein, 4 * 63 + 3 * 46);
  assert.deepEqual(r.zips, [{ key: "77407", value: 1 }]);
  assert.deepEqual(r.heardFrom.map((h) => h.key).sort(), ["card", "instagram"]);
  assert.equal(r.bestSellers[0].name, "Chipotle");
  assert.equal(L.zipOf("PO Box 12345, Houston TX 77002-1234"), "77002");
  const w = L.weekRecap(orders.filter((o) => o.weekOf === "2026-12-28"), m);
  assert.equal(w.meals, 3);
  assert.equal(w.top.name, "Bagel");
});

// ---------- Delivery rules: free delivery on N+ meals, add-ons don't count ----------
const addOnMenu = L.indexById([...menu, { id: "cup", name: "Protein Parfait Cup", price: 5, macros: { cal: 250, protein: 20, carbs: 25, fat: 6 } }]);
const dRules = { ...settings, qtyTierMinPrice: 8, freeDeliveryMeals: 6, minMeals: 3, pickupOnline: false };

test("deliveryRules: defaults keep pickup on and no minimum", () => {
  assert.deepEqual(L.deliveryRules({}), { pickupOnline: true, minMeals: 0, freeDeliveryMeals: 0 });
  assert.deepEqual(L.deliveryRules(dRules), { pickupOnline: false, minMeals: 3, freeDeliveryMeals: 6 });
});

test("orderTotals: free delivery at 6 full meals; add-ons don't count", () => {
  const five = L.orderTotals({ items: [{ mealId: "m1", qty: 5 }, { mealId: "cup", qty: 3 }], fulfillment: "delivery" }, addOnMenu, dRules);
  assert.equal(five.fullMeals, 5);
  assert.equal(five.mealCount, 8);
  assert.equal(five.freeDelivery, false);
  assert.equal(five.deliveryFee, 5);
  const six = L.orderTotals({ items: [{ mealId: "m1", qty: 5 }, { mealId: "m2", qty: 1 }], fulfillment: "delivery" }, addOnMenu, dRules);
  assert.equal(six.fullMeals, 6);
  assert.equal(six.freeDelivery, true);
  assert.equal(six.deliveryFee, 0);
  assert.equal(six.total, six.subtotal);
});

test("orderTotals: freeDeliveryMeals 0 means delivery is always charged", () => {
  const t = L.orderTotals({ items: [{ mealId: "m1", qty: 10 }], fulfillment: "delivery" }, addOnMenu, { ...dRules, freeDeliveryMeals: 0 });
  assert.equal(t.deliveryFee, 5);
});

test("isAddOn uses the add-on price", () => {
  assert.equal(L.isAddOn(5, dRules), true);
  assert.equal(L.isAddOn(8, dRules), false);
  assert.equal(L.isAddOn(5, {}), false);
});

// ---------- Meal choices (bacon: beef / turkey / none) ----------
const bagel = {
  id: "bagel", name: "Bagel", price: 13,
  macros: { cal: 563, protein: 46, carbs: 25, fat: 31 },
  ingredients: [{ qty: 1, unit: "ea", item: "bagel" }, { qty: 2, unit: "tbsp", item: "crumbled beef bacon" }],
  options: [{ id: "bacon", label: "Bacon", choices: [
    { id: "beef", label: "Beef bacon" },
    { id: "turkey", label: "Turkey bacon", macros: { cal: -30, protein: 2, fat: -2 }, swap: { item: "crumbled beef bacon", to: "crumbled turkey bacon" } },
    { id: "none", label: "No bacon", macros: { cal: -90, protein: -8, fat: -5 }, swap: { item: "crumbled beef bacon", to: "" } },
  ] }],
};
const choiceMenu = L.indexById([bagel, ...menu]);
const tierS = { ...settings, qtyTiers: [{ minQty: 3, off: 1 }], qtyTierMinPrice: 8 };

test("itemChoice falls back to the default; meals without choices get null", () => {
  assert.equal(L.itemChoice(bagel, "turkey").id, "turkey");
  assert.equal(L.itemChoice(bagel, "pork").id, "beef");
  assert.equal(L.itemChoice(bagel).id, "beef");
  assert.equal(L.itemChoice(menu[0], "x"), null);
});

test("choice macros, names and quantity deals across choices", () => {
  const order = { items: [{ mealId: "bagel", qty: 2, choice: "beef" }, { mealId: "bagel", qty: 1, choice: "none" }], fulfillment: "delivery" };
  const t = L.orderTotals(order, choiceMenu, tierS);
  assert.deepEqual(t.lines.map((l) => l.name), ["Bagel (Beef bacon)", "Bagel (No bacon)"]);
  assert.equal(t.lines[0].unitPrice, 12); // 3 bagels in total → $1 off each
  assert.equal(t.subtotal, 36);
  const m = L.orderMacros(order, choiceMenu);
  assert.equal(m.cal, 563 * 2 + 473);
  assert.equal(m.protein, 46 * 2 + 38);
  assert.deepEqual(L.itemMacros(bagel, L.itemChoice(bagel, "turkey")), { cal: 533, protein: 48, carbs: 25, fat: 29 });
});

test("prep counts split by choice; shopping list swaps the bacon", () => {
  const orders = [{ items: [{ mealId: "bagel", qty: 2, choice: "beef" }, { mealId: "bagel", qty: 1, choice: "turkey" }, { mealId: "bagel", qty: 1, choice: "none" }] }];
  const counts = L.prepCounts(orders, choiceMenu);
  assert.deepEqual(counts.map((c) => [c.name, c.qty]), [["Bagel (Beef bacon)", 2], ["Bagel (No bacon)", 1], ["Bagel (Turkey bacon)", 1]]);
  const list = L.shoppingList(orders, choiceMenu);
  const get = (item) => (list.find((r) => r.item === item) || {}).qty;
  assert.equal(get("bagel"), 4);
  assert.equal(get("crumbled beef bacon"), 4);
  assert.equal(get("crumbled turkey bacon"), 2);
});

test("choice form round-trips: full numbers in the form, differences on the meal", () => {
  const f = L.choicesToForm(bagel);
  assert.equal(f.label, "Bacon");
  assert.equal(f.rows.length, L.CHOICE_ROWS);
  assert.deepEqual([f.rows[1].name, f.rows[1].cal, f.rows[1].protein, f.rows[1].price], ["Turkey bacon", 533, 48, 13]);
  const { options, errors } = L.formToOptions(f, bagel, bagel);
  assert.deepEqual(errors, []);
  assert.deepEqual(options[0].choices, bagel.options[0].choices);
});

test("formToOptions: blank = same as the meal, price differences, checks", () => {
  const form = { label: "Protein", rows: [
    { name: "Chicken" }, { name: "Double chicken", price: "16", protein: "70", cal: "", carbs: "", fat: "" },
    { name: "Shrimp", swapFrom: "nope", swapTo: "shrimp" }, { name: "" }, { name: "" } ] };
  const meal = { price: 13, macros: { cal: 500, protein: 40, carbs: 50, fat: 10 }, ingredients: [{ item: "chicken" }] };
  const r = L.formToOptions(form, meal, null);
  assert.equal(r.options[0].choices[1].price, 3);
  assert.deepEqual(r.options[0].choices[1].macros, { protein: 30 });
  assert.ok(r.errors.some((e) => /isn't in the ingredient list/.test(e)));
  assert.deepEqual(L.formToOptions({ label: "", rows: [{ name: "" }] }, meal, null), { options: [], errors: [] });
  assert.ok(L.formToOptions({ label: "", rows: [{ name: "Only one" }] }, meal, null).errors.length === 2);
});
