// Genie chat endpoint. Streams one JSON event per line: text, tool_call, tool_result, done or error.
import { runGenie, type ChatMessage } from '@/lib/agent';
import { authenticate } from '@/lib/auth';
import { q } from '@/lib/db';

export const maxDuration = 120;
const DAILY_LIMIT = 150; // per user, protects the free LLM quota

export async function POST(req: Request) {
  const auth = await authenticate(req);
  if (!auth) return Response.json({ error: { code: 'UNAUTHENTICATED', message: 'Log in first.' } }, { status: 401 });

  const body = await req.json().catch(() => null);
  const messages: ChatMessage[] = (Array.isArray(body?.messages) ? body.messages : [])
    .filter((m: any) => (m?.role === 'user' || m?.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-20)
    .map((m: any) => ({ role: m.role, content: m.content.slice(0, 2000) }));
  if (messages.at(-1)?.role !== 'user') return Response.json({ error: { code: 'INVALID_INPUT', message: 'messages must end with a user message.' } }, { status: 400 });

  const [{ chat_count }] = await q(
    `UPDATE users SET chat_count = CASE WHEN chat_day = current_date THEN chat_count + 1 ELSE 1 END, chat_day = current_date WHERE id = $1 RETURNING chat_count`,
    [auth.user.id],
  );
  if (chat_count > DAILY_LIMIT) return Response.json({ error: { code: 'DAILY_LIMIT', message: 'You have reached today\'s message limit.' } }, { status: 429 });

  const events = runGenie({ ...auth, origin: new URL(req.url).origin, messages, signal: req.signal });
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async pull(controller) {
      const { value, done } = await events.next();
      if (done) controller.close();
      else controller.enqueue(encoder.encode(JSON.stringify(value) + '\n'));
    },
    async cancel() { await events.return(undefined); },
  });
  return new Response(stream, { headers: { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-cache, no-transform' } });
}
