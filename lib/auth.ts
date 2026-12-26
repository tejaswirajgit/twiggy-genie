import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { q } from './db';
import { CommerceError } from './errors';
import { CITIES, normalizeCity } from './eta';
import { normalizeAllergens, normalizeDiet, type Diet } from './guardrails';

export type User = {
  id: string; email: string | null; name: string; address: string; city: string; lat: number; lng: number;
  diet: Diet; allergens: string[]; budget: number;
};
const USER_COLUMNS = 'id, email, name, address, city, lat, lng, diet, allergens, budget';

function secret() {
  const value = process.env.AUTH_SECRET;
  if (!value && process.env.NODE_ENV === 'production') throw new Error('AUTH_SECRET is not set');
  return new TextEncoder().encode(value || 'local-development-only-secret');
}

// ---- passwords: scrypt with a random salt per user ----
function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${scryptSync(password, salt, 64).toString('hex')}`;
}
function passwordMatches(password: string, stored: string) {
  const [salt, hash] = stored.split(':').map((h) => Buffer.from(h, 'hex'));
  return timingSafeEqual(scryptSync(password, salt, 64), hash);
}

// ---- tokens: one signed JWT is both the web session cookie and the MCP bearer token ----
export const issueToken = (userId: string) =>
  new SignJWT({}).setProtectedHeader({ alg: 'HS256' }).setSubject(userId).setIssuedAt().setExpirationTime('45d').sign(secret());

const bearer = (req: Request) => req.headers.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
const cookie = (req: Request) => req.headers.get('cookie')?.match(/(?:^|;\s*)session=([^;]+)/)?.[1];

export async function authenticate(req: Request, opts: { bearerOnly?: boolean } = {}): Promise<{ user: User; token: string } | null> {
  const token = bearer(req) ?? (opts.bearerOnly ? undefined : cookie(req));
  if (!token) return null;
  const verified = await jwtVerify(token, secret(), { algorithms: ['HS256'] }).catch(() => null);
  if (!verified?.payload.sub) return null;
  const [user] = await q<User>(`SELECT ${USER_COLUMNS} FROM users WHERE id = $1`, [verified.payload.sub]);
  return user ? { user, token } : null;
}

// ---- users ----
function parseProfile(input: any) {
  const city = normalizeCity(input?.city);
  if (!city) throw new CommerceError('INVALID_PROFILE', `city must be one of: ${Object.keys(CITIES).join(', ')}`);
  const diet = normalizeDiet(input.diet);
  if (!diet) throw new CommerceError('INVALID_PROFILE', 'diet must be one of: veg, jain, eggetarian, nonveg');
  const budget = input.budget == null || input.budget === '' ? 500 : Math.round(Number(input.budget));
  if (!(budget > 0 && budget <= 100_000)) throw new CommerceError('INVALID_PROFILE', 'budget must be between 1 and 100000');
  return {
    name: String(input.name ?? '').trim().slice(0, 80),
    address: String(input.address ?? '').trim().slice(0, 200) || `${city} city centre`,
    city, ...CITIES[city], diet, allergens: normalizeAllergens(input.allergens), budget,
  };
}

export async function createUser(input: any, login?: { email: string; password: string }): Promise<User> {
  const p = parseProfile(input);
  const [user] = await q<User>(
    `INSERT INTO users (email, password_hash, name, address, city, lat, lng, diet, allergens, budget)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::text[], $10) ON CONFLICT (email) DO NOTHING RETURNING ${USER_COLUMNS}`,
    [login?.email ?? null, login ? hashPassword(login.password) : null, p.name, p.address, p.city, p.lat, p.lng, p.diet, p.allergens, p.budget],
  );
  if (!user) throw new CommerceError('EMAIL_TAKEN', 'An account with this email already exists.');
  return user;
}

export async function signUp(input: any) {
  const email = String(input?.email ?? '').trim().toLowerCase();
  const password = String(input?.password ?? '');
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new CommerceError('INVALID_EMAIL', 'Enter a valid email address.');
  if (password.length < 8 || password.length > 200) throw new CommerceError('WEAK_PASSWORD', 'Password must be at least 8 characters.');
  return createUser(input, { email, password });
}

export async function logIn(input: any): Promise<User> {
  const [row] = await q(`SELECT ${USER_COLUMNS}, password_hash FROM users WHERE email = $1`, [String(input?.email ?? '').trim().toLowerCase()]);
  if (!row?.password_hash || !passwordMatches(String(input?.password ?? ''), row.password_hash)) {
    throw new CommerceError('BAD_LOGIN', 'Email or password is wrong.');
  }
  const { password_hash: _, ...user } = row;
  return user;
}

export async function updateProfile(user: User, input: any): Promise<User> {
  const p = parseProfile({ ...user, ...input });
  const [updated] = await q<User>(
    `UPDATE users SET name = $2, address = $3, city = $4, lat = $5, lng = $6, diet = $7, allergens = $8::text[], budget = $9
     WHERE id = $1 RETURNING ${USER_COLUMNS}`,
    [user.id, p.name, p.address, p.city, p.lat, p.lng, p.diet, p.allergens, p.budget],
  );
  return updated;
}
