import type { Pool } from "pg";
import { estimateEta, type CityReferences } from "./catalogue.js";
import type { Dish, Menu, Restaurant, SearchInput, SearchResult } from "./contracts.js";
import { CommerceError } from "./errors.js";
import { effectiveRules, matchesDiet, type Profile } from "./policies.js";

export const restaurantColumns = `
  r.id, r.name, r.city, r.cuisine, r.lat, r.lng, r.rating, r.open_hours, r.is_open, r.price_band`;

type MenuRow = Restaurant & { dishes: Dish[] };
const menuQuery = `
  SELECT ${restaurantColumns}, COALESCE((
    SELECT jsonb_agg(to_jsonb(d) ORDER BY d.id)
    FROM dishes d WHERE d.restaurant_id = r.id
  ), '[]'::jsonb) AS dishes
  FROM restaurants r`;

export async function searchRestaurants(
  pool: Pool, profile: Profile, references: CityReferences, input: SearchInput,
): Promise<SearchResult> {
  const eta_basis = profile.delivery_point ? "delivery_point" : "city_reference";
  if (input.city && input.city !== profile.city) {
    return { total_restaurants: 0, restaurants: [], eta_basis };
  }

  const { rows } = await pool.query<MenuRow>(
    `${menuQuery} WHERE r.city = $1 AND r.is_open ORDER BY r.rating DESC, r.id`,
    [profile.city],
  );
  const rules = effectiveRules(profile, input);
  const query = input.query?.toLowerCase();
  const matchDish = input.query_kind === "dish" || (!input.query_kind && Boolean(query && rows.some((item) =>
    item.dishes.some((dish) => dish.name.toLowerCase().includes(query)))));
  const cuisine = input.cuisine?.toLowerCase();
  const dishQueries = input.dish_queries?.map((name) => name.toLowerCase());
  const nameIncludes = (name: string, term: string) => name.toLowerCase().includes(term);
  const restaurants: SearchResult["restaurants"] = [];
  for (const { dishes, ...restaurant } of rows) {
    if (cuisine && restaurant.cuisine.toLowerCase() !== cuisine) continue;
    if (input.min_rating !== undefined && restaurant.rating < input.min_rating) continue;
    const travel = estimateEta(0, restaurant, references, profile.delivery_point);
    const nameMatches = query && restaurant.name.toLowerCase().includes(query);
    const matchingDishes = dishes.flatMap((dish) => {
      if (input.dish_id && dish.id !== input.dish_id) return [];
      if (query && (matchDish ? !dish.name.toLowerCase().includes(query) : !nameMatches)) return [];
      if (dishQueries && !dishQueries.some((term) => nameIncludes(dish.name, term))) return [];
      if (input.veg_type && dish.veg_type !== input.veg_type) return [];
      if (!matchesDiet(dish, rules.diet)) return [];
      if (dish.allergens.some((allergen) => rules.allergens.has(allergen))) return [];
      if (input.max_price !== undefined && dish.price > input.max_price) return [];
      if (rules.budget !== null && dish.price * input.quantity > rules.budget) return [];
      if (dish.spice_level < (input.min_spice_level ?? 0)) return [];
      if (dish.spice_level > (input.max_spice_level ?? 5)) return [];
      const eta = dish.prep_minutes + travel.travel_minutes;
      if (rules.maxEta !== undefined && eta > rules.maxEta) return [];
      return [{ ...dish, eta_minutes: eta }];
    });
    if (matchingDishes.length === 0) continue;
    matchingDishes.sort((a, b) => b.rating - a.rating || a.eta_minutes - b.eta_minutes
      || a.price - b.price || a.id.localeCompare(b.id));
    const representatives = dishQueries?.map((term) => matchingDishes.find((dish) => nameIncludes(dish.name, term)));
    if (representatives?.some((dish) => !dish)) continue;
    const visible = [...new Set([...(representatives ?? []).filter((dish) => dish !== undefined), ...matchingDishes])];
    restaurants.push({
      ...restaurant,
      distance_km: travel.distance_km,
      min_eta_minutes: Math.min(...matchingDishes.map((dish) => dish.eta_minutes)),
      matching_dishes: visible.slice(0, 8),
      matching_dish_count: matchingDishes.length,
    });
  }
  if (input.sort_by === "distance") restaurants.sort((a, b) => a.distance_km - b.distance_km);
  if (input.sort_by === "eta") restaurants.sort((a, b) => a.min_eta_minutes - b.min_eta_minutes);
  return {
    total_restaurants: restaurants.length,
    eta_basis,
    restaurants: restaurants.slice(input.offset, input.offset + input.limit),
  };
}

export async function getMenu(
  pool: Pool, profile: Profile, references: CityReferences, restaurantId: string,
): Promise<Menu> {
  const { rows } = await pool.query<MenuRow>(`${menuQuery} WHERE r.id = $1`, [restaurantId]);
  if (!rows[0]) throw new CommerceError("RESTAURANT_NOT_FOUND", "Restaurant ID was not found.", 404);
  const { dishes, ...restaurant } = rows[0];
  const rules = effectiveRules(profile, {});
  const sameCity = profile.city === restaurant.city;
  const travel = sameCity ? estimateEta(0, restaurant, references, profile.delivery_point) : null;
  return {
    restaurant,
    eta_basis: travel?.basis ?? null,
    distance_km: travel?.distance_km ?? null,
    dishes: dishes.map((dish) => ({
      ...dish,
      eta_minutes: travel ? dish.prep_minutes + travel.travel_minutes : null,
      orderable: sameCity
        && restaurant.is_open
        && matchesDiet(dish, rules.diet)
        && !dish.allergens.some((allergen) => rules.allergens.has(allergen))
        && (rules.budget === null || dish.price <= rules.budget),
    })),
  };
}
