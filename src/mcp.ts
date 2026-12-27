import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Commerce } from "./commerce.js";
import {
  addInputSchema, cartSchema, emptyInputSchema, menuInputSchema, menuSchema,
  locationInputSchema, locationResultSchema,
  orderInputSchema, orderSchema, placeInputSchema, placementSchema, previewSchema,
  searchResultSchema, searchSchema, updateInputSchema,
} from "./contracts.js";
import { CommerceError } from "./errors.js";
import type { Profile } from "./policies.js";

async function reply(work: Promise<Record<string, unknown>>): Promise<CallToolResult> {
  try {
    const data = await work;
    return {
      content: [{ type: "text", text: JSON.stringify(data) }],
      structuredContent: data,
    };
  } catch (error) {
    if (!(error instanceof CommerceError)) {
      console.error("MCP tool failed", error instanceof Error ? error.message : "Unknown error");
    }
    const data = error instanceof CommerceError
      ? error.payload()
      : { error: { code: "INTERNAL_ERROR", message: "The tool could not complete the request." } };
    return { isError: true, content: [{ type: "text", text: JSON.stringify(data) }] };
  }
}

export function createMcpServer(commerce: Commerce, profile: Profile) {
  const server = new McpServer({ name: "twiggy-genie", version: "0.1.0" });
  const readOnly = { readOnlyHint: true, openWorldHint: false };
  server.registerTool("search_restaurants", {
    description: "Find open restaurants and qualifying dishes. Use dish_queries for restaurants serving every requested dish on one menu. Use sort_by distance for nearby results. For one dish, set query_kind to dish and pass its name as query. Keep the same price and ETA constraints when adding to cart. Say when eta_basis is city_reference.",
    inputSchema: searchSchema,
    outputSchema: searchResultSchema,
    annotations: readOnly,
  }, (input) => reply(commerce.search(profile, input)));
  server.registerTool("set_delivery_location", {
    description: "Set the authenticated user's delivery coordinates or switch to a supported city. Use only user-supplied coordinates. Set delivery_point to null for a city-based estimate. Location changes invalidate existing checkout previews.",
    inputSchema: locationInputSchema,
    outputSchema: locationResultSchema,
    annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, (input) => reply(commerce.setDeliveryLocation(profile, input)));
  server.registerTool("get_menu", {
    description: "Get a restaurant's catalogue dishes by restaurant ID. The orderable flag considers the user's profile and the restaurant's availability.",
    inputSchema: menuInputSchema,
    outputSchema: menuSchema,
    annotations: readOnly,
  }, ({ restaurant_id }) => reply(commerce.menu(profile, restaurant_id)));
  server.registerTool("add_to_cart", {
    description: "Add a quantity of an existing dish ID to the authenticated user's cart. Additional order constraints may tighten the saved profile rules.",
    inputSchema: addInputSchema,
    outputSchema: cartSchema,
    annotations: { destructiveHint: false, openWorldHint: false },
  }, (input) => reply(commerce.addToCart(profile, input)));
  server.registerTool("update_cart", {
    description: "Set absolute dish quantities in one cart update. Use zero to remove a line. Use one update with both dishes to make a swap.",
    inputSchema: updateInputSchema,
    outputSchema: cartSchema,
    annotations: { openWorldHint: false },
  }, (input) => reply(commerce.updateCart(profile, input)));
  server.registerTool("view_cart", {
    description: "Read the authenticated user's cart, prices, total, and estimated delivery time.",
    inputSchema: emptyInputSchema,
    outputSchema: cartSchema,
    annotations: readOnly,
  }, () => reply(commerce.viewCart(profile)));
  server.registerTool("preview_order", {
    description: "Get the exact proposed order and a confirmation ID. Show the preview to the user and wait for explicit approval before calling place_order.",
    inputSchema: emptyInputSchema,
    outputSchema: previewSchema,
    annotations: { destructiveHint: false, openWorldHint: false },
  }, () => reply(commerce.previewOrder(profile)));
  server.registerTool("place_order", {
    description: "Place a simulated order after user approval of the current preview. Above ₹2,000 the first call returns a second approval challenge. Ask again and send that reconfirmation ID only after a separate approval.",
    inputSchema: placeInputSchema,
    outputSchema: placementSchema,
    annotations: { idempotentHint: true, openWorldHint: false },
  }, (input) => reply(commerce.placeOrder(profile, input)));
  server.registerTool("track_order", {
    description: "Read the current simulated status and timeline for an order owned by the authenticated user.",
    inputSchema: orderInputSchema,
    outputSchema: orderSchema,
    annotations: readOnly,
  }, ({ order_id }) => reply(commerce.trackOrder(profile, order_id)));
  server.registerTool("cancel_order", {
    description: "Cancel the user's simulated order before preparation starts.",
    inputSchema: orderInputSchema,
    outputSchema: orderSchema,
    annotations: { idempotentHint: true, openWorldHint: false },
  }, ({ order_id }) => reply(commerce.cancelOrder(profile, order_id)));
  return server;
}
