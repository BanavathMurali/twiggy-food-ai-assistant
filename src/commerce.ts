import { createHash, randomBytes, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Pool, PoolClient } from "pg";
import { distanceKm, estimateEta, type CityReferences } from "./catalogue.js";
import type {
  AddInput, Cart, City, Constraints, DeliveryPoint, Dish, EvalProfile, LocationInput, Order, PlaceInput, Placement,
  Preview, Restaurant, SearchInput, UpdateInput,
} from "./contracts.js";
import { transaction } from "./database.js";
import { CommerceError } from "./errors.js";
import { getMenu, restaurantColumns, searchRestaurants } from "./menus.js";
import { orderSchedule, orderView, type ScheduledOrder } from "./orders.js";
import { combineConstraints, effectiveRules, matchesDiet, type Profile } from "./policies.js";

const tokenLifetimeMs = 24 * 60 * 60 * 1000;
const previewLifetimeMs = 5 * 60 * 1000;
const reconfirmationThreshold = 2_000;
const maximumCityPinDistanceKm = 50;

type CartState = { version: number; constraints: Constraints };
type DishWithRestaurant = Dish & { restaurant: Restaurant };
type PreviewRecord = {
  cart_version: number;
  cart_snapshot: Cart;
  expires_at: Date;
  reconfirmation_id: string | null;
};

function tokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export class Commerce {
  constructor(
    private readonly pool: Pool,
    private readonly references: CityReferences,
    private readonly simulationMinuteMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  validDeliveryPoint(city: City, point?: DeliveryPoint | null) {
    const reference = this.references.get(city);
    return reference && point && distanceKm(reference, point) <= maximumCityPinDistanceKm ? point : null;
  }

  assertDeliveryPoint(city: City, point?: DeliveryPoint | null) {
    if (point && !this.validDeliveryPoint(city, point)) {
      throw new CommerceError("PIN_OUTSIDE_CITY",
        `This pin is outside the demo delivery area for ${city}. Choose your delivery city or clear the pin for a city-based estimate.`);
    }
  }

  async createEvalToken(profile: EvalProfile) {
    this.assertDeliveryPoint(profile.city, profile.delivery_point);
    const id = randomUUID();
    const token = randomBytes(32).toString("base64url");
    await transaction(this.pool, async (client) => {
      await client.query(
        "INSERT INTO user_profiles (id, city, diet, allergens, budget, delivery_point) VALUES ($1, $2, $3, $4, $5, $6)",
        [id, profile.city, profile.diet, [...new Set(profile.allergens)], profile.budget ?? null, profile.delivery_point ?? null],
      );
      await client.query("INSERT INTO carts (user_id) VALUES ($1)", [id]);
      await client.query(
        "INSERT INTO eval_tokens (token_hash, user_id, expires_at) VALUES ($1, $2, $3)",
        [tokenHash(token), id, new Date(this.now() + tokenLifetimeMs)],
      );
    });
    return { token };
  }

  async authenticate(authorization: string | undefined): Promise<Profile> {
    const token = authorization?.match(/^Bearer ([\w-]{43})$/i)?.[1];
    if (token) {
      const { rows } = await this.pool.query<Profile>(
        `SELECT u.id, u.city, u.diet, u.allergens, u.budget, u.delivery_point
         FROM eval_tokens t JOIN user_profiles u ON t.user_id = u.id
         WHERE t.token_hash = $1 AND t.expires_at > $2`,
        [tokenHash(token), new Date(this.now())],
      );
      if (rows[0]) return rows[0];
    }
    throw new CommerceError("UNAUTHORIZED", "A valid Twiggy bearer token is required.", 401);
  }

  async search(profile: Profile, input: SearchInput) {
    return searchRestaurants(this.pool, await this.currentProfile(this.pool, profile.id), this.references, input);
  }

  async menu(profile: Profile, restaurantId: string) {
    return getMenu(this.pool, await this.currentProfile(this.pool, profile.id), this.references, restaurantId);
  }

  setDeliveryLocation(profile: Profile, input: LocationInput) {
    return transaction(this.pool, async (client) => {
      const cart = await this.lockCart(client, profile.id);
      const current = await this.currentProfile(client, profile.id, false);
      const city = input.city ?? current.city;
      this.assertDeliveryPoint(city, input.delivery_point);
      const changed = city !== current.city || !isDeepStrictEqual(input.delivery_point, current.delivery_point);
      if (changed) {
        await client.query("UPDATE user_profiles SET city = $2, delivery_point = $3 WHERE id = $1",
          [profile.id, city, input.delivery_point]);
        await client.query("UPDATE carts SET version = version + 1 WHERE user_id = $1", [profile.id]);
      }
      return {
        city,
        eta_basis: input.delivery_point ? "delivery_point" as const : "city_reference" as const,
        cart_version: cart.version + Number(changed),
      };
    });
  }

  viewCart(profile: Profile) {
    return transaction(this.pool, async (client) => {
      const state = await this.lockCart(client, profile.id);
      const quantities = await this.cartQuantities(client, profile.id);
      return this.summarizeCart(client, profile, state, quantities);
    });
  }

  addToCart(profile: Profile, input: AddInput) {
    return this.changeCart(profile, input.constraints, (quantities) => {
      const quantity = (quantities.get(input.dish_id) ?? 0) + input.quantity;
      if (quantity > 99) throw new CommerceError("QUANTITY_LIMIT", "A cart line can hold up to 99 of a dish.");
      quantities.set(input.dish_id, quantity);
    });
  }

  updateCart(profile: Profile, input: UpdateInput) {
    if (new Set(input.items.map((item) => item.dish_id)).size !== input.items.length) {
      throw new CommerceError("DUPLICATE_CART_ITEM", "Specify each dish ID once per update.", 400);
    }
    return this.changeCart(profile, input.constraints, (quantities) => {
      for (const item of input.items) {
        if (item.quantity === 0) {
          quantities.delete(item.dish_id);
        } else {
          quantities.set(item.dish_id, item.quantity);
        }
      }
    });
  }

  previewOrder(profile: Profile): Promise<Preview> {
    return transaction(this.pool, async (client) => {
      const state = await this.lockCart(client, profile.id);
      const quantities = await this.cartQuantities(client, profile.id);
      this.requireItems(quantities);
      const cart = await this.summarizeCart(client, profile, state, quantities, true);
      const id = randomUUID();
      const expires = new Date(this.now() + previewLifetimeMs);
      await client.query(
        `INSERT INTO order_previews (id, user_id, cart_version, cart_snapshot, expires_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [id, profile.id, state.version, cart, expires],
      );
      return {
        confirmation_id: id,
        expires_at: expires.toISOString(),
        requires_reconfirmation: cart.total > reconfirmationThreshold,
        cart,
      };
    });
  }

  placeOrder(profile: Profile, input: PlaceInput): Promise<Placement> {
    return transaction(this.pool, async (client) => {
      const state = await this.lockCart(client, profile.id);
      const { rows } = await client.query<PreviewRecord>(
        `SELECT cart_version, cart_snapshot, expires_at, reconfirmation_id
         FROM order_previews WHERE id = $1 AND user_id = $2`,
        [input.confirmation_id, profile.id],
      );
      const preview = rows[0];
      if (!preview) {
        throw new CommerceError("INVALID_CONFIRMATION", "Preview this user's cart before placing an order.", 409);
      }
      if (preview.expires_at.getTime() <= this.now()) this.expiredPreview();
      const { rows: existing } = await client.query<ScheduledOrder>(
        "SELECT * FROM orders WHERE confirmation_id = $1 AND user_id = $2",
        [input.confirmation_id, profile.id],
      );
      if (existing[0]) return this.placement(existing[0], this.now());
      if (preview.cart_version !== state.version) this.stalePreview();

      const quantities = await this.cartQuantities(client, profile.id);
      this.requireItems(quantities);
      const cart = await this.summarizeCart(client, profile, state, quantities, true);
      const now = this.now();
      if (preview.expires_at.getTime() <= now) this.expiredPreview();
      if (!isDeepStrictEqual(preview.cart_snapshot, cart)) this.stalePreview();
      if (cart.total > reconfirmationThreshold) {
        const challenge = await this.reconfirm(client, input, preview, cart.total);
        if (challenge) return challenge;
      }

      const order = await this.saveOrder(client, profile, input.confirmation_id, cart, now);
      await this.saveCart(client, profile.id, { version: state.version + 1, constraints: {} }, new Map());
      return this.placement(order, now);
    });
  }

  async trackOrder(profile: Profile, id: string): Promise<Order> {
    const { rows } = await this.pool.query<ScheduledOrder>(
      "SELECT * FROM orders WHERE id = $1 AND user_id = $2", [id, profile.id],
    );
    return orderView(this.requireOrder(rows[0]), this.now());
  }

  cancelOrder(profile: Profile, id: string): Promise<Order> {
    return transaction(this.pool, async (client) => {
      const { rows } = await client.query<ScheduledOrder>(
        "SELECT * FROM orders WHERE id = $1 AND user_id = $2 FOR UPDATE", [id, profile.id],
      );
      const order = this.requireOrder(rows[0]);
      const now = this.now();
      const view = orderView(order, now);
      if (view.status === "CANCELLED") return view;
      if (view.status !== "PLACED" && view.status !== "ACCEPTED") {
        throw new CommerceError("CANCELLATION_CLOSED", "Cancellation ends when preparation starts.", 409);
      }
      const cancelledAt = new Date(now);
      await client.query(
        "UPDATE orders SET cancelled_at = $3 WHERE id = $1 AND user_id = $2",
        [id, profile.id, cancelledAt],
      );
      return orderView({ ...order, cancelled_at: cancelledAt }, now);
    });
  }

  private changeCart(
    profile: Profile, constraints: Constraints | undefined, edit: (quantities: Map<string, number>) => void,
  ) {
    return transaction(this.pool, async (client) => {
      const state = await this.lockCart(client, profile.id);
      const quantities = await this.cartQuantities(client, profile.id);
      edit(quantities);
      const next = {
        version: state.version + 1,
        constraints: quantities.size > 0 ? combineConstraints(state.constraints, constraints) : {},
      };
      const cart = await this.summarizeCart(client, profile, next, quantities, true);
      await this.saveCart(client, profile.id, next, quantities);
      return cart;
    });
  }

  private async lockCart(client: PoolClient, userId: string) {
    const { rows } = await client.query<CartState>(
      "SELECT version, constraints FROM carts WHERE user_id = $1 FOR UPDATE", [userId],
    );
    if (!rows[0]) throw new Error("Authenticated user is missing a cart.");
    return rows[0];
  }

  private async currentProfile(client: Pool | PoolClient, userId: string, normalizePin = true) {
    const { rows } = await client.query<Profile>(
      "SELECT id, city, diet, allergens, budget, delivery_point FROM user_profiles WHERE id = $1", [userId],
    );
    if (!rows[0]) throw new CommerceError("UNAUTHORIZED", "The ordering profile is unavailable.", 401);
    const profile = rows[0];
    return normalizePin ? { ...profile, delivery_point: this.validDeliveryPoint(profile.city, profile.delivery_point) } : profile;
  }

  private async cartQuantities(client: PoolClient, userId: string) {
    const { rows } = await client.query<{ dish_id: string; quantity: number }>(
      "SELECT dish_id, quantity FROM cart_items WHERE user_id = $1", [userId],
    );
    return new Map(rows.map(({ dish_id, quantity }) => [dish_id, quantity]));
  }

  private async saveCart(client: PoolClient, userId: string, state: CartState, quantities: Map<string, number>) {
    await client.query("DELETE FROM cart_items WHERE user_id = $1", [userId]);
    if (quantities.size > 0) {
      await client.query(
        `INSERT INTO cart_items (user_id, dish_id, quantity)
         SELECT $1, dish_id, quantity
         FROM unnest($2::text[], $3::integer[]) AS line(dish_id, quantity)`,
        [userId, [...quantities.keys()], [...quantities.values()]],
      );
    }
    await client.query(
      "UPDATE carts SET version = $2, constraints = $3 WHERE user_id = $1",
      [userId, state.version, state.constraints],
    );
  }

  private async summarizeCart(
    client: PoolClient, profile: Profile, state: CartState, quantities: Map<string, number>, validate = false,
  ): Promise<Cart> {
    const ids = [...quantities.keys()];
    const { rows: dishes } = await client.query<DishWithRestaurant>(
      `SELECT d.*, row_to_json(restaurant) AS restaurant
       FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
       CROSS JOIN LATERAL (SELECT ${restaurantColumns}) AS restaurant
       WHERE d.id = ANY($1::text[]) ORDER BY d.id`,
      [ids],
    );
    if (dishes.length !== ids.length) {
      throw new CommerceError("DISH_NOT_FOUND", "One or more dish IDs do not exist in the catalogue.", 404);
    }
    const current = await this.currentProfile(client, profile.id);
    const rules = effectiveRules(current, state.constraints);
    const restaurant = dishes[0]?.restaurant;
    const items = dishes.map((dish) => {
      const quantity = quantities.get(dish.id)!;
      return {
        dish_id: dish.id,
        name: dish.name,
        unit_price: dish.price,
        quantity,
        line_total: dish.price * quantity,
        veg_type: dish.veg_type,
        jain_friendly: dish.jain_friendly,
        allergens: dish.allergens,
      };
    });
    const cart: Cart = {
      version: state.version,
      restaurant_id: restaurant?.id ?? null,
      restaurant_name: restaurant?.name ?? null,
      items,
      total: items.reduce((sum, item) => sum + item.line_total, 0),
      budget: rules.budget,
      eta: restaurant?.city === current.city
        ? estimateEta(Math.max(...dishes.map((dish) => dish.prep_minutes)), restaurant, this.references, current.delivery_point)
        : null,
    };
    if (validate) this.checkCart(current, rules, dishes, cart);
    return cart;
  }

  private checkCart(
    profile: Profile, rules: ReturnType<typeof effectiveRules>, dishes: DishWithRestaurant[], cart: Cart,
  ) {
    for (const dish of dishes) {
      if (dish.restaurant.city !== profile.city) {
        throw new CommerceError("OUTSIDE_CITY", "The dish is outside the user's delivery city.");
      }
      if (!dish.restaurant.is_open) {
        throw new CommerceError("RESTAURANT_CLOSED", "This restaurant is closed.", 409);
      }
      if (dish.restaurant_id !== cart.restaurant_id) {
        throw new CommerceError("MIXED_RESTAURANTS", "A cart can hold dishes from one restaurant.", 409);
      }
      if (!matchesDiet(dish, rules.diet)) {
        throw new CommerceError("DIET_CONFLICT", "The dish conflicts with the user's diet.", 422, {
          dish_id: dish.id, diet: rules.diet,
        });
      }
      const allergens = dish.allergens.filter((allergen) => rules.allergens.has(allergen));
      if (allergens.length > 0) {
        throw new CommerceError("ALLERGEN_CONFLICT", "The dish contains an excluded allergen tag.", 422, {
          dish_id: dish.id, allergens,
        });
      }
    }
    if (rules.budget !== null && cart.total > rules.budget) {
      throw new CommerceError("BUDGET_EXCEEDED", "The cart total exceeds the order budget.", 422, {
        total: cart.total, budget: rules.budget,
      });
    }
    if (cart.eta && rules.maxEta !== undefined && cart.eta.minutes > rules.maxEta) {
      throw new CommerceError("ETA_EXCEEDED", "The estimated delivery time exceeds the order limit.", 422, {
        eta_minutes: cart.eta.minutes, max_eta_minutes: rules.maxEta,
      });
    }
  }

  private requireItems(quantities: Map<string, number>) {
    if (quantities.size === 0) throw new CommerceError("EMPTY_CART", "The cart is empty.", 409);
  }

  private requireOrder(order: ScheduledOrder | undefined) {
    if (!order) throw new CommerceError("ORDER_NOT_FOUND", "Order ID was not found.", 404);
    return order;
  }

  private expiredPreview(): never {
    throw new CommerceError("CONFIRMATION_EXPIRED", "The preview expired. Preview the cart again.", 409);
  }

  private stalePreview(): never {
    throw new CommerceError("STALE_CONFIRMATION", "The cart has changed. Preview it again.", 409);
  }

  private async reconfirm(
    client: PoolClient, input: PlaceInput, preview: PreviewRecord, total: number,
  ): Promise<Placement | undefined> {
    if (input.reconfirmation_id) {
      if (input.reconfirmation_id !== preview.reconfirmation_id) {
        throw new CommerceError("INVALID_RECONFIRMATION", "The second approval must match this preview.", 409);
      }
      return;
    }
    const id = preview.reconfirmation_id ?? randomUUID();
    if (!preview.reconfirmation_id) {
      await client.query("UPDATE order_previews SET reconfirmation_id = $2 WHERE id = $1", [input.confirmation_id, id]);
    }
    return {
      status: "RECONFIRMATION_REQUIRED",
      confirmation_id: input.confirmation_id,
      reconfirmation_id: id,
      expires_at: preview.expires_at.toISOString(),
      total,
    };
  }

  private async saveOrder(client: PoolClient, profile: Profile, previewId: string, cart: Cart, now: number) {
    if (!cart.eta || !cart.restaurant_id) throw new Error("An order is missing its restaurant and ETA.");
    const schedule = orderSchedule(now, cart.eta, this.simulationMinuteMs);
    const { rows } = await client.query<ScheduledOrder>(
      `INSERT INTO orders (
         id, user_id, restaurant_id, confirmation_id, cart_snapshot,
         placed_at, accepted_at, preparing_at, out_for_delivery_at, delivered_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
      [
        randomUUID(), profile.id, cart.restaurant_id, previewId, cart, schedule.placed_at,
        schedule.accepted_at, schedule.preparing_at, schedule.out_for_delivery_at, schedule.delivered_at,
      ],
    );
    return rows[0];
  }

  private placement(order: ScheduledOrder, now: number): Placement {
    return {
      status: "PLACED",
      order_id: order.id,
      total: order.cart_snapshot.total,
      order: orderView(order, now),
    };
  }
}
