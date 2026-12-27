import assert from "node:assert/strict";
import { test } from "node:test";
import { readCatalogue } from "../src/catalogue.js";
import { createIntentReader } from "../src/genie/intent.js";

const { restaurants, dishes } = await readCatalogue();
const reader = createIntentReader(restaurants, dishes);

test("reads the city, spend, delivery time, and allergy in a Hinglish request", () => {
  const intent = reader.read("बेंगलुरु में ₹३०० के अंदर spicy veg चाहिए, मूंगफली नहीं, ३० मिनट के अंदर।", false);
  assert.equal(intent.kind, "order");
  if (intent.kind !== "order") throw new Error("Expected an order request.");
  assert.equal(intent.city, "Bengaluru");
  assert.equal(intent.min_spice_level, 4);
  assert.deepEqual(intent.constraints, {
    diet: "veg", exclude_allergens: ["peanut"], max_total: 300, max_eta_minutes: 30,
  });
});

test("carries additional allergy exclusions through a quantity edit", () => {
  const intent = reader.read("make it two with no dairy and peanuts", true);
  assert.equal(intent.kind, "quantity");
  if (intent.kind !== "quantity") throw new Error("Expected a quantity change.");
  assert.equal(intent.quantity, 2);
  assert.deepEqual(intent.constraints.exclude_allergens, ["dairy", "peanut"]);
});

test("recognizes explicit approval and treats edits and unknown allergies distinctly", () => {
  assert.equal(reader.read("Yes, you can place the order.", true).kind, "approve");
  assert.equal(reader.read("Hello", true).kind, "greeting");
  assert.equal(reader.read("हाँ, ऑर्डर कर दो", true).kind, "approve");
  assert.equal(reader.read("yes but make it two", true).kind, "quantity");
  assert.equal(reader.read("I want a dosa and I am allergic to sesame", true).kind, "unsupported_allergen");
  assert.notEqual(reader.read("Please don't cancel my order", true).kind, "cancel");
});

test("extracts the requested quantity and uses the supplied dish name", () => {
  const intent = reader.read("Order 10 paneer biryanis for the office", false);
  if (intent.kind !== "order") throw new Error("Expected an order request.");
  assert.equal(intent.quantity, 10);
  assert.equal(intent.query, "Paneer Biryani");
});

test("recognizes nearby discovery and strictly below-budget, below-ETA ordering", () => {
  const nearby = reader.read("Just list restaurants near me", false);
  assert.equal(nearby.kind, "nearby");
  assert.equal(reader.read("Mere paas ke restaurants dikhao", false).kind, "nearby");
  for (const text of [
    "Order a dosa for me under 400, ETA less than 40 min",
    "Order a dosa for me under 400, ETA les than 40min",
    "Order a dosa under four hundred and with an ETA of less than forty minutes",
    "Ek dosa order karo chaar sau se kam, chaalis minute se kam",
    "एक डोसा ऑर्डर कर दो चार सौ रुपये से कम, चालीस मिनट से कम",
  ]) {
    const order = reader.read(text, false);
    if (order.kind !== "order") throw new Error("Expected a dosa order.");
    assert.equal(order.query, "dosa");
    assert.equal(order.constraints.max_total, 399);
    assert.equal(order.constraints.max_eta_minutes, 39);
  }
  const onlyEta = reader.read("Order a dosa within forty minutes", false);
  if (onlyEta.kind !== "order") throw new Error("Expected a dosa order with a delivery limit.");
  assert.equal(onlyEta.constraints.max_total, undefined);
  assert.equal(onlyEta.constraints.max_eta_minutes, 40);
});

test("recognizes co-availability questions and the idly spelling without creating an order", () => {
  const nearby = reader.read("find best restaruangs near me that serve dosa and idly", false);
  assert.equal(nearby.kind, "menu_match");
  if (nearby.kind !== "menu_match") throw new Error("Expected menu matching");
  assert.deepEqual(nearby.dish_queries, ["dosa", "idli"]);
  assert.equal(nearby.nearby, true);
  const available = reader.read("together dosa and biryani in any restaurant available?", false);
  assert.equal(available.kind, "menu_match");
  if (available.kind !== "menu_match") throw new Error("Expected menu matching");
  assert.deepEqual(available.dish_queries, ["dosa", "biryani"]);
});
