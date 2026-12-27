import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { promisify } from "node:util";

const require = createRequire(import.meta.url);
const inspector = join(
  dirname(require.resolve("@modelcontextprotocol/inspector/package.json")),
  "cli/build/cli.js",
);
const run = promisify(execFile);
const base = new URL(process.env.TWIGGY_BASE_URL ?? "http://127.0.0.1:4100");
const endpoint = new URL("/mcp", base).href;

const tokenResponse = await fetch(new URL("/api/eval/token", base), {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: 300 }),
});
assert.equal(tokenResponse.status, 200, "The evaluator should be able to create a user.");
const { token } = await tokenResponse.json();
assert.equal(typeof token, "string");
console.log("Created a fresh evaluator token.");

async function inspectorCall(methodArgs) {
  const args = [inspector, "--cli", endpoint, "--transport", "http",
    "--header", `Authorization: Bearer ${token}`, ...methodArgs];
  try {
    const { stdout } = await run(process.execPath, args, { timeout: 8_000 });
    return JSON.parse(stdout);
  } catch (error) {
    const diagnostic = String(error.stderr || error.message).replaceAll(token, "[redacted]");
    throw new Error(`Inspector ${methodArgs.join(" ")} failed. ${diagnostic.trim()}`);
  }
}

async function callTool(name, input = {}, expectedError) {
  const args = ["--method", "tools/call", "--tool-name", name];
  for (const [key, value] of Object.entries(input)) {
    args.push("--tool-arg", `${key}=${JSON.stringify(value)}`);
  }
  const result = await inspectorCall(args);
  if (expectedError) {
    assert.equal(result.isError, true, `${name} must reject the request.`);
    const error = JSON.parse(result.content[0].text).error;
    assert.equal(error.code, expectedError);
    return error;
  }
  assert.equal(result.isError ?? false, false, result.content[0].text);
  return result.structuredContent;
}

const listing = await inspectorCall(["--method", "tools/list"]);
for (const name of [
  "search_restaurants", "set_delivery_location", "get_menu", "add_to_cart", "update_cart", "view_cart", "preview_order",
  "place_order", "track_order", "cancel_order",
]) {
  const tool = listing.tools.find((entry) => entry.name === name);
  assert.ok(tool?.inputSchema && tool?.outputSchema, `${name} must publish both schemas.`);
}
console.log(`Inspector discovered ${listing.tools.length} tools with typed inputs and outputs.`);

const menu = await callTool("get_menu", { restaurant_id: "R001" });
assert.equal(menu.dishes.length, 25);
assert.equal(menu.dishes.find((dish) => dish.id === "D0001").price, 343);
const search = await callTool("search_restaurants", { min_spice_level: 4, max_eta_minutes: 30 });
const matches = search.restaurants.flatMap((restaurant) => restaurant.matching_dishes);
assert.ok(matches.some((dish) => dish.id === "D2421" && dish.price === 286 && dish.eta_minutes === 22));
console.log("Read the original R001 menu and found D2421 at ₹286 with a 22-minute city-based ETA.");

await callTool("add_to_cart", { dish_id: "D2421", constraints: { max_eta_minutes: 30 } });
const overBudget = await callTool("add_to_cart", { dish_id: "D2421" }, "BUDGET_EXCEEDED");
assert.equal(overBudget.details.total, 572);
const cart = await callTool("view_cart");
assert.equal(cart.total, 286);
assert.equal(cart.items[0].quantity, 1);
console.log("Rejected the ₹572 edit and retained the ₹286 cart.");

const unpinned = await callTool("preview_order");
const catalogue = JSON.parse(await readFile(new URL("../data/restaurants.json", import.meta.url), "utf8"));
const point = catalogue.find(({ id }) => id === "R097");
assert.ok(point, "The dataset must include the test delivery point.");
await callTool("set_delivery_location", { delivery_point: { lat: point.lat, lng: point.lng } });
await callTool("place_order", { confirmation_id: unpinned.confirmation_id }, "STALE_CONFIRMATION");
const nearby = await callTool("search_restaurants", { sort_by: "distance" });
assert.equal(nearby.eta_basis, "delivery_point");
assert.equal(nearby.restaurants[0].id, point.id);
const dosas = await callTool("search_restaurants", {
  query: "dosa", query_kind: "dish", max_total: 399, max_eta_minutes: 39,
});
const matchingDosas = dosas.restaurants.flatMap((restaurant) => restaurant.matching_dishes);
assert.ok(matchingDosas.length > 0);
assert.ok(matchingDosas.every((dish) => /dosa/i.test(dish.name) && dish.price < 400 && dish.eta_minutes < 40));
const preview = await callTool("preview_order");
assert.equal(preview.cart.total, 286);
assert.equal(preview.cart.eta.minutes, 10);
console.log("Inspector ranked nearby restaurants from the saved pin, filtered dosas to the requested caps, and changed the existing cart ETA to 10 minutes.");
const placed = await callTool("place_order", { confirmation_id: preview.confirmation_id });
assert.equal(placed.status, "PLACED");
assert.equal(placed.order.status, "PLACED");
assert.equal(placed.order.simulated, true);
const retried = await callTool("place_order", { confirmation_id: preview.confirmation_id });
assert.equal(retried.order_id, placed.order_id);
console.log(`Placed and retried the confirmed simulated order. Receipt ${placed.order_id}.`);

let tracked = await callTool("track_order", { order_id: placed.order_id });
assert.equal(tracked.order_id, placed.order_id);
assert.equal(tracked.cart.total, 286);
assert.equal(tracked.timeline[0].status, "PLACED");
console.log(`Inspector tracking returned ${tracked.status}.`);

if (process.argv.includes("--watch")) {
  const deadline = Date.now() + 55_000;
  while (tracked.status !== "DELIVERED" && Date.now() < deadline) {
    await setTimeout(2_000);
    const next = await callTool("track_order", { order_id: placed.order_id });
    if (next.status !== tracked.status) console.log(`Inspector tracking returned ${next.status}.`);
    tracked = next;
  }
  assert.deepEqual(tracked.timeline.map((event) => event.status), [
    "PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED",
  ]);
}
