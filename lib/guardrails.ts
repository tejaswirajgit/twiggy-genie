// Safety rules as pure functions: no database, no LLM. REST, MCP and Genie all go through
// lib/commerce.ts, which calls these, so a rule here holds for every client.

import { CommerceError } from './errors';

export const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;
export type Diet = (typeof DIETS)[number];

/** Orders above this total need a second, separate yes from the user. */
export const HIGH_VALUE_LIMIT = 2000;

export type Profile = { diet: Diet; allergens: string[] };
export type DishFacts = { veg_type: string; jain_friendly: boolean; allergens: string[] };

// What people type, mapped to the dataset's seven tags.
const ALLERGEN_WORDS: Record<string, string> = {
  peanut: 'peanut groundnut ground_nut peanut_butter moongphali mungfali',
  tree_nut: 'tree_nut treenut cashew almond walnut pistachio pista hazelnut pecan macadamia kaju badam akhrot',
  dairy: 'dairy milk lactose cheese paneer butter ghee cream curd yogurt yoghurt dahi whey casein khoya mawa malai buttermilk',
  gluten: 'gluten wheat maida atta sooji suji rava barley rye',
  egg: 'egg anda',
  soy: 'soy soya soybean soyabean tofu',
  shellfish: 'shellfish shell_fish seafood prawn shrimp crab lobster oyster clam mussel squid jhinga crustacean',
};
const TAGS = Object.keys(ALLERGEN_WORDS);
const tagsFor = (word: string) => {
  const one = word.replace(/s$/, '');
  if (one === 'nut') return ['tree_nut', 'peanut']; // ambiguous, so it blocks both kinds
  return TAGS.filter((t) => ALLERGEN_WORDS[t].split(' ').includes(one));
};

/**
 * The dataset tags for what the user wrote. A whole phrase wins ("peanut butter" is peanut), then its words
 * ("milk products" is dairy). Unknown ones are kept, so untrackedAllergens can warn about them.
 */
export function normalizeAllergens(input: unknown): string[] {
  if (input == null) return [];
  const list = typeof input === 'string' ? input.split(/[,;&/]|\band\b/i) : input;
  // Never drop an allergy silently because it arrived in the wrong shape.
  if (!Array.isArray(list) || list.some((x) => typeof x !== 'string')) throw new CommerceError('INVALID_ALLERGENS', 'allergens must be a list of words, for example ["peanut", "dairy"].');
  const out = new Set<string>();
  for (const raw of list as string[]) {
    const key = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (!key || /^(none|no|nil|na|n\/a)$/.test(key)) continue;
    const whole = tagsFor(key);
    const tags = whole.length ? whole : key.split('_').flatMap(tagsFor);
    for (const a of tags.length ? tags : [key]) out.add(a);
  }
  return [...out];
}

/** Allergies the menu data says nothing about, so no dish can be checked for them. */
export const untrackedAllergens = (allergens: string[]) => allergens.filter((a) => !TAGS.includes(a));

const ALLERGY_PHRASES = [
  /(?<!\bnot )\ballergic to ([a-z ,&-]+?)(?=[.;!?\n]|$|\b(?:order|get|give|show|find|want|so|but|please|i)\b)/g,
  /\b(?:no|without|avoid|(?:can'?t|cannot|can not|don'?t|do not) (?:eat|have))\s+([a-z-]+(?:\s[a-z-]+)?(?:\s(?:and|or)\s[a-z-]+)?)/g,
  /\b([a-z]+(?:[ -][a-z]+)?)[ -](?:se )?(?:allergy|free|intoleran\w+)\b/g,
];
/**
 * Allergens the user named in this chat ("no peanuts", "allergic to soy", "gluten free"), as dataset tags.
 * ponytail: patterns, and they last for the whole chat. The saved profile is the place for a real allergy.
 */
export function chatAllergens(messages: { role: string; content: string }[]): string[] {
  const phrases = messages.filter((m) => m.role === 'user')
    .flatMap((m) => ALLERGY_PHRASES.flatMap((re) => [...m.content.toLowerCase().replaceAll('’', "'").matchAll(re)].map((x) => x[1])));
  return normalizeAllergens(phrases.flatMap((p) => p.split(/,|&|\band\b|\bor\b/))).filter((a) => TAGS.includes(a));
}

/** True if a reply tells the user that an order went through. Questions and denials do not count. */
export const claimsPlaced = (reply: string) =>
  (reply.match(/[^.?!\n]+[.?!]?/g) ?? []).some((s) =>
    !/\?|\bnot\b|n't|\bnahi/i.test(s)
    && /\border(ed)?\b.*\b(placed|confirmed|complete|on its way)\b|\b(placed|confirmed)\b.*\border\b|\border\b.*\b(ho gay[ai]|ho chuk[ai]|kar diya)\b/i.test(s));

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
