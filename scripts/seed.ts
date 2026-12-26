import { q } from '../lib/db';
import { seed } from '../lib/seed';

async function main() {
  await seed(q);
  const [counts] = await q('SELECT (SELECT count(*)::int FROM restaurants) AS restaurants, (SELECT count(*)::int FROM dishes) AS dishes');
  console.log('Seeded', counts);
}
main();
