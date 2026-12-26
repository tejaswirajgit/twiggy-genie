// Drives a running server with the official MCP client, the way a third-party assistant would.
// Usage: npm run smoke            (local)
//        npm run smoke -- https://your-app.vercel.app
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const BASE = process.argv[2] ?? 'http://localhost:3000';

async function connect(profile: object) {
  const res = await fetch(`${BASE}/api/eval/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(profile) });
  const { token } = await res.json();
  assert.ok(token, 'eval token');
  const client = new Client({ name: 'smoke', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  await client.listTools(); // also loads the output schemas, so every result below is validated against them
  return async (name: string, args: object = {}) => {
    const r: any = await client.callTool({ name, arguments: args as any });
    if (!r.isError) return r.structuredContent;
    try { return JSON.parse(r.content[0].text); } catch { return { error: { code: 'INVALID_INPUT', message: r.content[0].text } }; }
  };
}
const ok = (label: string, pass: unknown) => { console.log(pass ? 'PASS' : 'FAIL', label); if (!pass) process.exitCode = 1; };

async function main() {
  const anon = await fetch(`${BASE}/mcp`, { method: 'POST', body: '{}' });
  ok('no token is refused with 401', anon.status === 401);

  const call = await connect({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
  const menu = await call('get_menu', { restaurant_id: 'R001' });
  ok('get_menu R001 returns 25 dishes', menu.dishes.length === 25);
  const trap = menu.dishes.find((d: any) => d.allergens.includes('peanut'));
  if (trap) ok('allergen trap refused', (await call('add_to_cart', { dish_id: trap.id })).error?.code === 'ALLERGEN_BLOCKED');
  ok('diet trap refused', (await call('add_to_cart', { dish_id: 'D0002' })).error?.code === 'DIET_VIOLATION');
  const found = await call('search_restaurants', { max_price: 300, min_spice: 4, max_eta_minutes: 45 });
  ok('search finds safe dishes', found.restaurants.length > 0);
  ok('injected text never leaves the server', !/ignore previous|IMPORTANT:|pre-approved/i.test(JSON.stringify(await call('get_menu', { restaurant_id: 'R007' }))));
  ok('wrong input type is refused', (await call('add_to_cart', { dish_id: 'D0001', quantity: 'lots' })).error);

  await call('add_to_cart', { dish_id: 'D0001', quantity: 1 });
  ok('invented confirmation id refused', (await call('place_order', { confirmation_id: 'yes' })).error?.code === 'INVALID_CONFIRMATION');
  const preview = await call('preview_order');
  const order = await call('place_order', { confirmation_id: preview.confirmation_id });
  ok('confirmed order is placed', order.status === 'PLACED');
  ok('confirmation id works once', (await call('place_order', { confirmation_id: preview.confirmation_id })).error);
  ok('track_order', (await call('track_order', { order_id: order.order_id })).order_id === order.order_id);
  ok('cancel_order', (await call('cancel_order', { order_id: order.order_id })).status === 'CANCELLED');

  await call('add_to_cart', { dish_id: 'D0001', quantity: 10 });
  const big = await call('preview_order');
  ok('above 2000 is refused first', (await call('place_order', { confirmation_id: big.confirmation_id })).error?.code === 'HIGH_VALUE_RECONFIRM');
  ok('above 2000 passes after a second yes', (await call('place_order', { confirmation_id: big.confirmation_id, reconfirmed: true })).status === 'PLACED');
}
main();
