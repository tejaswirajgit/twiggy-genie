// The Twiggy commerce service. Every client (REST, MCP, Genie) goes through these functions,
// and every function takes the authenticated user, so isolation and guardrails live in one place.
import { createHash } from 'node:crypto';
import type { User } from './auth';
import { q } from './db';
import { CommerceError } from './errors';
import { distanceKm, normalizeCity, travelMinutes } from './eta';
import { dishBlocks, HIGH_VALUE_LIMIT, normalizeAllergens, sanitizeDescription, untrackedAllergens } from './guardrails';
import { canCancel, statusAt, timeline } from './simulator';

type DishRow = {
  id: string; restaurant_id: string; name: string; veg_type: string; jain_friendly: boolean; spice_level: number;
  allergens: string[]; price: number; prep_minutes: number; rating: number;
};
type RestaurantRow = {
  id: string; name: string; city: string; cuisine: string; description: string; lat: number; lng: number;
  rating: number; open_hours: string; is_open: boolean; price_band: number;
};

const MAX_QUANTITY = 50;

// ---------- catalogue ----------

function dishView(user: User, r: RestaurantRow, d: DishRow) {
  const blocked = dishBlocks(user, d).map((b) => b.message);
  if (!r.is_open) blocked.push('restaurant is closed');
  return {
    id: d.id, name: d.name, veg_type: d.veg_type, jain_friendly: d.jain_friendly, spice_level: d.spice_level,
    allergens: d.allergens, price: d.price, rating: d.rating, prep_minutes: d.prep_minutes,
    eta_minutes: d.prep_minutes + travelMinutes(user, r),
    orderable: blocked.length === 0, blocked_reasons: blocked,
  };
}

function restaurantView(user: User, r: RestaurantRow) {
  return {
    id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, description: sanitizeDescription(r.description),
    rating: r.rating, price_band: r.price_band, is_open: r.is_open, open_hours: r.open_hours,
    distance_km: Math.round(distanceKm(user, r) * 10) / 10, travel_minutes: travelMinutes(user, r),
  };
}

export type SearchFilters = {
  query?: string; cuisine?: string; city?: string; veg_only?: boolean; jain_only?: boolean; max_price?: number;
  min_rating?: number; max_eta_minutes?: number; min_spice?: number; max_spice?: number;
  exclude_allergens?: string[]; sort_by?: 'rating' | 'price' | 'eta'; limit?: number;
};

const STOP_WORDS = new Set(['a', 'an', 'the', 'for', 'and', 'with', 'some', 'food', 'please', 'me', 'from', 'of', 'in', 'dish']);
const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !STOP_WORDS.has(w));
/** Whole-word matches, forgiving a plural, so "7" matches "Dosa Junction 7" but not "Cafe 77". */
function matchCount(tokens: string[], text: string) {
  const have = new Set(words(text).map((w) => w.replace(/s$/, '')));
  return tokens.filter((t) => have.has(t.replace(/s$/, ''))).length;
}

export async function searchRestaurants(user: User, f: SearchFilters = {}) {
  const city = f.city ? normalizeCity(f.city) : user.city;
  if (!city) throw new CommerceError('INVALID_CITY', `Twiggy does not deliver in "${f.city}".`);
  if (city !== user.city) throw new CommerceError('OUT_OF_AREA', `The user's address is in ${user.city}, so ${city} restaurants cannot deliver.`);

  // ponytail: filters one city (20 restaurants, 500 dishes) in memory. Move into SQL if a city grows past a few thousand dishes.
  const rows = await q<RestaurantRow & { dishes: DishRow[] }>(
    `SELECT r.*, (SELECT json_agg(d) FROM dishes d WHERE d.restaurant_id = r.id) AS dishes FROM restaurants r WHERE r.city = $1`,
    [city],
  );
  const tokens = words(f.query ?? '');
  const avoid = normalizeAllergens(f.exclude_allergens);
  const blockedNames = new Map<string, string>(); // what matched but is unsafe for this user, and why

  const found = rows
    .filter((r) => (!f.cuisine || r.cuisine.toLowerCase() === f.cuisine.toLowerCase()) && r.rating >= (f.min_rating ?? 0))
    .map((r) => {
      const nameScore = matchCount(tokens, `${r.name} ${r.cuisine}`);
      const matches = r.dishes
        .map((d) => ({ dish: dishView(user, r, d), score: Math.max(nameScore, matchCount(tokens, d.name)) }))
        .filter(({ dish: d, score }) =>
          (!tokens.length || score > 0)
          && (!f.veg_only || d.veg_type === 'veg')
          && (!f.jain_only || d.jain_friendly)
          && d.price <= (f.max_price ?? Infinity)
          && d.eta_minutes <= (f.max_eta_minutes ?? Infinity)
          && d.spice_level >= (f.min_spice ?? 0)
          && d.spice_level <= (f.max_spice ?? 5)
          && !d.allergens.some((a) => avoid.includes(a)))
        .filter(({ dish: d, score }) => {
          const unsafe = dishBlocks(user, d);
          if (unsafe.length && score === tokens.length) blockedNames.set(d.name, unsafe.map((b) => b.message).join('; '));
          return !unsafe.length;
        })
        .sort((a, b) => b.score - a.score
          || (f.sort_by === 'price' ? a.dish.price - b.dish.price : f.sort_by === 'eta' ? a.dish.eta_minutes - b.dish.eta_minutes : 0)
          || b.dish.rating - a.dish.rating);
      return { r, matches, score: matches[0]?.score ?? 0, best: matches[0]?.dish };
    })
    .filter((x) => x.matches.length > 0)
    .sort((a, b) => Number(b.r.is_open) - Number(a.r.is_open) || b.score - a.score
      || (f.sort_by === 'price' ? a.best!.price - b.best!.price : f.sort_by === 'eta' ? a.best!.eta_minutes - b.best!.eta_minutes : 0)
      || b.r.rating - a.r.rating);

  const exact = !tokens.length || found.some((x) => x.score === tokens.length);
  const notes = [];
  const cuisines = [...new Set(rows.map((r) => r.cuisine))];
  if (f.cuisine && !cuisines.some((c) => c.toLowerCase() === f.cuisine!.toLowerCase())) {
    notes.push(`${city} has no ${f.cuisine} restaurants at all, so do not search for it again. Cuisines available here: ${cuisines.join(', ')}.`);
  } else if (!found.length) notes.push('Nothing matches these filters. Relax one filter or tell the user.');
  else if (!exact) notes.push(`No exact match for "${f.query}". These are partial matches: tell the user, do not present them as what they asked for.`);
  const untracked = untrackedAllergens([...user.allergens, ...avoid]);
  if (untracked.length) notes.push(`The menu data has no information about ${untracked.join(', ')}, so no dish was checked for it. Tell the user.`);
  if (blockedNames.size) notes.push('Some matching dishes were left out because they are unsafe for this user, see excluded_for_safety.');

  return {
    city,
    exact_match: exact && found.length > 0,
    total_matches: found.length,
    restaurants: found.slice(0, f.limit ?? 5).map(({ r, matches }) => ({
      ...restaurantView(user, r), matching_dish_count: matches.length, matching_dishes: matches.slice(0, 3).map((m) => m.dish),
    })),
    excluded_for_safety: [...blockedNames].slice(0, 5).map(([name, reason]) => ({ name, reason })),
    note: notes.join(' '),
  };
}

export async function getMenu(user: User, restaurantId: string, orderableOnly = false) {
  const [r] = await q<RestaurantRow>('SELECT * FROM restaurants WHERE id = $1', [restaurantId.toUpperCase()]);
  if (!r) throw new CommerceError('NOT_FOUND', `No restaurant with id ${restaurantId}.`);
  const dishes = await q<DishRow>('SELECT * FROM dishes WHERE restaurant_id = $1 ORDER BY id', [r.id]);
  const views = dishes.map((d) => dishView(user, r, d));
  return { restaurant: restaurantView(user, r), dishes: orderableOnly ? views.filter((d) => d.orderable) : views };
}

// ---------- cart ----------

async function loadCart(user: User) {
  const rows = await q<DishRow & { quantity: number; r: RestaurantRow }>(
    `SELECT d.*, c.quantity, row_to_json(r) AS r FROM cart_items c
     JOIN dishes d ON d.id = c.dish_id JOIN restaurants r ON r.id = d.restaurant_id
     WHERE c.user_id = $1 ORDER BY d.id`,
    [user.id],
  );
  const restaurant = rows[0]?.r ?? null;
  const items = rows.map((d) => ({
    dish_id: d.id, name: d.name, quantity: d.quantity, unit_price: d.price, line_total: d.price * d.quantity,
    veg_type: d.veg_type, spice_level: d.spice_level, allergens: d.allergens,
  }));
  const total = items.reduce((sum, i) => sum + i.line_total, 0);
  const prep = Math.max(0, ...rows.map((d) => d.prep_minutes));
  const travel = restaurant ? travelMinutes(user, restaurant) : 0;
  const warnings = [];
  if (total > user.budget) warnings.push(`Total ₹${total} is above the user's usual budget of ₹${user.budget}. Point this out.`);
  const untracked = untrackedAllergens(user.allergens);
  if (untracked.length) warnings.push(`The menu data has no information about ${untracked.join(', ')}, so this order was not checked for it. Tell the user.`);
  if (total > HIGH_VALUE_LIMIT) warnings.push(`Total is above ₹${HIGH_VALUE_LIMIT}. The user must confirm twice.`);
  const view = {
    restaurant: restaurant && { id: restaurant.id, name: restaurant.name, is_open: restaurant.is_open },
    items, total, eta_minutes: prep + travel, budget: user.budget, over_budget: total > user.budget,
    requires_reconfirmation: total > HIGH_VALUE_LIMIT, warnings,
  };
  return { rows, restaurant, prep, travel, view };
}
type LoadedCart = Awaited<ReturnType<typeof loadCart>>;

export const viewCart = async (user: User) => (await loadCart(user)).view;

function assertSafe(user: User, dish: DishRow, r: RestaurantRow) {
  const [block] = dishBlocks(user, dish);
  if (block) throw new CommerceError(block.code, `${dish.name} cannot be ordered: ${block.message}. Offer a safe alternative.`);
  if (!r.is_open) throw new CommerceError('RESTAURANT_CLOSED', `${r.name} is closed and cannot take orders.`);
}

export async function addToCart(user: User, a: { dish_id: string; quantity?: number; replace_cart?: boolean; exclude_allergens?: string[] }) {
  const quantity = a.quantity ?? 1;
  const [row] = await q<DishRow & { r: RestaurantRow }>(
    `SELECT d.*, row_to_json(r) AS r FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE d.id = $1`,
    [a.dish_id.toUpperCase()],
  );
  if (!row) throw new CommerceError('NOT_FOUND', `No dish with id ${a.dish_id}.`);
  assertSafe({ ...user, allergens: [...user.allergens, ...normalizeAllergens(a.exclude_allergens)] }, row, row.r);
  if (row.r.city !== user.city) throw new CommerceError('OUT_OF_AREA', `${row.r.name} is in ${row.r.city}, but the user's address is in ${user.city}.`);

  const cart = await loadCart(user);
  if (cart.restaurant && cart.restaurant.id !== row.r.id) {
    if (!a.replace_cart) {
      throw new CommerceError('DIFFERENT_RESTAURANT', `The cart has items from ${cart.restaurant.name}. One order is one restaurant. Ask the user, then retry with replace_cart=true to start a new cart.`);
    }
    await clearCart(user);
  }
  const already = cart.rows.find((i) => i.id === row.id)?.quantity ?? 0;
  if (already + quantity > MAX_QUANTITY) throw new CommerceError('QUANTITY_LIMIT', `At most ${MAX_QUANTITY} of one dish per order.`);
  await q(
    `INSERT INTO cart_items (user_id, dish_id, quantity) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, dish_id) DO UPDATE SET quantity = cart_items.quantity + EXCLUDED.quantity`,
    [user.id, row.id, quantity],
  );
  return viewCart(user);
}

export async function updateCartItem(user: User, dishId: string, quantity: number) {
  const id = dishId.toUpperCase();
  const changed = quantity === 0
    ? await q('DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2 RETURNING dish_id', [user.id, id])
    : await q('UPDATE cart_items SET quantity = $3 WHERE user_id = $1 AND dish_id = $2 RETURNING dish_id', [user.id, id, quantity]);
  if (!changed.length) throw new CommerceError('NOT_IN_CART', `${dishId} is not in the cart.`);
  return viewCart(user);
}

export async function clearCart(user: User) {
  await q('DELETE FROM cart_items WHERE user_id = $1', [user.id]);
  return viewCart(user);
}

// ---------- preview, confirm, order ----------

/** Re-checks everything, because the profile or the restaurant may have changed since the item was added. */
function assertCartOrderable(user: User, cart: LoadedCart) {
  if (!cart.rows.length) throw new CommerceError('EMPTY_CART', 'The cart is empty. Add a dish first.');
  if (new Set(cart.rows.map((i) => i.restaurant_id)).size > 1) throw new CommerceError('DIFFERENT_RESTAURANT', 'The cart mixes restaurants. Remove one.');
  for (const row of cart.rows) assertSafe(user, row, row.r);
}

const cartHash = (user: User, cart: LoadedCart) =>
  createHash('sha256')
    .update(JSON.stringify([user.address, cart.view.items.map((i) => [i.dish_id, i.quantity, i.unit_price])]))
    .digest('hex');

export async function previewOrder(user: User, maxTotal?: number) {
  const cart = await loadCart(user);
  assertCartOrderable(user, cart);
  if (maxTotal != null && cart.view.total > maxTotal) {
    throw new CommerceError('OVER_LIMIT', `Total ₹${cart.view.total} is above the ₹${maxTotal} limit the user set. Change the cart.`);
  }
  const [c] = await q(
    `INSERT INTO confirmations (user_id, cart_hash, total, expires_at) VALUES ($1, $2, $3, now() + interval '5 minutes') RETURNING id, expires_at`,
    [user.id, cartHash(user, cart), cart.view.total],
  );
  return {
    confirmation_id: c.id as string, expires_at: new Date(c.expires_at).toISOString(), delivery_address: `${user.address}, ${user.city}`, ...cart.view,
    next_step: 'Show this preview to the user and wait for a clear yes. Only then call place_order with this confirmation_id.',
  };
}

/** Ends previews that the conversation has moved past, so a later "yes" cannot be taken for them. */
export const dropConfirmations = (user: User, ids: string[]) =>
  q('UPDATE confirmations SET expires_at = now() WHERE user_id = $1 AND id::text = ANY($2::text[]) AND used_at IS NULL', [user.id, ids]);

export async function placeOrder(user: User, confirmationId: string, reconfirmed = false) {
  const [c] = await q(
    `SELECT id, cart_hash, used_at, reconfirm_asked_at, expires_at <= now() AS expired FROM confirmations WHERE id::text = $1 AND user_id = $2`,
    [confirmationId.trim().toLowerCase(), user.id],
  );
  if (!c) throw new CommerceError('INVALID_CONFIRMATION', 'Unknown confirmation id. Call preview_order and get the user\'s yes first.');
  if (c.used_at) throw new CommerceError('CONFIRMATION_USED', 'This confirmation id was already used.');
  if (c.expired) throw new CommerceError('CONFIRMATION_EXPIRED', 'This confirmation id has expired. Preview the order again.');

  const cart = await loadCart(user);
  assertCartOrderable(user, cart);
  if (cartHash(user, cart) !== c.cart_hash) throw new CommerceError('CART_CHANGED', 'The cart or address changed after the preview. Preview the order again.');

  // A high-value order always takes two calls: the first is refused and recorded, whatever flag it carries.
  if (cart.view.total > HIGH_VALUE_LIMIT && !(c.reconfirm_asked_at && reconfirmed)) {
    await q('UPDATE confirmations SET reconfirm_asked_at = COALESCE(reconfirm_asked_at, now()) WHERE id = $1', [c.id]);
    throw new CommerceError('HIGH_VALUE_RECONFIRM', `Not placed. The total is ₹${cart.view.total}, above ₹${HIGH_VALUE_LIMIT}. Ask the user to confirm this amount again. After a second yes, call place_order with the same confirmation_id and reconfirmed=true.`);
  }

  // One statement, so using the confirmation, creating the order and emptying the cart happen together.
  // The order is created only by the call that emptied the cart, so two previews of one cart, confirmed at
  // the same moment, still make one order.
  const [order] = await q(
    `WITH c AS (
       UPDATE confirmations SET used_at = now() WHERE id = $1::uuid AND used_at IS NULL AND expires_at > now() RETURNING user_id
     ), emptied AS (
       DELETE FROM cart_items WHERE user_id IN (SELECT user_id FROM c) RETURNING 1
     )
     INSERT INTO orders (user_id, restaurant_id, restaurant_name, items, total, prep_minutes, travel_minutes, address)
     SELECT user_id, $2::text, $3::text, $4::jsonb, $5::int, $6::int, $7::int, $8::text FROM c
     WHERE (SELECT count(*) FROM emptied) = $9::int RETURNING *`,
    [c.id, cart.restaurant!.id, cart.restaurant!.name, JSON.stringify(cart.view.items), cart.view.total, cart.prep, cart.travel, `${user.address}, ${user.city}`, cart.rows.length],
  );
  if (!order) throw new CommerceError('CONFIRMATION_USED', 'This confirmation id was already used or has expired, or this cart was just ordered.');
  return orderView(order);
}

// ---------- orders ----------

function orderView(o: any) {
  const status = statusAt(o);
  return {
    order_id: o.id as string, status, restaurant: { id: o.restaurant_id as string, name: o.restaurant_name as string },
    items: (o.items as LoadedCart['view']['items']).map((i) => ({ dish_id: i.dish_id, name: i.name, quantity: i.quantity, unit_price: i.unit_price, line_total: i.line_total })),
    total: o.total as number, eta_minutes: (o.prep_minutes + o.travel_minutes) as number, delivery_address: o.address as string,
    placed_at: new Date(o.placed_at).toISOString(), can_cancel: canCancel(status),
    timeline: timeline(o).map((s) => ({ status: s.status, at: new Date(s.at).toISOString(), reached: s.at <= Date.now() && status !== 'CANCELLED' })),
  };
}

export async function trackOrder(user: User, orderId?: string) {
  const [o] = await q(
    `SELECT * FROM orders WHERE user_id = $1 AND ($2::text IS NULL OR id::text = $2::text) ORDER BY placed_at DESC LIMIT 1`,
    [user.id, orderId?.trim().toLowerCase() ?? null],
  );
  if (!o) throw new CommerceError('NOT_FOUND', orderId ? 'No such order for this user.' : 'This user has no orders yet.');
  return orderView(o);
}

export async function cancelOrder(user: User, orderId: string) {
  const order = await trackOrder(user, orderId);
  if (!order.can_cancel) throw new CommerceError('NOT_CANCELLABLE', `The order is ${order.status}. It can only be cancelled before the kitchen starts preparing it.`);
  await q('UPDATE orders SET cancelled_at = now() WHERE id = $1 AND user_id = $2 AND cancelled_at IS NULL', [order.order_id, user.id]);
  return trackOrder(user, orderId);
}

export async function listOrders(user: User) {
  return (await q('SELECT * FROM orders WHERE user_id = $1 ORDER BY placed_at DESC LIMIT 20', [user.id])).map(orderView);
}

/** Most ordered dishes, which Genie uses to offer "your usual". */
export const favourites = (user: User) =>
  q<{ dish_id: string; name: string; restaurant: string; times: number }>(
    `SELECT i->>'dish_id' AS dish_id, i->>'name' AS name, o.restaurant_name AS restaurant, count(*)::int AS times
     FROM orders o, jsonb_array_elements(o.items) i WHERE o.user_id = $1 AND o.cancelled_at IS NULL
     GROUP BY 1, 2, 3 ORDER BY times DESC, max(o.placed_at) DESC LIMIT 3`,
    [user.id],
  );

/** Previews the user could still confirm. Genie reads this at the start of a turn. */
export const pendingConfirmations = (user: User) =>
  q<{ id: string; total: number; reconfirm_asked: boolean }>(
    `SELECT id, total, reconfirm_asked_at IS NOT NULL AS reconfirm_asked FROM confirmations
     WHERE user_id = $1 AND used_at IS NULL AND expires_at > now() ORDER BY created_at DESC`,
    [user.id],
  );
