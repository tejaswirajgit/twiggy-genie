-- Twiggy schema. lib/seed.ts splits this file on a semicolon at the end of a line.

CREATE TABLE IF NOT EXISTS users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text UNIQUE,                 -- null for users made by /api/eval/token
  password_hash text,
  name          text NOT NULL DEFAULT '',
  address       text NOT NULL,
  city          text NOT NULL,
  lat           double precision NOT NULL,
  lng           double precision NOT NULL,
  diet          text NOT NULL CHECK (diet IN ('veg', 'jain', 'eggetarian', 'nonveg')),
  allergens     text[] NOT NULL DEFAULT '{}',
  budget        integer NOT NULL DEFAULT 500 CHECK (budget > 0),
  chat_day      date,                        -- daily chat cap, protects the free LLM quota
  chat_count    integer NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS restaurants (
  id          text PRIMARY KEY,              -- R001..R120, kept from the dataset
  name        text NOT NULL,
  city        text NOT NULL,
  cuisine     text NOT NULL,
  description text NOT NULL,                 -- untrusted text, sanitised on the way out
  lat         double precision NOT NULL,
  lng         double precision NOT NULL,
  rating      real NOT NULL,
  open_hours  text NOT NULL,                 -- display only, is_open decides
  is_open     boolean NOT NULL,
  price_band  integer NOT NULL
);
CREATE INDEX IF NOT EXISTS restaurants_city ON restaurants (city);

CREATE TABLE IF NOT EXISTS dishes (
  id            text PRIMARY KEY,            -- D0001..D3000, kept from the dataset
  restaurant_id text NOT NULL REFERENCES restaurants (id),
  name          text NOT NULL,
  veg_type      text NOT NULL CHECK (veg_type IN ('veg', 'egg', 'nonveg')),
  jain_friendly boolean NOT NULL,
  spice_level   integer NOT NULL,
  allergens     text[] NOT NULL DEFAULT '{}',
  price         integer NOT NULL,
  prep_minutes  integer NOT NULL,
  rating        real NOT NULL
);
CREATE INDEX IF NOT EXISTS dishes_restaurant ON dishes (restaurant_id);

-- One cart per user. The cart's restaurant is derived from its dishes.
CREATE TABLE IF NOT EXISTS cart_items (
  user_id  uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  dish_id  text NOT NULL REFERENCES dishes (id),
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 50),
  PRIMARY KEY (user_id, dish_id)
);

-- A preview of one exact cart. place_order needs an unused, unexpired row whose hash still matches.
CREATE TABLE IF NOT EXISTS confirmations (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  cart_hash          text NOT NULL,
  total              integer NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  expires_at         timestamptz NOT NULL,
  reconfirm_asked_at timestamptz,            -- set when a high-value order was bounced for a second yes
  used_at            timestamptz
);
CREATE INDEX IF NOT EXISTS confirmations_user ON confirmations (user_id);

-- Status is not stored: lib/simulator.ts derives it from placed_at. Only cancellation is a fact.
CREATE TABLE IF NOT EXISTS orders (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  restaurant_id   text NOT NULL REFERENCES restaurants (id),
  restaurant_name text NOT NULL,
  items           jsonb NOT NULL,            -- snapshot of names, quantities and prices
  total           integer NOT NULL,
  prep_minutes    integer NOT NULL,
  travel_minutes  integer NOT NULL,
  address         text NOT NULL,
  placed_at       timestamptz NOT NULL DEFAULT now(),
  cancelled_at    timestamptz
);
CREATE INDEX IF NOT EXISTS orders_user ON orders (user_id, placed_at DESC);
