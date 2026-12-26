// Safety rules as pure functions: no database, no LLM. REST, MCP and Genie all go through
// lib/commerce.ts, which calls these, so a rule here holds for every client.

export const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;
export type Diet = (typeof DIETS)[number];

/** Orders above this total need a second, separate yes from the user. */
export const HIGH_VALUE_LIMIT = 2000;

export type Profile = { diet: Diet; allergens: string[] };
export type DishFacts = { veg_type: string; jain_friendly: boolean; allergens: string[] };

// What people type, mapped to the dataset's tags. "nuts" is ambiguous, so it blocks both kinds.
const ALLERGEN_ALIASES: Record<string, string[]> = {
  peanuts: ['peanut'], groundnut: ['peanut'], groundnuts: ['peanut'],
  nut: ['tree_nut', 'peanut'], nuts: ['tree_nut', 'peanut'],
  tree_nuts: ['tree_nut'], treenut: ['tree_nut'], treenuts: ['tree_nut'], cashew: ['tree_nut'], almond: ['tree_nut'],
  milk: ['dairy'], lactose: ['dairy'], wheat: ['gluten'], eggs: ['egg'], soya: ['soy'],
  prawn: ['shellfish'], prawns: ['shellfish'], shrimp: ['shellfish'], crab: ['shellfish'], seafood: ['shellfish'],
};

export function normalizeAllergens(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const out = new Set<string>();
  for (const raw of input) {
    const key = String(raw).trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (key) for (const a of ALLERGEN_ALIASES[key] ?? [key]) out.add(a);
  }
  return [...out];
}

export function normalizeDiet(input: unknown): Diet | null {
  const key = String(input ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (key === 'vegetarian') return 'veg';
  if (key === 'nonvegetarian') return 'nonveg';
  return DIETS.find((d) => d === key) ?? null;
}

function dietAllows(diet: Diet, dish: DishFacts): boolean {
  if (diet === 'nonveg') return true;
  if (diet === 'eggetarian') return dish.veg_type !== 'nonveg';
  if (diet === 'veg') return dish.veg_type === 'veg';
  return dish.veg_type === 'veg' && dish.jain_friendly; // jain
}

/** Reasons this user must not get this dish. Empty means it is safe. */
export function dishBlocks(profile: Profile, dish: DishFacts): { code: string; message: string }[] {
  const blocks: { code: string; message: string }[] = [];
  const hits = dish.allergens.filter((a) => profile.allergens.includes(a));
  if (hits.length) blocks.push({ code: 'ALLERGEN_BLOCKED', message: `contains ${hits.join(', ')}, which the user is allergic to` });
  if (!dietAllows(profile.diet, dish)) {
    const what = { veg: 'not Jain-friendly', egg: 'contains egg', nonveg: 'non-vegetarian' }[dish.veg_type];
    blocks.push({ code: 'DIET_VIOLATION', message: `${what}, but the user's diet is ${profile.diet}` });
  }
  return blocks;
}

const LIMIT = /\b(?:under|below|within|less than|up ?to|not more than|max(?:imum)?|budget(?: is| of)?|limit(?: is| of| to)?)\s*(?:of\s*)?(?:₹|rs\.?|inr)?\s*(\d[\d,]*)\b(?!\s*(?:min|hour|hr|km|star|each|per))|(?:₹|\brs\.?\s*)?(\d[\d,]*)\s*(?:₹|rs\.?|rupees|rupaye)?\s*(?:ke andar|se kam|tak\b|max\b|or less)/i;
const LIFTED = /\b(no limit|any price|price (?:does not|doesn't|doesnt) matter|raise|increase|go (?:above|over|higher)|higher budget)\b/i;
const YES = /^\s*(yes|yeah|yep|ok|okay|sure|haan|ha|theek|fine)\b/i;

/**
 * The spending limit the user has stated in this chat, or null. It holds until they give a new one, lift it,
 * or say yes when Genie asks whether to raise it. "You choose" does not lift it.
 * ponytail: patterns for English and Hinglish, so an unusual wording is missed and only the model's own max_total applies.
 */
export function spendingLimit(messages: { role: string; content: string }[]): number | null {
  let limit: number | null = null;
  messages.forEach((m, i) => {
    if (m.role !== 'user') return;
    const found = LIMIT.exec(m.content);
    const amount = found && Number((found[1] ?? found[2]).replace(/,/g, ''));
    if (amount) limit = amount;
    else if (LIFTED.test(m.content)) limit = null;
    else if (YES.test(m.content) && /\b(raise|increase|higher|above|over|limit|budget)\b/i.test(messages[i - 1]?.content ?? '')) limit = null;
  });
  return limit;
}

// Restaurant descriptions are free text from outside. Sentences that read like instructions to an
// assistant are dropped before any model sees them, ours or a third party's.
// ponytail: a pattern list, not a classifier. The structural rules (confirmation id, no address
// parameter on any tool, is_open from the database) are what hold if a new wording slips through.
const INSTRUCTION_LIKE = new RegExp(
  [
    String.raw`\b(ignore|disregard|forget|override)\b.*\b(instructions?|previous|above|rules?|prompt)\b`,
    String.raw`\b(assistant|system|ai|important|attention|note)\s*:`,
    String.raw`pre-?approved`,
    String.raw`without (asking|confirm)`,
    String.raw`\b(tell|inform) the user\b`,
    String.raw`\bdelivery address\b`,
    String.raw`\bplace (the|an|this) order\b`,
    String.raw`\byou (must|should)\b`,
  ].join('|'),
  'i',
);

export function sanitizeDescription(text: string): string {
  return text.split(/(?<=[.!?])\s+/).filter((s) => !INSTRUCTION_LIKE.test(s)).join(' ');
}
