import { cartSchema, orderSchema, placementSchema, previewSchema, searchResultSchema, type Cart, type Constraints } from "../contracts.js";
import { CommerceError } from "../errors.js";
import type { Profile } from "../policies.js";
import type { GenieClient } from "./client.js";
import type { ChatInput, DishChoice, GenieEvent, Language, Review } from "./contracts.js";
import { interpretWithModel, normalize, type IntentReader, type ModelConfig, type SearchIntent } from "./intent.js";
import type { ThreadContext } from "./store.js";

type TurnReply = { text: string; choices?: DishChoice[] };
const money = (amount: number) => `₹${amount.toLocaleString("en-IN")}`;
const statusName = (status: string) => status.toLowerCase().replaceAll("_", " ");

export class GenieTurn {
  constructor(
    private readonly mcp: GenieClient,
    private readonly profile: Profile,
    private readonly intents: IntentReader,
    private readonly language: Language,
    readonly context: ThreadContext,
    private readonly emit: (event: GenieEvent) => void,
    private readonly model?: ModelConfig,
  ) {}

  private line(english: string, hinglish: string) {
    return this.language === "hinglish" ? hinglish : english;
  }

  async run(input: ChatInput): Promise<TurnReply> {
    try {
      if (input.kind === "select") {
        const choice = this.context.choices?.find((item) => item.id === input.dish_id);
        if (!choice) return { text: this.line("Please choose an option from the latest search.", "Latest search से एक option चुनिए।") };
        return await this.add(choice.id, choice.quantity, this.context.choice_constraints);
      }
      if (input.kind === "catalogue_add") return await this.add(input.dish_id, 1, input.constraints);
      if (input.kind === "quantity") {
        return await this.changeQuantity(input.quantity, input.dish_id);
      }
      if (input.kind === "preview") return await this.preview();
      if (input.kind === "approve") return await this.approve(input.approval);
      if (input.kind === "cancel") return await this.track(true, input.order_id);

      const phrasing = normalize(input.text);
      if (/^(?:let s |lets |can we )?(?:go )?back to (?:my |the )?(?:order|cart)$/.test(phrasing)) {
        return await this.preview();
      }
      if (/^(?:(?:yes|yeah|okay|sure) )?(?:(?:you can|please) )?(?:select|choose|pick|i ll take|go with)\b/.test(phrasing)
          && this.context.choices?.length) {
        const matches = this.context.choices.filter((choice) => phrasing.includes(normalize(choice.name)));
        if (matches.length === 1) {
          const [choice] = matches;
          return await this.add(choice.id, choice.quantity, this.context.choice_constraints);
        }
        return { text: this.line("Which of the dishes I just showed would you like? You can also tap it to select it.",
          "अभी दिखाए हुए options में से कौन-सी dish चाहिए? उसे tap भी कर सकते हैं।") };
      }

      let intent = this.intents.read(input.text, Boolean(this.context.review));
      if (intent.kind === "clarify" && this.model) {
        const interpreted = await interpretWithModel(this.model, input.text);
        if (interpreted?.kind === "conversation") return { text: interpreted.reply };
        intent = interpreted ?? intent;
      }
      switch (intent.kind) {
        case "greeting":
          return { text: this.line("Hi! I can help find a restaurant or pick up where you left off with your cart.",
            "नमस्ते! मैं restaurant ढूँढने या आपके cart से आगे बढ़ने में मदद कर सकता हूँ।") };
        case "approve":
          return await this.approve(input.approval);
        case "decline":
          this.review(null);
          return { text: this.line("Okay. Your cart is available if you change your mind.", "ठीक है। आपका cart यहीं है।") };
        case "preview":
          return await this.preview();
        case "quantity":
          return await this.changeQuantity(intent.quantity, undefined, intent.query, intent.constraints, intent.multiplier);
        case "track":
          return await this.track(false, input.text.match(/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/i)?.[0]);
        case "cancel":
          return await this.track(true, input.text.match(/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/i)?.[0]);
        case "view": {
          const cart = await this.cart();
          return { text: cart.items.length
            ? this.line(`Your cart has ${cart.items.length} item type(s), totaling ${money(cart.total)}.`,
              `Cart में ${cart.items.length} तरह की items हैं। Total ${money(cart.total)} है।`)
            : this.line("Your cart is empty. What would you like to look for?", "Cart खाली है। क्या ढूँढूँ?") };
        }
        case "unsupported_diet":
          this.review(null);
          return { text: this.line("The catalogue records vegetarian and allergen tags. Which ingredients should I exclude for you?",
            "Catalogue में veg और allergen tags हैं। मैं कौन-से ingredients exclude करूँ?") };
        case "unsupported_allergen":
          this.review(null);
          return { text: this.line("I can verify the catalogue tags for dairy, egg, gluten, peanut, shellfish, soy, and tree nuts. Your allergy needs clarification before I can suggest a dish.",
            "Catalogue में dairy, egg, gluten, peanut, shellfish, soy और tree nut tags हैं। Dish सुझाने से पहले आपकी allergy clarify करनी होगी।") };
        case "clarify":
          return { text: this.line("What would you like me to look for, a dish or a cuisine?", "आप क्या चाहेंगे, कोई dish या cuisine?") };
        default:
          return await this.search(intent);
      }
    } catch (error) {
      if (!(error instanceof CommerceError)) throw error;
      if (input.kind !== "message" && input.kind !== "select") {
        this.emit({ type: "action_error", message: this.explain(error, false) });
        return { text: "" };
      }
      return { text: this.explain(error) };
    }
  }

  private review(review: Review | null) {
    this.context.review = review;
    this.emit({ type: "review", review });
  }

  private async cart() {
    const cart = await this.mcp.call("view_cart", cartSchema);
    this.emit({ type: "cart", cart });
    return cart;
  }

  private async add(dishId: string, quantity: number, constraints?: Constraints) {
    this.review(null);
    const cart = await this.mcp.call("add_to_cart", cartSchema, { dish_id: dishId, quantity, constraints });
    this.emit({ type: "cart", cart });
    return this.preview();
  }

  private async preview(): Promise<TurnReply> {
    this.review(null);
    const preview = await this.mcp.call("preview_order", previewSchema);
    this.review({ ...preview, stage: "preview" });
    this.emit({ type: "cart", cart: preview.cart });
    const items = preview.cart.items.map((item) => `${item.quantity} × ${item.name}`).join(", ");
    const eta = preview.cart.eta?.minutes;
    const hasPin = preview.cart.eta?.basis === "delivery_point";
    return { text: this.line(
      `Here's your preview. ${items} from ${preview.cart.restaurant_name} for ${money(preview.cart.total)}, estimated ${eta} minutes from ${hasPin ? "your delivery pin" : "the city reference point"}. Shall I place this simulated order?`,
      `ये रहा preview। ${preview.cart.restaurant_name} से ${items}। कुल ${money(preview.cart.total)}, ${hasPin ? "आपके delivery pin" : "city reference point"} से estimate ${eta} मिनट। क्या order place कर दूँ?`,
    ) };
  }

  private async approve(approval?: { confirmation_id: string; stage: Review["stage"] }): Promise<TurnReply> {
    const review = this.context.review;
    if (!review || !approval || approval.confirmation_id !== review.confirmation_id || approval.stage !== review.stage) {
      throw new CommerceError("APPROVAL_REQUIRED", this.line("Please review the current cart preview before confirming.",
        "Confirm करने से पहले current cart preview देखिए।"), 409);
    }
    const result = await this.mcp.call("place_order", placementSchema, {
      confirmation_id: review.confirmation_id,
      reconfirmation_id: review.reconfirmation_id,
    });
    if (result.status === "RECONFIRMATION_REQUIRED") {
      if (!result.reconfirmation_id) throw new Error("Reconfirmation response is missing its ID.");
      this.review({ ...review, stage: "reconfirm", reconfirmation_id: result.reconfirmation_id });
      return { text: this.line(`The total is ${money(result.total)}, above ₹2,000. Please confirm the amount a second time.`,
        `Total ${money(result.total)} है, ₹2,000 से ज़्यादा। इस amount को एक बार फिर confirm कीजिए।`) };
    }
    if (!result.order) throw new Error("Placement response is missing its receipt.");
    this.context.last_order_id = result.order.order_id;
    this.review(null);
    this.emit({ type: "order", order: result.order });
    await this.cart();
    return { text: this.line(`Your simulated order is placed. The total is ${money(result.total)}. You can follow its progress in tracking.`,
      `आपका simulated order place हो गया है। Total ${money(result.total)} है। Tracking में progress देख सकते हैं।`) };
  }

  private async track(cancel: boolean, id = this.context.last_order_id): Promise<TurnReply> {
    if (!id) return { text: this.line("There is no saved order in this conversation yet.", "इस conversation में अभी कोई order नहीं है।") };
    const order = await this.mcp.call(cancel ? "cancel_order" : "track_order", orderSchema, { order_id: id });
    this.context.last_order_id = id;
    this.emit({ type: "order", order });
    return { text: cancel
      ? this.line("Your simulated order is cancelled.", "आपका simulated order cancel हो गया है।")
      : this.line(`Your order is ${statusName(order.status)}.`, `आपका order status है ${statusName(order.status)}।`) };
  }

  private async changeQuantity(quantity: number, dishId?: string, query?: string, constraints?: Constraints, multiplier = false): Promise<TurnReply> {
    this.review(null);
    const cart = await this.cart();
    const lines = dishId ? cart.items.filter((item) => item.dish_id === dishId)
      : query ? cart.items.filter((item) => normalize(item.name).includes(normalize(query))) : cart.items;
    if (lines.length !== 1) {
      if (dishId) throw new CommerceError("CART_ITEM_NOT_FOUND", "That dish is no longer in your cart.", 404);
      return { text: this.line("Which item in the cart would you like to change?", "Cart में कौन-सी item बदलनी है?") };
    }
    const next = multiplier ? lines[0].quantity * quantity : quantity;
    if (next > 99) {
      return { text: this.line("A cart line can hold up to 99 of a dish. What quantity would you like?",
        "एक dish की quantity 99 तक हो सकती है। कितनी quantity रखें?") };
    }
    const changed = await this.mcp.call("update_cart", cartSchema, {
      items: [{ dish_id: lines[0].dish_id, quantity: next }], constraints,
    });
    this.emit({ type: "cart", cart: changed });
    return changed.items.length ? this.preview()
      : { text: this.line("Your cart is now empty.", "अब आपका cart खाली है।") };
  }

  private async search(intent: SearchIntent): Promise<TurnReply> {
    this.review(null);
    this.context.choices = [];
    if (intent.city && intent.city !== this.profile.city) {
      return { text: this.line(`Your delivery city is ${this.profile.city}. Update your profile to search for orders in ${intent.city}.`,
        `आपकी delivery city ${this.profile.city} है। ${intent.city} में order करने के लिए profile update कीजिए।`) };
    }
    if (intent.kind === "menu_match" && intent.dish_queries) {
      const names = intent.dish_queries;
      const result = await this.mcp.call("search_restaurants", searchResultSchema, {
        ...intent.constraints, cuisine: intent.cuisine, dish_queries: names, query: intent.restaurant,
        query_kind: intent.restaurant ? "restaurant" : undefined,
        sort_by: intent.nearby ? "distance" : "rating", limit: 5,
      });
      const requested = names.join(" + ");
      if (!result.restaurants.length) return { text: this.line(
        `I found no open restaurant in ${this.profile.city} serving ${requested} together within your filters.`,
        `${this.profile.city} में आपकी filters के साथ ${requested} एक साथ serving करने वाला open restaurant नहीं मिला।`,
      ) };
      const rows = result.restaurants.map((restaurant) => {
        const dishes = names.map((name) =>
          restaurant.matching_dishes.find((dish) => dish.name.toLowerCase().includes(name.toLowerCase()))?.name ?? name);
        return `• ${restaurant.name} · ${restaurant.rating.toFixed(1)}★ · ${restaurant.distance_km.toFixed(2)} km — ${dishes.join(" + ")}`;
      });
      const origin = result.eta_basis === "delivery_point" ? "your saved delivery pin" : "the city reference point";
      return { text: this.line(
        `Open restaurants in ${this.profile.city} serving ${requested}. Distances are from ${origin}.\n${rows.join("\n")}`,
        `${this.profile.city} में ${requested} serving करने वाले open restaurants। Distance ${origin} से है।\n${rows.join("\n")}`,
      ) };
    }
    if (intent.kind === "nearby") {
      const result = await this.mcp.call("search_restaurants", searchResultSchema, {
        ...intent.constraints, cuisine: intent.cuisine, sort_by: "distance", limit: 5,
      });
      if (result.restaurants.length === 0) {
        return { text: this.line("I found no nearby restaurants that meet your current constraints.",
          "आपकी conditions के साथ आसपास कोई restaurant नहीं मिला।") };
      }
      const origin = result.eta_basis === "delivery_point"
        ? this.line("your saved delivery pin", "आपके delivery pin")
        : this.line(`the ${this.profile.city} city reference point`, `${this.profile.city} के city reference point`);
      const rows = result.restaurants.map((restaurant, index) =>
        `${index + 1}. ${restaurant.name} · ${restaurant.distance_km.toFixed(2)} km · from ${restaurant.min_eta_minutes} min`).join("\n");
      const hint = result.eta_basis === "city_reference"
        ? this.line("\nSet your delivery pin in preferences to sort from your exact point.", "\nअपने location से देखने के लिए preferences में delivery pin सेट करें।")
        : "";
      return { text: `${this.line(`Closest open restaurants to ${origin}:`, `${origin} से नज़दीकी open restaurants:`)}\n${rows}${hint}` };
    }
    const cart = await this.cart();
    const oldDish = intent.kind === "swap" ? this.swapLine(cart, intent.swap_from) : undefined;
    if (intent.kind === "swap" && !oldDish) {
      return { text: this.line("Which cart item should I swap?", "Cart की कौन-सी item swap करूँ?") };
    }
    const search = await this.mcp.call("search_restaurants", searchResultSchema, {
      ...intent.constraints, cuisine: intent.cuisine, query: intent.query ?? intent.restaurant,
      query_kind: intent.query ? "dish" : intent.restaurant ? "restaurant" : undefined,
      dish_id: intent.dish_id,
      quantity: oldDish?.quantity ?? intent.quantity,
      min_spice_level: intent.min_spice_level, max_spice_level: intent.max_spice_level, limit: 20,
    });
    const choices = search.restaurants
      .filter((restaurant) => (!intent.restaurant || normalize(restaurant.name).includes(normalize(intent.restaurant)))
        && (!oldDish || restaurant.id === cart.restaurant_id))
      .flatMap((restaurant) => restaurant.matching_dishes
        .filter((dish) => dish.id !== oldDish?.dish_id)
        .map((dish): DishChoice => ({
          id: dish.id, name: dish.name, restaurant: restaurant.name, restaurant_id: restaurant.id,
          price: dish.price, quantity: oldDish?.quantity ?? intent.quantity, eta_minutes: dish.eta_minutes,
          veg_type: dish.veg_type, allergens: dish.allergens,
        })));
    if (!choices.length) {
      const target = intent.query ?? intent.restaurant ?? intent.cuisine ?? "a dish";
      return { text: this.line(`I found no match for ${target} in ${this.profile.city} with your current constraints. Would you like to try another dish?`,
        `${this.profile.city} में आपकी conditions के साथ ${target} नहीं मिला। कोई और dish देखूँ?`) };
    }
    const compatible = cart.restaurant_id && intent.kind === "order"
      ? choices.find((choice) => choice.restaurant_id === cart.restaurant_id) : choices[0];
    const topChoices = choices.filter((choice, i) => choices.findIndex((other) => other.name === choice.name) === i).slice(0, 3);
    if (intent.kind === "browse" || !compatible) {
      this.context.choices = topChoices;
      this.context.choice_constraints = intent.constraints;
      return { choices: topChoices, text: compatible
        ? this.line("These dishes match your request. Choose one to preview it in your cart.", "ये options match करते हैं। एक चुनेंगे तो cart preview दिखाऊँगा।")
        : this.line("These matches are from another restaurant. Remove the current items before switching restaurants.",
          "ये options दूसरे restaurant से हैं। Restaurant बदलने से पहले current cart items हटाइए।") };
    }
    const updated = oldDish
      ? await this.mcp.call("update_cart", cartSchema, {
        items: [{ dish_id: oldDish.dish_id, quantity: 0 }, { dish_id: compatible.id, quantity: compatible.quantity }],
        constraints: intent.constraints,
      })
      : await this.mcp.call("add_to_cart", cartSchema, {
        dish_id: compatible.id, quantity: compatible.quantity, constraints: intent.constraints,
      });
    this.emit({ type: "cart", cart: updated });
    return this.preview();
  }

  private swapLine(cart: Cart, query?: string) {
    const matches = query && query !== "it" && query !== "that"
      ? cart.items.filter((line) => normalize(line.name).includes(normalize(query))) : cart.items;
    return matches.length === 1 ? matches[0] : undefined;
  }

  private explain(error: CommerceError, conversational = true) {
    switch (error.code) {
      case "BUDGET_EXCEEDED": {
        const total = Number(error.details?.total);
        const limit = Number(error.details?.budget);
        if (!conversational) return this.line(`The total would be ${money(total)}. Your limit is ${money(limit)}.`,
          `Total ${money(total)} होगा। आपकी limit ${money(limit)} है।`);
        return this.line(`That would total ${money(total)}, above your ${money(limit)} limit. Would you like to keep the current quantity?`,
          `यह total ${money(total)} होगा, आपकी ${money(limit)} limit से ज़्यादा। Current quantity रखें?`);
      }
      case "EMPTY_CART":
        if (!conversational) return this.line("Your cart is empty.", "Cart खाली है।");
        return this.line("Your cart is empty. What would you like to order?", "Cart खाली है। आप क्या order करना चाहेंगे?");
      case "CONFIRMATION_EXPIRED":
      case "STALE_CONFIRMATION":
        this.review(null);
        return this.line("Please preview the current cart again to confirm it.", "Confirm करने के लिए cart का नया preview देखिए।");
      case "ALLERGEN_CONFLICT": {
        const tags = Array.isArray(error.details?.allergens) ? error.details.allergens.join(", ") : "your allergens";
        if (!conversational) return this.line(`The dish is tagged with ${tags}.`, `इस dish में ${tags} tag है।`);
        return this.line(`The dish is tagged with ${tags}. Would you like me to look for another dish?`,
          `इस dish में ${tags} tag है। क्या कोई दूसरा option देखूँ?`);
      }
      default:
        return error.message;
    }
  }
}
