import { readFile } from "node:fs/promises";
import { z } from "zod";
import {
  citySchema,
  dishSchema,
  restaurantFixtureSchema,
  type City,
  type DeliveryPoint,
  type Restaurant,
} from "./contracts.js";

type Point = Pick<Restaurant, "lat" | "lng">;
type CityReference = Point & { id: string };
export type CityReferences = ReadonlyMap<City, CityReference>;

export async function readCatalogue() {
  const [restaurantsFile, dishesFile] = await Promise.all([
    readFile(new URL("../data/restaurants.json", import.meta.url), "utf8"),
    readFile(new URL("../data/dishes.json", import.meta.url), "utf8"),
  ]);
  const restaurants = z.array(restaurantFixtureSchema).parse(JSON.parse(restaurantsFile));
  const dishes = z.array(dishSchema).parse(JSON.parse(dishesFile));
  return { restaurants, dishes };
}

export function distanceKm(from: Point, to: Point) {
  const radians = Math.PI / 180;
  const lat1 = from.lat * radians;
  const lat2 = to.lat * radians;
  const lngDelta = (to.lng - from.lng) * radians;
  const haversine = Math.sin((lat2 - lat1) / 2) ** 2
    + Math.cos(lat1) * Math.cos(lat2) * Math.sin(lngDelta / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(Math.min(1, haversine)));
}

export function cityReferences(restaurants: readonly Restaurant[]): CityReferences {
  const references = new Map<City, CityReference>();
  for (const city of citySchema.options) {
    const inCity = restaurants.filter((restaurant) => restaurant.city === city);
    const candidates = inCity.map((restaurant) => ({
      restaurant,
      distanceSum: inCity.reduce((sum, other) => sum + distanceKm(restaurant, other), 0),
    }));
    candidates.sort((a, b) =>
      a.distanceSum - b.distanceSum || a.restaurant.id.localeCompare(b.restaurant.id));
    const closest = candidates[0]?.restaurant;
    if (!closest) throw new Error(`The dataset has no coordinates for ${city}`);
    references.set(city, { id: closest.id, lat: closest.lat, lng: closest.lng });
  }
  return references;
}

export function estimateEta(
  prepMinutes: number, restaurant: Restaurant, references: CityReferences, deliveryPoint?: DeliveryPoint | null,
) {
  const reference = deliveryPoint ? undefined : references.get(restaurant.city);
  const origin = deliveryPoint ?? reference;
  if (!origin) throw new Error(`Missing city reference for ${restaurant.city}`);
  const distance = distanceKm(origin, restaurant);
  const travel = Math.ceil(distance * 60 / 20);
  return {
    minutes: prepMinutes + travel,
    prep_minutes: prepMinutes,
    travel_minutes: travel,
    distance_km: Number(distance.toFixed(2)),
    basis: deliveryPoint ? "delivery_point" as const : "city_reference" as const,
    reference_restaurant_id: reference?.id ?? null,
  };
}
