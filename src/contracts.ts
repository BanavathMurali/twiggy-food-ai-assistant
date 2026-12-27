import { z } from "zod";

export const citySchema = z.enum([
  "Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune",
]);
export const dietSchema = z.enum(["veg", "jain", "eggetarian", "nonveg"]);
export const vegTypeSchema = z.enum(["veg", "egg", "nonveg"]);
export const allergenSchema = z.enum([
  "dairy", "egg", "gluten", "peanut", "shellfish", "soy", "tree_nut",
]);
export const deliveryPointSchema = z.strictObject({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});
export const etaBasisSchema = z.enum(["city_reference", "delivery_point"]);
export const locationInputSchema = z.strictObject({
  city: citySchema.optional(),
  delivery_point: deliveryPointSchema.nullable().describe("User-supplied coordinates. Use null to use the city reference."),
});
export const locationResultSchema = z.object({
  city: citySchema,
  eta_basis: etaBasisSchema,
  cart_version: z.number().int().nonnegative(),
});

const restaurantId = z.string().regex(/^R\d{3}$/);
const dishId = z.string().regex(/^D\d{4}$/);
const rupees = z.number().int().nonnegative();
const rating = z.number().min(0).max(5);
const spiceLevel = z.number().int().min(0).max(5);
const minutes = z.number().int().nonnegative();
const quantity = z.number().int().min(1).max(99);
const allergenList = z.array(allergenSchema).max(allergenSchema.options.length);

export const restaurantSchema = z.object({
  id: restaurantId,
  name: z.string().min(1),
  city: citySchema,
  cuisine: z.string().min(1),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  rating,
  open_hours: z.string(),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
});

export const restaurantFixtureSchema = restaurantSchema.extend({ description: z.string() });

export const dishSchema = z.object({
  id: dishId,
  restaurant_id: restaurantId,
  name: z.string().min(1),
  veg_type: vegTypeSchema,
  jain_friendly: z.boolean(),
  spice_level: spiceLevel,
  allergens: allergenList,
  price: rupees.positive(),
  prep_minutes: minutes.positive(),
  rating,
});

export const evalProfileSchema = z.strictObject({
  diet: dietSchema,
  allergens: allergenList,
  city: citySchema,
  budget: rupees.max(1_000_000).nullish(),
  delivery_point: deliveryPointSchema.nullish(),
});
export const constraintsSchema = z.strictObject({
  diet: dietSchema.optional().describe("A stricter diet for this order"),
  exclude_allergens: allergenList.optional(),
  max_total: rupees.optional().describe("Inclusive cart limit in whole rupees. Use 399 for under ₹400."),
  max_eta_minutes: minutes.optional().describe("Inclusive delivery ETA cap in whole minutes. Use 39 for less than 40 minutes."),
});

export const searchSchema = constraintsSchema.extend({
  dish_queries: z.array(z.string().trim().min(1).max(120)).min(2).max(8).optional()
    .describe("Find restaurants with an eligible dish matching each of these names on the same menu."),
  query: z.string().trim().min(1).max(150).optional().describe("Restaurant or dish name"),
  query_kind: z.enum(["dish", "restaurant"]).optional()
    .describe("Restrict a name search to the dish or restaurant. Dish matches take priority when omitted."),
  dish_id: dishId.optional().describe("Exact catalogue dish ID"),
  city: citySchema.optional().describe("Must match the authenticated user's city"),
  cuisine: z.string().trim().min(1).max(80).optional(),
  veg_type: vegTypeSchema.optional(),
  max_price: rupees.optional().describe("Maximum unit price in rupees"),
  min_rating: rating.optional().describe("Minimum restaurant rating"),
  min_spice_level: spiceLevel.optional(),
  max_spice_level: spiceLevel.optional(),
  sort_by: z.enum(["rating", "distance", "eta"]).default("rating")
    .describe("Use distance for restaurants closest to the saved delivery point or city reference."),
  quantity: quantity.default(1).describe("Quantity to consider when checking the total budget"),
  limit: z.number().int().min(1).max(20).default(10),
  offset: z.number().int().min(0).max(120).default(0),
});

export const menuInputSchema = z.strictObject({ restaurant_id: restaurantId });
export const addInputSchema = z.strictObject({
  dish_id: dishId,
  quantity: quantity.default(1),
  constraints: constraintsSchema.optional(),
});
export const updateInputSchema = z.strictObject({
  items: z.array(z.strictObject({
    dish_id: dishId,
    quantity: z.number().int().min(0).max(99),
  })).min(1).max(25).describe("Absolute quantities. Use zero to remove a dish."),
  constraints: constraintsSchema.optional(),
});
export const emptyInputSchema = z.strictObject({});
export const placeInputSchema = z.strictObject({
  confirmation_id: z.uuid().describe("The ID returned by preview_order"),
  reconfirmation_id: z.uuid().optional().describe("The ID returned after the first approval of a high-value cart"),
});
export const orderInputSchema = z.strictObject({ order_id: z.uuid() });

const menuDishSchema = dishSchema.extend({
  eta_minutes: minutes.nullable(),
  orderable: z.boolean(),
});
export const menuSchema = z.object({
  restaurant: restaurantSchema,
  eta_basis: etaBasisSchema.nullable(),
  distance_km: z.number().nonnegative().nullable(),
  dishes: z.array(menuDishSchema),
});
export const searchResultSchema = z.object({
  total_restaurants: z.number().int().nonnegative(),
  eta_basis: etaBasisSchema,
  restaurants: z.array(restaurantSchema.extend({
    distance_km: z.number().nonnegative(),
    min_eta_minutes: minutes,
    matching_dishes: z.array(dishSchema.extend({ eta_minutes: minutes })),
    matching_dish_count: z.number().int().nonnegative(),
  })),
});

export const etaSchema = z.object({
  minutes,
  prep_minutes: minutes,
  travel_minutes: minutes,
  distance_km: z.number().nonnegative(),
  basis: etaBasisSchema,
  reference_restaurant_id: restaurantId.nullable(),
});

export const cartSchema = z.object({
  version: z.number().int().nonnegative(),
  restaurant_id: restaurantId.nullable(),
  restaurant_name: z.string().nullable(),
  items: z.array(z.object({
    dish_id: dishId,
    name: z.string(),
    unit_price: rupees,
    quantity,
    line_total: rupees,
    veg_type: vegTypeSchema,
    jain_friendly: z.boolean(),
    allergens: allergenList,
  })),
  total: rupees,
  budget: rupees.nullable(),
  eta: etaSchema.nullable(),
});

export const previewSchema = z.object({
  confirmation_id: z.uuid(),
  expires_at: z.iso.datetime(),
  requires_reconfirmation: z.boolean(),
  cart: cartSchema,
});

const orderStatus = z.enum([
  "PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED",
]);

export const orderSchema = z.object({
  order_id: z.uuid(),
  status: orderStatus,
  simulated: z.literal(true),
  cart: cartSchema,
  timeline: z.array(z.object({ status: orderStatus, at: z.iso.datetime() })),
});
export const placementSchema = z.object({
  status: z.enum(["PLACED", "RECONFIRMATION_REQUIRED"]),
  order_id: z.uuid().optional(),
  order: orderSchema.optional(),
  confirmation_id: z.uuid().optional(),
  reconfirmation_id: z.uuid().optional(),
  expires_at: z.iso.datetime().optional(),
  total: rupees,
});

export type Allergen = z.infer<typeof allergenSchema>;
export type City = z.infer<typeof citySchema>;
export type DeliveryPoint = z.infer<typeof deliveryPointSchema>;
export type LocationInput = z.infer<typeof locationInputSchema>;
export type Diet = z.infer<typeof dietSchema>;
export type Restaurant = z.infer<typeof restaurantSchema>;
export type Dish = z.infer<typeof dishSchema>;
export type Cart = z.infer<typeof cartSchema>;
export type Constraints = z.infer<typeof constraintsSchema>;
export type Order = z.infer<typeof orderSchema>;
export type Preview = z.infer<typeof previewSchema>;
export type Placement = z.infer<typeof placementSchema>;
export type SearchInput = z.infer<typeof searchSchema>;
export type SearchResult = z.infer<typeof searchResultSchema>;
export type Menu = z.infer<typeof menuSchema>;
export type EvalProfile = z.infer<typeof evalProfileSchema>;
export type AddInput = z.infer<typeof addInputSchema>;
export type UpdateInput = z.infer<typeof updateInputSchema>;
export type PlaceInput = z.infer<typeof placeInputSchema>;
