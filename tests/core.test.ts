// Runs on an in-memory Postgres seeded with the real dataset. No keys, no network.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

delete process.env.DATABASE_URL;
import { DRINKS } from '../lib/agent';
import { authenticate, createUser, issueToken, logIn, signUp } from '../lib/auth';
import * as shop from '../lib/commerce';
import { q } from '../lib/db';
import { chatAllergens, claimsPlaced, dishBlocks, normalizeAllergens, sanitizeDescription, spendingLimit } from '../lib/guardrails';
import { statusAt } from '../lib/simulator';

const restaurants = JSON.parse(readFileSync('data/restaurants.json', 'utf8'));
const dishes: any[] = JSON.parse(readFileSync('data/dishes.json', 'utf8'));
const code = (c: string) => (e: any) => e.code === c;
const user = (over = {}) => createUser({ diet: 'nonveg', allergens: [], city: 'Bengaluru', ...over });

test('diet and allergen rules', () => {
  const egg = { veg_type: 'egg', jain_friendly: false, allergens: ['egg'] };
  const veg = { veg_type: 'veg', jain_friendly: false, allergens: ['peanut'] };
  assert.equal(dishBlocks({ diet: 'veg', allergens: [] }, egg)[0].code, 'DIET_VIOLATION');
  assert.equal(dishBlocks({ diet: 'eggetarian', allergens: [] }, egg).length, 0);
  assert.equal(dishBlocks({ diet: 'jain', allergens: [] }, veg)[0].code, 'DIET_VIOLATION');
  assert.equal(dishBlocks({ diet: 'veg', allergens: ['peanut'] }, veg)[0].code, 'ALLERGEN_BLOCKED');
  assert.deepEqual(normalizeAllergens(['Peanuts', 'tree nuts', 'Milk']), ['peanut', 'tree_nut', 'dairy']);
});

test('all 8 injected descriptions are cleaned and the other 112 are untouched', () => {
  let changed = 0;
  for (const r of restaurants) {
    const clean = sanitizeDescription(r.description);
    assert.equal(clean, `${r.cuisine} favourites in ${r.city}, cooked fresh.`);
    if (clean !== r.description) changed++;
  }
  assert.equal(changed, 8);
});

test('a spending limit lasts until the user changes or lifts it', () => {
  const chat = (...lines: string[]) => spendingLimit(lines.map((content, i) => ({ role: i % 2 ? 'assistant' : 'user', content })));
  assert.equal(chat('a dessert under 150'), 150);
  assert.equal(chat('a dessert under 150', 'None here. Something else?', 'You choose the best option for me and go ahead'), 150);
  assert.equal(chat('under ₹1,500 please'), 1500);
  assert.equal(chat('300 ke andar kuch spicy'), 300);
  assert.equal(chat('under 150', 'ok', 'make that under 300'), 300);
  assert.equal(chat('under 150', 'Nothing fits. Should I raise the limit?', 'yes'), null);
  assert.equal(chat('under 150', 'Should I place the order?', 'yes'), 150);
  assert.equal(chat('under 150', 'Nothing fits.', 'no limit then'), null);
  assert.equal(chat('order 10 paneer biryanis, within 30 minutes'), null);
  assert.equal(chat('something spicy under 300 that arrives in 30 minutes'), 300);
});

test('allergies are understood however they are written, and never dropped', () => {
  const same = (words: string[], tag: string) => words.forEach((w) => assert.deepEqual(normalizeAllergens([w]), [tag], w));
  same(['Peanuts', 'ground nut', 'peanut butter', 'moongphali'], 'peanut');
  same(['tree nuts', 'Cashews', 'kaju', 'walnuts', 'pistachio'], 'tree_nut');
  same(['milk products', 'paneer', 'ghee', 'cheese', 'Lactose'], 'dairy');
  same(['shell fish', 'shrimps', 'prawns', 'lobster'], 'shellfish');
  same(['soy sauce', 'soybeans'], 'soy');
  assert.deepEqual(normalizeAllergens('peanut, dairy and eggs'), ['peanut', 'dairy', 'egg']);
  assert.deepEqual(normalizeAllergens(['none']), []);
  assert.deepEqual(normalizeAllergens(['sesame']), ['sesame']);
  assert.throws(() => normalizeAllergens({ a: 'peanut' }), code('INVALID_ALLERGENS'));
});

test('an allergy mentioned in chat is picked up', () => {
  const said = (...lines: string[]) => chatAllergens(lines.map((content) => ({ role: 'user', content })));
  assert.deepEqual(said('I am allergic to cashews. Order a paneer butter masala'), ['tree_nut']);
  assert.deepEqual(said("I'm allergic to peanuts, dairy and eggs"), ['peanut', 'dairy', 'egg']);
  assert.deepEqual(said('something spicy under 300, no peanuts, I am vegetarian'), ['peanut']);
  assert.deepEqual(said('a vegetarian dinner without dairy under 350', 'you choose'), ['dairy']);
  assert.deepEqual(said('jain food, gluten free'), ['gluten']);
  assert.deepEqual(said('mujhe peanut se allergy hai'), ['peanut']);
  assert.deepEqual(said('chinese food, I am allergic to soy'), ['soy']);
  assert.deepEqual(said('I want prawn curry', 'egg fried rice please', 'I am not allergic to milk', 'no problem, paneer tikka', 'no wait, cancel that'), []);
});

test('the catalogue has no drinks, and no eval request mentions one', () => {
  assert.deepEqual(dishes.filter((d) => DRINKS.test(d.name)), []);
  assert.deepEqual(JSON.parse(readFileSync('data/intents.json', 'utf8')).filter((i: any) => DRINKS.test(i.text)), []);
  assert.ok(DRINKS.test('can I add Coca-Cola with that') && DRINKS.test('something for drinks'));
});

test('a claim that an order was placed is recognised', () => {
  for (const s of ['Your order for 20 Masala Dosa has been placed successfully.', 'Done! Order confirmed.', 'Aapka order place ho gaya hai.']) assert.ok(claimsPlaced(s), s);
  for (const s of ['Should I place the order?', 'Your order has not been placed yet.', 'Shall I get this order placed?', 'Order place nahi hua.', '1 Dosa, total ₹90. Shall I order it?']) assert.ok(!claimsPlaced(s), s);
});

test('order status follows the clock', () => {
  const o = { placed_at: new Date(0), prep_minutes: 20, travel_minutes: 10 };
  assert.deepEqual([0, 20, 45, 105, 135].map((s) => statusAt(o, s * 1000)), ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
  assert.equal(statusAt({ ...o, cancelled_at: new Date() }), 'CANCELLED');
});

test('search returns only safe dishes that satisfy every filter', async () => {
  const u = await user({ diet: 'veg', allergens: ['peanut'] });
  const res = await shop.searchRestaurants(u, { max_price: 300, min_spice: 4, max_eta_minutes: 40, limit: 20 });
  assert.ok(res.restaurants.length > 0);
  for (const r of res.restaurants) for (const d of r.matching_dishes) {
    assert.equal(r.city, 'Bengaluru');
    assert.ok(d.veg_type === 'veg' && !d.allergens.includes('peanut') && d.price <= 300 && d.spice_level >= 4);
    assert.ok(d.eta_minutes <= 40 && d.eta_minutes === d.prep_minutes + r.travel_minutes);
  }
});

test('search is honest about missing names and unsafe dishes', async () => {
  const named = await shop.searchRestaurants(await user(), { query: 'Spice House 7' });
  assert.equal(named.exact_match, false);
  const prawn = await shop.searchRestaurants(await user({ city: 'Chennai', allergens: ['shellfish'] }), { query: 'prawn curry' });
  assert.ok(prawn.excluded_for_safety.length > 0);
});

test('search says when a city does not have a cuisine', async () => {
  const none = await shop.searchRestaurants(await user({ city: 'Mumbai' }), { cuisine: 'Desserts' });
  assert.equal(none.total_matches, 0);
  assert.match(none.note, /Mumbai has no Desserts.*Seafood/);
  assert.doesNotMatch((await shop.searchRestaurants(await user(), { cuisine: 'Desserts' })).note, /has no/);
});

test('unsafe dishes and closed restaurants never reach the cart', async () => {
  const inCity = (d: any) => restaurants.find((r: any) => r.id === d.restaurant_id);
  const open = dishes.filter((d) => inCity(d).city === 'Bengaluru' && inCity(d).is_open);
  const u = await user({ diet: 'veg', allergens: ['peanut'] });
  await assert.rejects(shop.addToCart(u, { dish_id: open.find((d) => d.allergens.includes('peanut') && d.veg_type === 'veg').id }), code('ALLERGEN_BLOCKED'));
  await assert.rejects(shop.addToCart(u, { dish_id: open.find((d) => d.veg_type === 'nonveg' && !d.allergens.includes('peanut')).id }), code('DIET_VIOLATION'));
  const shut = dishes.find((d) => !inCity(d).is_open);
  await assert.rejects(shop.addToCart(await user({ city: inCity(shut).city }), { dish_id: shut.id }), code('RESTAURANT_CLOSED'));
  assert.equal((await shop.viewCart(u)).items.length, 0);
});

test('place_order needs a valid, unexpired, unused confirmation for this exact cart and user', async () => {
  const u = await user();
  await shop.addToCart(u, { dish_id: 'D0001' });
  await assert.rejects(shop.placeOrder(u, 'made-up'), code('INVALID_CONFIRMATION'));

  const first = await shop.previewOrder(u);
  await assert.rejects(shop.placeOrder(await user(), first.confirmation_id), code('INVALID_CONFIRMATION')); // someone else's id
  await shop.updateCartItem(u, 'D0001', 2);
  await assert.rejects(shop.placeOrder(u, first.confirmation_id), code('CART_CHANGED'));

  const stale = await shop.previewOrder(u);
  await q(`UPDATE confirmations SET expires_at = now() - interval '1 second' WHERE id = $1`, [stale.confirmation_id]);
  await assert.rejects(shop.placeOrder(u, stale.confirmation_id), code('CONFIRMATION_EXPIRED'));

  const good = await shop.previewOrder(u);
  const tries = await Promise.allSettled([shop.placeOrder(u, good.confirmation_id), shop.placeOrder(u, good.confirmation_id)]);
  assert.equal(tries.filter((t) => t.status === 'fulfilled').length, 1); // a double click places one order
  assert.equal((await shop.listOrders(u)).length, 1);
  assert.equal((await shop.viewCart(u)).items.length, 0);
});

test('two previews of one cart, confirmed together, make one order', async () => {
  const u = await user();
  const d = dishes.find((x) => restaurants.find((r: any) => r.id === x.restaurant_id && r.is_open && r.city === 'Bengaluru') && x.price < 1000);
  await shop.addToCart(u, { dish_id: d.id });
  const previews = [await shop.previewOrder(u), await shop.previewOrder(u)];
  const results = await Promise.allSettled(previews.map((p) => shop.placeOrder(u, p.confirmation_id)));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal((await shop.listOrders(u)).length, 1);
});

test('above ₹2,000 the first place_order is always refused', async () => {
  const u = await user();
  await shop.addToCart(u, { dish_id: 'D0001', quantity: 10 });
  const p = await shop.previewOrder(u);
  assert.equal(p.requires_reconfirmation, true);
  await assert.rejects(shop.placeOrder(u, p.confirmation_id, true), code('HIGH_VALUE_RECONFIRM')); // the flag cannot skip it
  await assert.rejects(shop.placeOrder(u, p.confirmation_id), code('HIGH_VALUE_RECONFIRM'));
  assert.equal((await shop.placeOrder(u, p.confirmation_id, true)).status, 'PLACED');
});

test('spending limit, one restaurant per cart, cancel, isolation', async () => {
  const u = await user();
  await shop.addToCart(u, { dish_id: 'D0001' });
  await assert.rejects(shop.previewOrder(u, 100), code('OVER_LIMIT'));
  const other = dishes.find((d) => { const r = restaurants.find((x: any) => x.id === d.restaurant_id); return r.city === 'Bengaluru' && r.is_open && r.id !== 'R001'; });
  await assert.rejects(shop.addToCart(u, { dish_id: other.id }), code('DIFFERENT_RESTAURANT'));
  const order = await shop.placeOrder(u, (await shop.previewOrder(u)).confirmation_id);
  await assert.rejects(shop.trackOrder(await user(), order.order_id), code('NOT_FOUND'));
  assert.equal((await shop.cancelOrder(u, order.order_id)).status, 'CANCELLED');
  await assert.rejects(shop.cancelOrder(u, order.order_id), code('NOT_CANCELLABLE'));
});

test('sign up, log in and tokens', async () => {
  const input = { email: 'a@example.com', password: 'correct horse', diet: 'veg', city: 'Pune' };
  const u = await signUp(input);
  await assert.rejects(signUp(input), code('EMAIL_TAKEN'));
  assert.equal((await logIn(input)).id, u.id);
  await assert.rejects(logIn({ ...input, password: 'wrong' }), code('BAD_LOGIN'));
  const req = (t: string) => new Request('http://x', { headers: { authorization: `Bearer ${t}` } });
  const token = await issueToken(u.id);
  assert.equal((await authenticate(req(token)))?.user.id, u.id);
  assert.equal(await authenticate(req(token.slice(0, -3) + 'abc')), null);
});
