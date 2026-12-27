// A free model may refuse, or accept a call and never answer. Google's API is faked here: no key, no network.
import assert from 'node:assert/strict';
import test from 'node:test';

delete process.env.DATABASE_URL;
delete process.env.LLM_MODEL;
process.env.GOOGLE_GENERATIVE_AI_API_KEY = 'fake';
process.env.AUTH_SECRET ||= 'a-long-secret-used-only-in-this-test';

test('Genie answers when a model refuses and the next goes silent, and an unanswered preview ends', async () => {
  const { createUser, issueToken } = await import('../lib/auth');
  const { runGenie } = await import('../lib/agent');
  const { POST } = await import('../app/mcp/route');
  const tried: string[] = [];
  let silent = 1;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: any, init: any) => {
    const url = String(input);
    if (url.includes('/mcp')) return init?.method === 'POST' ? POST(new Request(url, init)) : new Response(null, { status: 405 });
    if (!url.includes('generativelanguage')) return realFetch(input, init);
    const id = url.match(/models\/([^:]+)/)![1];
    tried.push(id);
    if (id === 'gemini-3.5-flash-lite') return Response.json({ error: { code: 429, message: 'quota', status: 'RESOURCE_EXHAUSTED' } }, { status: 429 });
    if (silent-- > 0) return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
    const reply = { candidates: [{ content: { role: 'model', parts: [{ text: `Hello from ${id}` }] }, finishReason: 'STOP' }] };
    return new Response(`data: ${JSON.stringify(reply)}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
  try {
    const user = await createUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    let said = '';
    for await (const e of runGenie({ user, token: await issueToken(user.id), origin: 'http://localhost', messages: [{ role: 'user', content: 'hi' }] })) {
      if (e.type === 'text') said += e.text;
    }
    assert.equal(said, 'Hello from gemini-3.1-flash-lite');
    // The same fake model, now chatting about something else while a preview waits: that preview must end.
    const shop = await import('../lib/commerce');
    const dish = (await shop.searchRestaurants(user, {})).restaurants.find((r) => r.is_open)!.matching_dishes[0];
    await shop.addToCart(user, { dish_id: dish.id });
    const old = await shop.previewOrder(user);
    assert.equal((await shop.pendingConfirmations(user)).length, 1);
    const seen = [...tried];
    for await (const _ of runGenie({ user, token: await issueToken(user.id), origin: 'http://localhost', messages: [{ role: 'user', content: 'show me something else' }] }));
    assert.equal((await shop.pendingConfirmations(user)).length, 0);
    await assert.rejects(shop.placeOrder(user, old.confirmation_id), (e: any) => e.code === 'CONFIRMATION_EXPIRED');
    assert.deepEqual(seen, ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.1-flash-lite']);
  } finally {
    globalThis.fetch = realFetch;
  }
});
