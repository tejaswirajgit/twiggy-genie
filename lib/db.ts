import { neon } from '@neondatabase/serverless';

export type Query = (text: string, params?: unknown[]) => Promise<any[]>;

// One connection per process, kept on globalThis so Next's dev reloads share it.
const store = globalThis as { __twiggyDb?: Promise<Query> };

async function connect(): Promise<Query> {
  const url = process.env.DATABASE_URL;
  if (url) {
    const sql = neon(url);
    return (text, params = []) => sql.query(text, params) as Promise<any[]>;
  }
  if (process.env.NODE_ENV === 'production') throw new Error('DATABASE_URL is not set');
  // Tests and keyless local runs use an in-memory Postgres (PGlite), seeded on start.
  const { PGlite } = await import('@electric-sql/pglite');
  const { seed } = await import('./seed');
  const db = new PGlite();
  const query: Query = async (text, params = []) => (await db.query(text, params)).rows;
  await seed(query);
  return query;
}

export async function q<T = any>(text: string, params: unknown[] = []): Promise<T[]> {
  store.__twiggyDb ??= connect();
  return (await store.__twiggyDb)(text, params);
}
