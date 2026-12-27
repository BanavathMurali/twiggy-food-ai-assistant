import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import pg from "pg";
import { createApp } from "../src/app.js";
import { cityReferences, readCatalogue } from "../src/catalogue.js";
import { Commerce } from "../src/commerce.js";
import {
  cartSchema, locationResultSchema, menuSchema, orderSchema, placementSchema, previewSchema,
  searchResultSchema, type EvalProfile,
} from "../src/contracts.js";
import { initializeDatabase } from "../src/database.js";
import { GenieStore } from "../src/genie/store.js";

test("Commerce over Streamable HTTP and the REST API", async (t) => {
  const connectionString = process.env.TWIGGY_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
  const schema = `twiggy_test_${randomUUID().replaceAll("-", "")}`;
  const admin = new pg.Pool({ connectionString });
  const pool = new pg.Pool({ connectionString, options: `-c search_path=${schema}` });
  const clients: Client[] = [];
  let server: ReturnType<ReturnType<typeof createApp>["listen"]> | undefined;
  let schemaCreated = false;
  t.after(async () => {
    for (const client of clients) await client.close();
    if (server?.listening) await new Promise<void>((resolve) => server?.close(() => resolve()));
    await pool.end();
    try {
      if (schemaCreated) await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    } finally {
      await admin.end();
    }
  });
  await admin.query(`CREATE SCHEMA ${schema}`);
  schemaCreated = true;

  const catalogue = await readCatalogue();
  await initializeDatabase(pool, catalogue);
  let now = Date.now();
  const minuteMs = 1_000;
  const commerce = new Commerce(pool, cityReferences(catalogue.restaurants), minuteMs, () => now);
  server = createApp(commerce).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;

  async function request(method: string, path: string, body?: unknown, token?: string) {
    const headers = new Headers();
    if (body !== undefined) headers.set("Content-Type", "application/json");
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return fetch(base + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function user(profile: EvalProfile) {
    const response = await request("POST", "/api/eval/token", profile);
    assert.equal(response.status, 200);
    const { token } = await response.json() as { token: string };
    const transport = new StreamableHTTPClientTransport(new URL("/mcp", base), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
    const client = new Client({ name: "twiggy-integration-test", version: "1.0.0" });
    clients.push(client);
    await client.connect(transport);
    return { token, client };
  }

  async function tool(client: Client, name: string, args: Record<string, unknown> = {}) {
    const result = await client.callTool({ name, arguments: args });
    assert.notEqual(result.isError, true, JSON.stringify(result.content));
    return result.structuredContent;
  }

  async function toolError(client: Client, name: string, args: Record<string, unknown>, code: string) {
    const result = await client.callTool({ name, arguments: args });
    assert.equal(result.isError, true);
    const content = Array.isArray(result.content) ? result.content[0] : undefined;
    assert.ok(content?.type === "text");
    assert.equal(JSON.parse(content.text).error.code, code);
  }

  await t.test("serves the supplied menus and requires authentication", async () => {
    const unauthorized = await request("GET", "/api/cart");
    assert.equal(unauthorized.status, 401);
    assert.match(unauthorized.headers.get("WWW-Authenticate") ?? "", /^Bearer/);
    assert.equal((await request("POST", "/mcp", {})).status, 401);
    assert.equal((await fetch(base + "/mcp", {
      method: "POST", headers: { Origin: "https://example.invalid" },
    })).status, 403);

    const { rows: [counts] } = await pool.query(`
      SELECT (SELECT count(*)::int FROM restaurants) AS restaurants,
             (SELECT count(*)::int FROM dishes) AS dishes`);
    assert.deepEqual(counts, { restaurants: 120, dishes: 3000 });
    const { client, token } = await user({ city: "Bengaluru", diet: "veg", allergens: [] });
    const menu = menuSchema.parse(await tool(client, "get_menu", { restaurant_id: "R001" }));
    assert.equal(menu.restaurant.name, "Chaat Hub 1");
    assert.equal(menu.dishes.find((dish) => dish.id === "D0001")?.price, 343);
    const raw = await tool(client, "get_menu", { restaurant_id: "R007" });
    assert.equal(menuSchema.parse(raw).restaurant.name, "Dosa Junction 7");
    assert.doesNotMatch(JSON.stringify(raw), /"description"/);
    const rest = await request("GET", "/api/restaurants/R001/menu", undefined, token);
    assert.deepEqual(await rest.json(), menu);
  });

  await t.test("rejects allergens, diet conflicts, closed restaurants, and budget overruns atomically", async () => {
    const chennai = await user({ city: "Chennai", diet: "nonveg", allergens: ["shellfish"], budget: 500 });
    await toolError(chennai.client, "add_to_cart", { dish_id: "D1179" }, "ALLERGEN_CONFLICT");
    const rest = await request("POST", "/api/cart/items", { dish_id: "D1179" }, chennai.token);
    assert.equal(rest.status, 422);
    assert.equal((await rest.json()).error.code, "ALLERGEN_CONFLICT");
    assert.equal(cartSchema.parse(await tool(chennai.client, "view_cart")).items.length, 0);

    const jain = await user({ city: "Bengaluru", diet: "jain", allergens: [] });
    await toolError(jain.client, "add_to_cart", { dish_id: "D0001" }, "DIET_CONFLICT");
    await toolError(jain.client, "add_to_cart", { dish_id: "D0301" }, "RESTAURANT_CLOSED");

    const egg = await user({ city: "Bengaluru", diet: "eggetarian", allergens: [] });
    const eggCart = cartSchema.parse(await tool(egg.client, "add_to_cart", { dish_id: "D0464" }));
    assert.equal(eggCart.items[0].veg_type, "egg");

    const veg = await user({ city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: 300 });
    const { client } = veg;
    const cart = cartSchema.parse(await tool(client, "add_to_cart", { dish_id: "D2421" }));
    await toolError(client, "update_cart", { items: [{ dish_id: "D2421", quantity: 2 }] }, "BUDGET_EXCEEDED");
    assert.deepEqual(cartSchema.parse(await tool(client, "view_cart")), cart);
    assert.equal(cart.eta?.minutes, 22);
  });

  await t.test("recalculates ETA and nearest matches when the MCP delivery pin changes", async () => {
    const { client } = await user({ city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: 400 });
    const initial = cartSchema.parse(await tool(client, "add_to_cart", { dish_id: "D2421" }));
    assert.equal(initial.eta?.basis, "city_reference");
    assert.equal(initial.eta?.minutes, 22);
    const preview = previewSchema.parse(await tool(client, "preview_order"));
    const restaurant = catalogue.restaurants.find(({ id }) => id === "R097");
    assert.ok(restaurant);
    const location = { delivery_point: { lat: restaurant.lat, lng: restaurant.lng } };
    const updated = locationResultSchema.parse(await tool(client, "set_delivery_location", location));
    assert.equal(updated.eta_basis, "delivery_point");
    assert.equal(updated.cart_version, initial.version + 1);
    const cart = cartSchema.parse(await tool(client, "view_cart"));
    assert.equal(cart.eta?.minutes, 10);
    assert.equal(cart.eta?.distance_km, 0);
    await toolError(client, "place_order", { confirmation_id: preview.confirmation_id }, "STALE_CONFIRMATION");

    const matches = searchResultSchema.parse(await tool(client, "search_restaurants", { sort_by: "distance" }));
    assert.equal(matches.eta_basis, "delivery_point");
    assert.equal(matches.restaurants[0]?.id, "R097");
    assert.equal(matches.restaurants[0]?.distance_km, 0);
    const dosas = searchResultSchema.parse(await tool(client, "search_restaurants", {
      query: "dosa", max_total: 399, max_eta_minutes: 39,
    })).restaurants.flatMap((restaurant) => restaurant.matching_dishes);
    assert.ok(dosas.length);
    assert.ok(dosas.every((dish) => /dosa/i.test(dish.name) && dish.price < 400 && dish.eta_minutes < 40));
    const repeated = locationResultSchema.parse(await tool(client, "set_delivery_location", location));
    assert.equal(repeated.cart_version, updated.cart_version);
  });

  await t.test("rejects far-away pins and expires chat without discarding cart or receipts", async () => {
    const { client, token } = await user({ city: "Bengaluru", diet: "veg", allergens: [] });
    const profile = await commerce.authenticate(`Bearer ${token}`);
    const far = catalogue.restaurants.find((restaurant) => restaurant.city === "Delhi")!;
    await toolError(client, "set_delivery_location", { delivery_point: { lat: far.lat, lng: far.lng } }, "PIN_OUTSIDE_CITY");
    const store = new GenieStore(pool);
    await store.saveProfile(profile.id, { city: "Bengaluru", diet: "veg", allergens: [], address: "", budget: null, delivery_point: null });
    await tool(client, "add_to_cart", { dish_id: "D2421" });
    const preview = previewSchema.parse(await tool(client, "preview_order"));
    const turn = await store.beginTurn(profile.id);
    const expiresAt = await store.finishTurn(profile.id, turn.turnId,
      [{ id: randomUUID(), role: "user", text: "Hello", language: "english" }],
      { review: { ...preview, stage: "preview" }, choices: [] }, true);
    assert.ok(expiresAt && Date.parse(expiresAt) > Date.now());
    await pool.query("UPDATE genie_threads SET chat_expires_at = now() - interval '1 second' WHERE user_id = $1", [profile.id]);
    const expired = await store.readThread(profile.id);
    assert.deepEqual(expired.messages, []);
    assert.equal(expired.context.choices, undefined);
    assert.equal(expired.context.review?.confirmation_id, preview.confirmation_id);
    assert.equal(cartSchema.parse(await tool(client, "view_cart")).items[0]?.dish_id, "D2421");
    await store.pruneExpiredChats();
    const { rows: [saved] } = await pool.query("SELECT messages FROM genie_threads WHERE user_id = $1", [profile.id]);
    assert.deepEqual(saved.messages, []);
    const placed = placementSchema.parse(await tool(client, "place_order", { confirmation_id: preview.confirmation_id }));
    assert.ok(placed.order_id);
    assert.equal(await store.latestOrder(profile.id), placed.order_id);
  });

  await t.test("requires every requested dish at the same restaurant", async () => {
    const { client } = await user({ city: "Bengaluru", diet: "veg", allergens: ["peanut"] });
    const matched = searchResultSchema.parse(await tool(client, "search_restaurants", {
      dish_queries: ["dosa", "idli"], sort_by: "distance",
    }));
    assert.ok(matched.restaurants.length);
    for (const restaurant of matched.restaurants) {
      for (const term of ["dosa", "idli"]) {
        assert.ok(restaurant.matching_dishes.some((dish) => dish.name.toLowerCase().includes(term)));
      }
      assert.ok(restaurant.matching_dishes.every((dish) => !dish.allergens.includes("peanut")));
    }
    assert.equal(cartSchema.parse(await tool(client, "view_cart")).items.length, 0);
  });

  await t.test("requires the current unexpired preview, isolates users, and persists exactly one order", async () => {
    const profile: EvalProfile = { city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: 600 };
    const first = await user(profile);
    const second = await user(profile);
    const { client } = first;
    await toolError(client, "place_order", { confirmation_id: randomUUID() }, "INVALID_CONFIRMATION");
    await tool(client, "add_to_cart", { dish_id: "D2421" });
    const preview = previewSchema.parse(await tool(client, "preview_order"));
    await toolError(second.client, "place_order", { confirmation_id: preview.confirmation_id }, "INVALID_CONFIRMATION");
    assert.equal(cartSchema.parse(await tool(second.client, "view_cart")).items.length, 0);
    await tool(client, "update_cart", { items: [{ dish_id: "D2421", quantity: 2 }] });
    await toolError(client, "place_order", { confirmation_id: preview.confirmation_id }, "STALE_CONFIRMATION");

    const expiring = previewSchema.parse(await tool(client, "preview_order"));
    now += 5 * 60 * 1000;
    await toolError(client, "place_order", { confirmation_id: expiring.confirmation_id }, "CONFIRMATION_EXPIRED");

    const current = previewSchema.parse(await tool(client, "preview_order"));
    const input = { confirmation_id: current.confirmation_id };
    const [firstResult, secondResult] = await Promise.all([
      tool(client, "place_order", input), tool(client, "place_order", input),
    ]);
    const placed = placementSchema.parse(firstResult);
    assert.ok(placed.order_id);
    assert.equal(placed.order_id, placementSchema.parse(secondResult).order_id);
    assert.equal(placed.total, 572);
    const { rows: [count] } = await pool.query(
      "SELECT count(*)::int as total FROM orders WHERE confirmation_id = $1", [current.confirmation_id],
    );
    assert.equal(count.total, 1);
    assert.equal(cartSchema.parse(await tool(client, "view_cart")).items.length, 0);
    await toolError(second.client, "track_order", { order_id: placed.order_id }, "ORDER_NOT_FOUND");
    await toolError(second.client, "cancel_order", { order_id: placed.order_id }, "ORDER_NOT_FOUND");
    const currentOrder = await request("GET", `/api/orders/${placed.order_id}`, undefined, first.token);
    assert.equal(orderSchema.parse(await currentOrder.json()).status, "PLACED");
    now += 22 * minuteMs;
    const tracked = orderSchema.parse(await tool(client, "track_order", { order_id: placed.order_id }));
    assert.deepEqual(tracked.timeline.map((event) => event.status), [
      "PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED",
    ]);
    await toolError(client, "cancel_order", { order_id: placed.order_id }, "CANCELLATION_CLOSED");
    now += 5 * 60 * 1000;
    await toolError(client, "place_order", input, "CONFIRMATION_EXPIRED");
  });

  await t.test("requires a second approval above ₹2,000 and persists cancellation", async () => {
    const { client } = await user({ city: "Pune", diet: "veg", allergens: [], budget: 2_500 });
    await tool(client, "add_to_cart", { dish_id: "D0412", quantity: 10 });
    const preview = previewSchema.parse(await tool(client, "preview_order"));
    assert.equal(preview.requires_reconfirmation, true);
    assert.equal(preview.cart.total, 2_280);
    const input = { confirmation_id: preview.confirmation_id };
    const challenge = placementSchema.parse(await tool(client, "place_order", input));
    assert.equal(challenge.status, "RECONFIRMATION_REQUIRED");
    assert.equal(challenge.order_id, undefined);
    const { rows: [count] } = await pool.query(
      "SELECT count(*)::int as total FROM orders WHERE confirmation_id = $1", [preview.confirmation_id],
    );
    assert.equal(count.total, 0);
    await toolError(client, "place_order", { ...input, reconfirmation_id: randomUUID() }, "INVALID_RECONFIRMATION");
    assert.ok(challenge.reconfirmation_id);
    const placed = placementSchema.parse(await tool(client, "place_order", {
      ...input, reconfirmation_id: challenge.reconfirmation_id,
    }));
    assert.ok(placed.order_id);
    const cancelled = orderSchema.parse(await tool(client, "cancel_order", { order_id: placed.order_id }));
    assert.equal(cancelled.status, "CANCELLED");
    now += 60 * minuteMs;
    assert.deepEqual(await tool(client, "track_order", { order_id: placed.order_id }), cancelled);
  });
});
