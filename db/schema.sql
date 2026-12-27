CREATE TABLE IF NOT EXISTS restaurants (
    id text PRIMARY KEY,
    name text NOT NULL,
    city text NOT NULL,
    cuisine text NOT NULL,
    description text NOT NULL,
    lat double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
    lng double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
    rating double precision NOT NULL CHECK (rating BETWEEN 0 AND 5),
    open_hours text NOT NULL,
    is_open boolean NOT NULL,
    price_band smallint NOT NULL CHECK (price_band BETWEEN 1 AND 4)
);

CREATE TABLE IF NOT EXISTS dishes (
    id text PRIMARY KEY,
    restaurant_id text NOT NULL REFERENCES restaurants(id),
    name text NOT NULL,
    veg_type text NOT NULL CHECK (veg_type IN ('veg', 'egg', 'nonveg')),
    jain_friendly boolean NOT NULL CHECK (NOT jain_friendly OR veg_type = 'veg'),
    spice_level smallint NOT NULL CHECK (spice_level BETWEEN 0 AND 5),
    allergens text[] NOT NULL,
    price integer NOT NULL CHECK (price > 0),
    prep_minutes integer NOT NULL CHECK (prep_minutes > 0),
    rating double precision NOT NULL CHECK (rating BETWEEN 0 AND 5)
);

CREATE INDEX IF NOT EXISTS restaurants_city_idx ON restaurants (city);
CREATE INDEX IF NOT EXISTS dishes_restaurant_id_idx ON dishes (restaurant_id);

CREATE TABLE IF NOT EXISTS user_profiles (
    id uuid PRIMARY KEY,
    city text NOT NULL,
    diet text NOT NULL CHECK (diet IN ('veg', 'jain', 'eggetarian', 'nonveg')),
    allergens text[] NOT NULL,
    budget integer CHECK (budget >= 0)
);

CREATE TABLE IF NOT EXISTS eval_tokens (
    token_hash text PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES user_profiles(id),
    expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS carts (
    user_id uuid PRIMARY KEY REFERENCES user_profiles(id),
    version integer NOT NULL DEFAULT 0,
    constraints jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS cart_items (
    user_id uuid NOT NULL REFERENCES carts(user_id),
    dish_id text NOT NULL REFERENCES dishes(id),
    quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 99),
    PRIMARY KEY (user_id, dish_id)
);

CREATE TABLE IF NOT EXISTS order_previews (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES user_profiles(id),
    cart_version integer NOT NULL,
    cart_snapshot jsonb NOT NULL,
    expires_at timestamptz NOT NULL,
    reconfirmation_id uuid
);

CREATE INDEX IF NOT EXISTS order_previews_user_id_idx ON order_previews (user_id);

CREATE TABLE IF NOT EXISTS orders (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES user_profiles(id),
    restaurant_id text NOT NULL REFERENCES restaurants(id),
    confirmation_id uuid NOT NULL UNIQUE REFERENCES order_previews(id),
    cart_snapshot jsonb NOT NULL,
    placed_at timestamptz NOT NULL,
    accepted_at timestamptz NOT NULL,
    preparing_at timestamptz NOT NULL,
    out_for_delivery_at timestamptz NOT NULL,
    delivered_at timestamptz NOT NULL,
    cancelled_at timestamptz
);

CREATE INDEX IF NOT EXISTS orders_user_id_idx ON orders (user_id);

ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS address text NOT NULL DEFAULT '';
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS delivery_point jsonb;

CREATE TABLE IF NOT EXISTS genie_threads (
    user_id uuid PRIMARY KEY REFERENCES user_profiles(id),
    messages jsonb NOT NULL DEFAULT '[]'::jsonb,
    context jsonb NOT NULL DEFAULT '{}'::jsonb,
    turn_id uuid,
    turn_expires_at timestamptz
);
ALTER TABLE genie_threads ADD COLUMN IF NOT EXISTS chat_expires_at timestamptz;
UPDATE genie_threads SET chat_expires_at = now() + interval '10 minutes'
WHERE chat_expires_at IS NULL AND messages <> '[]'::jsonb;
