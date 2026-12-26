import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Query } from './db';

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');

/** Creates the tables and loads the dataset. Safe to run again. */
export async function seed(query: Query) {
  for (const statement of read('db/schema.sql').split(/;\s*(?:\r?\n|$)/)) {
    if (statement.trim()) await query(statement);
  }
  await query(
    `INSERT INTO restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
     SELECT id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band
     FROM jsonb_to_recordset($1::jsonb) AS x(id text, name text, city text, cuisine text, description text,
       lat float8, lng float8, rating real, open_hours text, is_open boolean, price_band int)
     ON CONFLICT (id) DO NOTHING`,
    [read('data/restaurants.json')],
  );
  await query(
    `INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating)
     SELECT id, restaurant_id, name, veg_type, jain_friendly, spice_level,
       ARRAY(SELECT jsonb_array_elements_text(allergens)), price, prep_minutes, rating
     FROM jsonb_to_recordset($1::jsonb) AS x(id text, restaurant_id text, name text, veg_type text, jain_friendly boolean,
       spice_level int, allergens jsonb, price int, prep_minutes int, rating real)
     ON CONFLICT (id) DO NOTHING`,
    [read('data/dishes.json')],
  );
}
