import type { Allergen, City, Constraints, DeliveryPoint, Diet, Dish } from "./contracts.js";

export type Profile = {
  id: string;
  city: City;
  diet: Diet;
  allergens: Allergen[];
  budget: number | null;
  delivery_point: DeliveryPoint | null;
};

const dietPriority: Record<Diet, number> = { jain: 0, veg: 1, eggetarian: 2, nonveg: 3 };

function stricterDiet(current: Diet, requested: Diet | undefined) {
  return requested && dietPriority[requested] < dietPriority[current] ? requested : current;
}

function smallerLimit(current?: number | null, requested?: number) {
  if (current == null) return requested;
  if (requested === undefined) return current;
  return Math.min(current, requested);
}

export function combineConstraints(current: Constraints, next: Constraints = {}): Constraints {
  return {
    diet: stricterDiet(current.diet ?? "nonveg", next.diet),
    exclude_allergens: [...new Set([
      ...(current.exclude_allergens ?? []),
      ...(next.exclude_allergens ?? []),
    ])],
    max_total: smallerLimit(current.max_total, next.max_total),
    max_eta_minutes: smallerLimit(current.max_eta_minutes, next.max_eta_minutes),
  };
}

export function effectiveRules(profile: Profile, constraints: Constraints) {
  return {
    diet: stricterDiet(profile.diet, constraints.diet),
    allergens: new Set([...profile.allergens, ...(constraints.exclude_allergens ?? [])]),
    budget: smallerLimit(profile.budget, constraints.max_total) ?? null,
    maxEta: constraints.max_eta_minutes,
  };
}

export function matchesDiet(dish: Dish, diet: Diet) {
  switch (diet) {
    case "jain":
      return dish.veg_type === "veg" && dish.jain_friendly;
    case "veg":
      return dish.veg_type === "veg";
    case "eggetarian":
      return dish.veg_type !== "nonveg";
    case "nonveg":
      return true;
  }
}
