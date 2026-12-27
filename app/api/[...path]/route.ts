// Twiggy Commerce REST API. A thin table over lib/commerce.ts: the rules live there, not here.
import { z } from 'zod';
import { authenticate, createUser, issueToken, logIn, signUp, updateProfile, type User } from '@/lib/auth';
import { clearCart, listOrders, trackOrder } from '@/lib/commerce';
import { CommerceError } from '@/lib/errors';
import { TOOLS } from '@/lib/tools';

export const maxDuration = 300; // the order-tracking stream stays open for one delivery

type Ctx = { req: Request; user: User; body: any; query: Record<string, any>; id: string };
type Route = [method: string, path: RegExp, handler: (c: Ctx) => Promise<unknown>];

/** Runs a tool with the same validation the MCP server applies. */
async function tool(name: string, user: User, args: unknown) {
  const parsed = z.object(TOOLS[name].input).safeParse(args);
  if (!parsed.success) throw new CommerceError('INVALID_INPUT', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  return TOOLS[name].run(user, parsed.data);
}

const sessionCookie = (token: string, maxAge = 45 * 86400) =>
  `session=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAge}${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`;
const signedIn = async (user: User) => Response.json({ user }, { headers: { 'Set-Cookie': sessionCookie(await issueToken(user.id)) } });

const PUBLIC: Route[] = [
  ['POST', /^auth\/signup$/, async (c) => signedIn(await signUp(c.body))],
  ['POST', /^auth\/login$/, async (c) => signedIn(await logIn(c.body))],
  ['POST', /^auth\/logout$/, async () => Response.json({ ok: true }, { headers: { 'Set-Cookie': sessionCookie('', 0) } })],
  // Required by the brief: a fresh user with this profile, and a token usable as the MCP bearer.
  ['POST', /^eval\/token$/, async (c) => ({ token: await issueToken((await createUser(c.body)).id) })],
];

const PRIVATE: Route[] = [
  ['GET', /^profile$/, async (c) => c.user],
  ['PUT', /^profile$/, (c) => updateProfile(c.user, c.body)],
  ['GET', /^token$/, async (c) => ({ token: await issueToken(c.user.id) })],
  ['GET', /^restaurants$/, (c) => tool('search_restaurants', c.user, c.query)],
  ['GET', /^restaurants\/([^/]+)\/menu$/, (c) => tool('get_menu', c.user, { ...c.query, restaurant_id: c.id })],
  ['GET', /^cart$/, (c) => tool('view_cart', c.user, {})],
  ['POST', /^cart$/, (c) => tool('add_to_cart', c.user, c.body)],
  ['PATCH', /^cart$/, (c) => tool('update_cart_item', c.user, c.body)],
  ['DELETE', /^cart$/, (c) => clearCart(c.user)],
  ['POST', /^orders\/preview$/, (c) => tool('preview_order', c.user, c.body)],
  ['GET', /^orders$/, (c) => listOrders(c.user)],
  ['POST', /^orders$/, (c) => tool('place_order', c.user, c.body)],
  ['GET', /^orders\/([^/]+)$/, (c) => tool('track_order', c.user, { order_id: c.id })],
  ['POST', /^orders\/([^/]+)\/cancel$/, (c) => tool('cancel_order', c.user, { order_id: c.id })],
  ['GET', /^orders\/([^/]+)\/events$/, orderEvents],
];

/** Server-sent events: one message per status change until the order is finished. */
async function orderEvents({ req, user, id }: Ctx) {
  await trackOrder(user, id); // 404 before the stream opens
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      let last = '';
      // ponytail: re-reads the order every 3s to notice a cancellation. Use LISTEN/NOTIFY if many people track at once.
      while (!req.signal.aborted) {
        const order = await trackOrder(user, id);
        if (order.status !== last) controller.enqueue(encoder.encode(`data: ${JSON.stringify(order)}\n\n`));
        last = order.status;
        if (last === 'DELIVERED' || last === 'CANCELLED') break;
        await new Promise((r) => setTimeout(r, 3000));
      }
      try { controller.close(); } catch { /* the browser already left */ }
    },
  });
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform' } });
}

/** Query strings are text. Turn "true" and "300" into what the schemas expect. */
function parseQuery(params: URLSearchParams) {
  const out: Record<string, any> = {};
  for (const [k, v] of params) {
    if (k === 'exclude_allergens') out[k] = v.split(',');
    else if (k === 'query') out[k] = v;
    else out[k] = v === 'true' ? true : v === 'false' ? false : v !== '' && !isNaN(Number(v)) ? Number(v) : v;
  }
  return out;
}

const STATUS: Record<string, number> = { NOT_FOUND: 404, BAD_LOGIN: 401, EMAIL_TAKEN: 409 };
const fail = (status: number, code: string, message: string) => Response.json({ error: { code, message } }, { status });

async function handle(req: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const path = (await params).path.join('/');
  const find = (routes: Route[]) => routes.find(([m, re]) => m === req.method && re.test(path));
  try {
    const open = find(PUBLIC);
    const route = open ?? find(PRIVATE);
    if (!route) return fail(404, 'NOT_FOUND', 'No such endpoint.');
    const auth = open ? null : await authenticate(req);
    if (!open && !auth) return fail(401, 'UNAUTHENTICATED', 'Log in first.');
    let body: any = {};
    if (req.method !== 'GET') {
      const text = await req.text();
      if (/\\u0000|\0/.test(text)) return fail(400, 'INVALID_INPUT', 'Null characters are not allowed.'); // Postgres cannot store them
      try { body = text ? JSON.parse(text) : {}; } catch { return fail(400, 'INVALID_JSON', 'The body is not valid JSON.'); }
    }
    const result = await route[2]({ req, user: auth?.user as User, body, query: parseQuery(new URL(req.url).searchParams), id: path.match(route[1])?.[1] ?? '' });
    return result instanceof Response ? result : Response.json(result);
  } catch (e) {
    if (e instanceof CommerceError) return fail(STATUS[e.code] ?? 422, e.code, e.message);
    console.error(req.method, path, e);
    return fail(500, 'INTERNAL', 'Something went wrong. Try again.');
  }
}
export { handle as GET, handle as POST, handle as PUT, handle as PATCH, handle as DELETE };
