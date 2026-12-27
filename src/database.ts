import { readFile } from "node:fs/promises";
import type { Pool, PoolClient } from "pg";
import type { readCatalogue } from "./catalogue.js";

export async function transaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function initializeDatabase(
  pool: Pool,
  catalogue: Awaited<ReturnType<typeof readCatalogue>>,
) {
  const schema = await readFile(new URL("../db/schema.sql", import.meta.url), "utf8");
  await transaction(pool, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('twiggy-commerce-schema'))");
    await client.query(schema);
    await client.query(
      `INSERT INTO restaurants
       SELECT * FROM jsonb_to_recordset($1::jsonb) AS row(
         id text, name text, city text, cuisine text, description text,
         lat double precision, lng double precision, rating double precision,
         open_hours text, is_open boolean, price_band smallint
       )
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name, city = EXCLUDED.city, cuisine = EXCLUDED.cuisine,
         description = EXCLUDED.description, lat = EXCLUDED.lat, lng = EXCLUDED.lng,
         rating = EXCLUDED.rating, open_hours = EXCLUDED.open_hours,
         is_open = EXCLUDED.is_open, price_band = EXCLUDED.price_band`,
      [JSON.stringify(catalogue.restaurants)],
    );
    await client.query(
      `INSERT INTO dishes
       SELECT * FROM jsonb_to_recordset($1::jsonb) AS row(
         id text, restaurant_id text, name text, veg_type text, jain_friendly boolean,
         spice_level smallint, allergens text[], price integer, prep_minutes integer,
         rating double precision
       )
       ON CONFLICT (id) DO UPDATE SET
         restaurant_id = EXCLUDED.restaurant_id, name = EXCLUDED.name,
         veg_type = EXCLUDED.veg_type, jain_friendly = EXCLUDED.jain_friendly,
         spice_level = EXCLUDED.spice_level, allergens = EXCLUDED.allergens,
         price = EXCLUDED.price, prep_minutes = EXCLUDED.prep_minutes,
         rating = EXCLUDED.rating`,
      [JSON.stringify(catalogue.dishes)],
    );
  });
}
