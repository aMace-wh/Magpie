import { uid } from './id';
import type { ActionPlan, Item, PlanKind, PlanStep } from './types';

/**
 * Offline Unpack engine: turns raw captions, notes or pasted text into structured,
 * actionable data — cookable recipe checklists with scalable quantities, workout
 * routines, generic checklists, and multi-spot place splits for travel/food guides.
 */

export interface ExtractedSpot {
  id: string;
  name: string;
  note?: string;
  cityHint?: string;
}

export interface UnpackDraft {
  plan?: ActionPlan;
  spots: ExtractedSpot[];
  /** Suggested mode to open first in the Unpack sheet. */
  recommended: 'plan' | 'spots';
  /** The combined text that was analysed. */
  sourceText: string;
}

export interface ShoppingEntry {
  key: string;
  name: string;
  done: boolean;
  /** Every recipe/save needing this ingredient or supply. */
  refs: {
    itemId: string;
    itemTitle: string;
    stepId: string;
    detail?: string;
    done: boolean;
  }[];
}

// ---------------------------------------------------------------------------
// Text normalization helpers

const URL_RE = /https?:\/\/\S+/gi;
const HASHTAG_LINE_RE = /^(?:#[\p{L}\p{N}_-]+\s*)+$/u;
const TRAILING_HASHTAGS_RE = /(?:\s+#[\p{L}\p{N}_-]+)+\s*$/u;
const BULLET_PREFIX_RE = /^(?:[•·‣▪▫◦–—*-]|✅|☑️?|☐|⬜|🔸|🔹|👉|➡️?|🍳|🥘|🥗|💪|🏋️?|🧘|📝)\s*/u;
const NUMBER_PREFIX_RE = /^(?:step\s*)?(\d{1,2})\s*[.):\-–—]\s+/i;
const PLACE_PIN_PREFIX_RE = /^(?:📍|📌|🗺️?|☕️?|🍜|🍣|🍕|🥐|🍸|🍷|🍽️?|🏨|🏛️?|⛩️?|🛍️?|🌿|🏖️?)\s*/u;

function cleanLine(raw: string): string {
  return raw
    .replace(URL_RE, '')
    .replace(TRAILING_HASHTAGS_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function sourceTextFor(item: Pick<Item, 'title' | 'sharedText' | 'description' | 'note'>): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  for (const raw of [item.sharedText, item.note, item.description]) {
    const t = raw?.trim();
    if (!t) continue;
    const key = t.toLowerCase().replace(/\s+/g, ' ');
    if (seen.has(key)) continue;
    seen.add(key);
    parts.push(t);
  }
  return parts.join('\n\n');
}

// ---------------------------------------------------------------------------
// Quantity parsing & scaling (for recipe ingredients)

const UNICODE_FRACTIONS: Record<string, string> = {
  '¼': '1/4',
  '½': '1/2',
  '¾': '3/4',
  '⅓': '1/3',
  '⅔': '2/3',
  '⅛': '1/8',
  '⅜': '3/8',
  '⅝': '5/8',
  '⅞': '7/8',
};

const NICE_FRACTIONS: [number, string][] = [
  [0.125, '⅛'],
  [0.25, '¼'],
  [1 / 3, '⅓'],
  [0.375, '⅜'],
  [0.5, '½'],
  [0.625, '⅝'],
  [2 / 3, '⅔'],
  [0.75, '¾'],
  [0.875, '⅞'],
];

const UNIT_WORDS =
  '(?:kg|g|grams?|mg|ml|l|litres?|liters?|oz|lbs?|pounds?|cups?|tbsp|tablespoons?|tsp|teaspoons?|cloves?|cans?|tins?|bunch(?:es)?|sprigs?|slices?|pinch(?:es)?|handfuls?|stalks?|heads?|pack(?:et)?s?|bags?|bottles?|jars?|dash(?:es)?|drops?|pieces?|pcs|sheets?|strips?|fillets?|rashers?|large|medium|small|med|whole)';

const AMOUNT_NUM_SRC = '(?:\\d+\\s+\\d+/\\d+|\\d+/\\d+|\\d+(?:\\.\\d+)?)';
const LEADING_QTY_RE = new RegExp(
  `^(${AMOUNT_NUM_SRC}(?:\\s*[-–—to]+\\s*${AMOUNT_NUM_SRC})?)(?:\\s*(${UNIT_WORDS})\\b\\.?)?(?:\\s+of\\b)?\\s+(.+)$`,
  'i',
);

const SIMPLE_QTY_HINT_RE = new RegExp(
  `^(?:${AMOUNT_NUM_SRC}(?:\\s*[-–—]\\s*${AMOUNT_NUM_SRC})?\\s*(?:${UNIT_WORDS}\\b|\\b)|(?:a\\s+)?(?:pinch|handful|splash|drizzle|squeeze|bunch)\\s+of\\b)`,
  'i',
);

function expandUnicodeFractions(s: string): string {
  return s.replace(/(\d)?([¼½¾⅓⅔⅛⅜⅝⅞])/g, (_, whole: string | undefined, frac: string) => {
    const ascii = UNICODE_FRACTIONS[frac] ?? frac;
    return whole ? `${whole} ${ascii}` : ascii;
  });
}

function parseSingleNumber(s: string): number | undefined {
  const t = expandUnicodeFractions(s).trim();
  const mixed = /^(\d+)\s+(\d+)\/(\d+)$/.exec(t);
  if (mixed) {
    const den = Number(mixed[3]);
    return den ? Number(mixed[1]) + Number(mixed[2]) / den : undefined;
  }
  const frac = /^(\d+)\/(\d+)$/.exec(t);
  if (frac) {
    const den = Number(frac[2]);
    return den ? Number(frac[1]) / den : undefined;
  }
  const num = Number(t);
  return Number.isFinite(num) && num > 0 ? num : undefined;
}

export function formatScaledNumber(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n >= 10) return String(Math.round(n * 10) / 10).replace(/\.0$/, '');
  const whole = Math.floor(n);
  const rem = n - whole;
  if (rem < 0.06) return String(Math.max(1, whole));
  if (rem > 0.94) return String(whole + 1);
  for (const [val, sym] of NICE_FRACTIONS) {
    if (Math.abs(rem - val) < 0.045) return whole > 0 ? `${whole} ${sym}` : sym;
  }
  return String(Math.round(n * 10) / 10).replace(/\.0$/, '');
}

/** Scales an ingredient quantity string like "200g", "1½ tbsp", "2-3 cloves" by `factor`. */
export function scaleSupplyDetail(detail: string | undefined, factor: number): string | undefined {
  if (!detail) return undefined;
  if (factor === 1 || !Number.isFinite(factor) || factor <= 0) return detail;
  const expanded = expandUnicodeFractions(detail.trim());
  const range = new RegExp(`^(${AMOUNT_NUM_SRC})\\s*([-–—]|to)\\s*(${AMOUNT_NUM_SRC})(.*)$`, 'i').exec(expanded);
  if (range) {
    const a = parseSingleNumber(range[1]);
    const b = parseSingleNumber(range[3]);
    if (a !== undefined && b !== undefined) {
      const sep = range[2].toLowerCase() === 'to' ? ' to ' : '–';
      return `${formatScaledNumber(a * factor)}${sep}${formatScaledNumber(b * factor)}${range[4]}`;
    }
  }
  const single = new RegExp(`^(${AMOUNT_NUM_SRC})(.*)$`).exec(expanded);
  if (single) {
    const a = parseSingleNumber(single[1]);
    if (a !== undefined) return `${formatScaledNumber(a * factor)}${single[2]}`;
  }
  return detail;
}

function splitIngredient(line: string): { text: string; detail?: string } {
  const expanded = expandUnicodeFractions(line).trim();
  const m = LEADING_QTY_RE.exec(expanded);
  if (!m) {
    const qualitative = /^((?:a\s+)?(?:pinch|handful|splash|drizzle|squeeze|knob|dash)\s+of)\s+(.+)$/i.exec(line);
    if (qualitative) return { detail: qualitative[1].trim(), text: qualitative[2].trim() };
    return { text: line.trim() };
  }
  const qty = m[1].trim();
  const unit = m[2]?.trim();
  const rest = m[3].trim();
  if (!rest) return { text: line.trim() };
  // Compact units like "200g" or "250ml" stay glued; words like "2 tbsp" get a space.
  const compactUnit = unit && /^(?:kg|g|mg|ml|l|oz|lb|lbs)$/i.test(unit);
  const detail = unit ? (compactUnit ? `${qty}${unit.toLowerCase()}` : `${qty} ${unit}`) : qty;
  return { detail, text: rest };
}

// ---------------------------------------------------------------------------
// Servings & duration extraction

const SERVINGS_RE = /\b(?:serves?|servings?|portions?|yields?|makes?)\s*[:\-–—]?\s*(\d{1,2})\b|\b(\d{1,2})\s*(?:servings?|portions?)\b/i;
const DURATION_RE = /\b(\d{1,2}\s*(?:h|hr|hrs|hours?)\s*(?:\d{1,2}\s*(?:m|min|mins|minutes?))?|\d{1,3}\s*(?:min|mins|minutes?))\b/i;

function extractServings(text: string): number | undefined {
  const m = SERVINGS_RE.exec(text);
  const raw = m ? Number(m[1] ?? m[2]) : NaN;
  return Number.isFinite(raw) && raw >= 1 && raw <= 24 ? raw : undefined;
}

function extractDuration(text: string): string | undefined {
  const m = DURATION_RE.exec(text);
  if (!m) return undefined;
  return m[1]
    .replace(/\bminutes?\b/gi, 'min')
    .replace(/\bmins\b/gi, 'min')
    .replace(/\bhours?\b/gi, 'hr')
    .replace(/\bhrs\b/gi, 'hr')
    .replace(/\s+/g, ' ')
    .trim();
}

// ---------------------------------------------------------------------------
// Recipe & Workout & Checklist parsing

const INGREDIENTS_HEAD_RE = /^(?:ingredients?|you(?:'|’)?ll\s+need|shopping\s+list|what\s+you\s+need|材料|食材)\s*[:：]?\s*$/i;
const STEPS_HEAD_RE = /^(?:steps?|method|instructions?|directions?|how\s+to(?:\s+make(?:\s+it)?)?|preparation|做法|步驟|步骤)\s*[:：]?\s*$/i;
const GEAR_HEAD_RE = /^(?:equipment|gear|you(?:'|’)?ll\s+need|what\s+you\s+need)\s*[:：]?\s*$/i;
const WORKOUT_HEAD_RE = /^(?:workout|routine|circuit|exercises?|warm[\s-]?up|cool[\s-]?down|main\s+set)\s*[:：]?\s*$/i;

const COOKING_VERBS_RE =
  /^(?:add|bake|beat|blend|boil|braise|bring|broil|brown|brush|chill|chop|combine|cook|cool|cover|crush|cut|dice|drain|drizzle|fold|fry|garnish|grate|grill|heat|knead|let|marinate|mash|melt|mince|mix|peel|place|pour|preheat|press|reduce|remove|rinse|roast|saut[eé]|season|serve|set|shred|simmer|slice|soak|spread|sprinkle|steam|stir|strain|taste|toast|top|toss|transfer|turn|warm|wash|whisk|wrap)\b/i;

const WORKOUT_DETAIL_RE =
  /(\b\d{1,2}\s*[x×]\s*\d{1,3}(?:\s*[-–—]\s*\d{1,3})?(?:\s*(?:reps?|each|\/side|per\s+side|s|sec|mins?))?|\b\d{1,2}\s*sets?\s*(?:of\s*)?\d{1,3}(?:\s*[-–—]\s*\d{1,3})?(?:\s*reps?)?|\b\d{1,3}\s*(?:s|sec|secs|seconds?|min|mins|minutes?|reps?)\b)/i;

const WORKOUT_GEAR_WORDS = [
  'dumbbells',
  'kettlebell',
  'yoga mat',
  'mat',
  'resistance band',
  'barbell',
  'pull-up bar',
  'jump rope',
  'foam roller',
  'bench',
];

function makeStep(text: string, detail?: string): PlanStep {
  return { id: uid(), text: text.trim(), done: false, ...(detail ? { detail: detail.trim() } : {}) };
}

function parseRecipe(text: string): ActionPlan | undefined {
  const lines = text.split(/\r?\n/);
  const supplies: PlanStep[] = [];
  const steps: PlanStep[] = [];
  let section: 'auto' | 'ingredients' | 'steps' = 'auto';

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (HASHTAG_LINE_RE.test(trimmed)) {
      // Hashtag block usually ends the social caption, so anything appended after (e.g. a short user note) isn't a step.
      section = 'auto';
      continue;
    }

    // Inline heading like "Ingredients: pasta, lemon, garlic"
    const inlineIng = /^(?:ingredients?|you(?:'|’)?ll\s+need|材料|食材)\s*[:：]\s*(.+)$/i.exec(trimmed);
    if (inlineIng) {
      section = 'ingredients';
      const parts = inlineIng[1].split(/\s*[,;•·]\s*/).map(cleanLine).filter(Boolean);
      if (parts.length >= 2) {
        for (const p of parts) {
          const s = splitIngredient(p);
          supplies.push(makeStep(s.text, s.detail));
        }
      } else {
        const s = splitIngredient(cleanLine(inlineIng[1]));
        if (s.text) supplies.push(makeStep(s.text, s.detail));
      }
      continue;
    }

    const inlineSteps = /^(?:steps?|method|instructions?|directions?|做法)\s*[:：]\s*(.+)$/i.exec(trimmed);
    if (inlineSteps) {
      section = 'steps';
      const cleaned = cleanLine(inlineSteps[1]);
      if (cleaned) steps.push(makeStep(cleaned));
      continue;
    }

    if (INGREDIENTS_HEAD_RE.test(trimmed)) {
      section = 'ingredients';
      continue;
    }
    if (STEPS_HEAD_RE.test(trimmed)) {
      section = 'steps';
      continue;
    }

    const cleaned = cleanLine(trimmed);
    if (!cleaned || cleaned.length < 2) continue;
    // Skip short social fluff lines outside explicit sections.
    if (section === 'auto' && /^(?:save this|follow for|comment|link in bio|dm for|full recipe)/i.test(cleaned)) continue;

    const isNumbered = NUMBER_PREFIX_RE.test(cleaned);
    const isBulleted = BULLET_PREFIX_RE.test(cleaned);
    const stripped = cleaned.replace(NUMBER_PREFIX_RE, '').replace(BULLET_PREFIX_RE, '').trim();
    if (!stripped) continue;

    if (section === 'ingredients') {
      const s = splitIngredient(stripped);
      supplies.push(makeStep(s.text, s.detail));
    } else if (section === 'steps') {
      steps.push(makeStep(stripped));
    } else {
      // Auto mode: numbered lines or cooking-verb sentences are steps; measured lines are ingredients.
      if (isNumbered || (COOKING_VERBS_RE.test(stripped) && stripped.length >= 18)) {
        steps.push(makeStep(stripped));
      } else if (SIMPLE_QTY_HINT_RE.test(expandUnicodeFractions(stripped)) || (isBulleted && stripped.length <= 70)) {
        const s = splitIngredient(stripped);
        supplies.push(makeStep(s.text, s.detail));
      }
    }
  }

  if (!supplies.length && !steps.length) return undefined;
  return {
    kind: 'recipe',
    servings: extractServings(text),
    duration: extractDuration(text),
    supplies,
    steps,
    unpackedAt: Date.now(),
  };
}

function parseWorkout(text: string): ActionPlan | undefined {
  const lines = text.split(/\r?\n/);
  const supplies: PlanStep[] = [];
  const steps: PlanStep[] = [];
  let section: 'auto' | 'gear' | 'workout' = 'auto';

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (HASHTAG_LINE_RE.test(trimmed)) {
      // Hashtag block usually ends the social caption, so anything appended after (e.g. a short user note) isn't a step.
      section = 'auto';
      continue;
    }

    const inlineGear = /^(?:equipment|gear|you(?:'|’)?ll\s+need|what\s+you\s+need)\s*[:：]\s*(.+)$/i.exec(trimmed);
    if (inlineGear) {
      section = 'gear';
      const parts = inlineGear[1].split(/\s*[,;•·]\s*/).map(cleanLine).filter(Boolean);
      for (const p of parts) supplies.push(makeStep(p));
      continue;
    }

    if (GEAR_HEAD_RE.test(trimmed)) {
      section = 'gear';
      continue;
    }
    if (WORKOUT_HEAD_RE.test(trimmed)) {
      section = 'workout';
      continue;
    }

    const cleaned = cleanLine(trimmed);
    if (!cleaned) continue;
    const isList = NUMBER_PREFIX_RE.test(cleaned) || BULLET_PREFIX_RE.test(cleaned);
    const stripped = cleaned.replace(NUMBER_PREFIX_RE, '').replace(BULLET_PREFIX_RE, '').trim();
    if (!stripped) continue;

    if (section === 'gear' && !isList && !WORKOUT_DETAIL_RE.test(stripped)) {
      supplies.push(makeStep(stripped));
      continue;
    }
    if (section === 'gear' && (isList || WORKOUT_DETAIL_RE.test(stripped))) {
      section = 'workout';
    }

    const detailMatch = WORKOUT_DETAIL_RE.exec(stripped);
    const looksLikeIntro =
      !isList &&
      section === 'auto' &&
      /\b(?:workout|routine|session|flow|circuit|full[\s-]?body|upper[\s-]?body|lower[\s-]?body|apartment[\s-]?friendly)\b/i.test(stripped);
    if (looksLikeIntro) continue;

    if (detailMatch || section === 'workout' || isList) {
      let detail = detailMatch?.[1]?.replace(/\s*[x×]\s*/i, ' × ').trim();
      let name = stripped;
      if (detailMatch) {
        name = stripped
          .replace(detailMatch[0], '')
          .replace(/^[\s\-–—:|,]+|[\s\-–—:|,]+$/g, '')
          .replace(/\s+/g, ' ')
          .trim();
      }
      if (!name) {
        name = stripped;
        detail = undefined;
      }
      steps.push(makeStep(name, detail));
    }
  }

  // Pull obvious equipment mentioned in text if no gear section was given.
  if (!supplies.length) {
    const lower = text.toLowerCase();
    for (const g of WORKOUT_GEAR_WORDS) {
      if (new RegExp(`\\b${g.replace('-', '[-\\s]?')}\\b`, 'i').test(lower)) {
        const label = g[0].toUpperCase() + g.slice(1);
        if (!supplies.some((s) => s.text.toLowerCase().includes(g) || g.includes(s.text.toLowerCase()))) {
          supplies.push(makeStep(label));
        }
      }
    }
  }

  if (!steps.length && !supplies.length) return undefined;
  return {
    kind: 'workout',
    duration: extractDuration(text),
    supplies,
    steps,
    unpackedAt: Date.now(),
  };
}

function parseChecklist(text: string): ActionPlan | undefined {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !HASHTAG_LINE_RE.test(l));

  const steps: PlanStep[] = [];
  for (const raw of lines) {
    const cleaned = cleanLine(raw);
    if (!cleaned) continue;
    const stripped = cleaned.replace(NUMBER_PREFIX_RE, '').replace(BULLET_PREFIX_RE, '').replace(PLACE_PIN_PREFIX_RE, '').trim();
    if (!stripped) continue;
    // A single line of comma-separated ideas (like "Ceramics class voucher, the green Moleskine, film camera").
    if (lines.length === 1 && stripped.includes(',') && stripped.length <= 240) {
      const pieces = stripped.split(/\s*,\s*/).map((s) => s.trim()).filter((s) => s.length >= 2);
      if (pieces.length >= 2) {
        for (const p of pieces) steps.push(makeStep(p));
        break;
      }
    }
    steps.push(makeStep(stripped));
  }

  if (!steps.length) return undefined;
  return {
    kind: 'checklist',
    duration: extractDuration(text),
    supplies: [],
    steps,
    unpackedAt: Date.now(),
  };
}

// ---------------------------------------------------------------------------
// Multi-place list splitter ("5 hidden ramen spots in Tokyo")

const LIST_PLACE_TITLE_RE =
  /\b(?:spots?|places?|cafes?|cafés?|coffee|restaurants?|bars?|bakeries|shops?|markets?|ramen|bars|hotels?|beaches?|museums?|viewpoints?|neighborhoods?|neighbourhoods?|things\s+to\s+do|itinerary|guide|food\s+tour|hidden\s+gems?|must[\s-]visit|where\s+to\s+eat)\b/i;

const CITY_FROM_TITLE_RE = /\b(?:in|around|across|for)\s+([A-Z][\p{L}'’-]+(?:\s+[A-Z][\p{L}'’-]+){0,2})\b/u;

const NON_CITY_WORDS = new Set([
  'The',
  'This',
  'That',
  'My',
  'Our',
  'Your',
  'One',
  'Two',
  'Three',
  'Minutes',
  'Hours',
  'Days',
  'Weekend',
  'Summer',
  'Winter',
  'Spring',
  'Autumn',
  'Fall',
]);

function inferCityHint(title: string, text: string, tags: string[]): string | undefined {
  for (const src of [title, text]) {
    const m = CITY_FROM_TITLE_RE.exec(src);
    if (m) {
      const candidate = m[1].trim();
      const first = candidate.split(/\s+/)[0];
      if (!NON_CITY_WORDS.has(first)) return candidate;
    }
  }
  // Check well-known city/country tags if none found in title.
  const placeTag = tags.find((t) =>
    /^(?:tokyo|kyoto|osaka|lisbon|london|paris|rome|barcelona|madrid|berlin|amsterdam|seoul|taipei|bangkok|singapore|hongkong|newyork|nyc|melbourne|sydney|istanbul|prague|vienna|athens|porto|florence|milan|mexico|japan|portugal|italy|france|spain|korea|thailand)$/i.test(
      t,
    ),
  );
  if (placeTag) return placeTag[0].toUpperCase() + placeTag.slice(1);
  return undefined;
}

/** Splits a multi-spot guide/caption into distinct place candidates. */
export function extractPlaceSpots(
  title: string,
  text: string,
  tags: string[] = [],
  itemType?: Item['type'],
  opts: { lenient?: boolean } = {},
): ExtractedSpot[] {
  const cityHint = inferCityHint(title, text, tags);
  const lines = text.split(/\r?\n/);
  const spots: ExtractedSpot[] = [];
  const seen = new Set<string>();

  const looksLikePlaceGuide = opts.lenient || LIST_PLACE_TITLE_RE.test(title) || LIST_PLACE_TITLE_RE.test(text) || itemType === 'place';

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed || HASHTAG_LINE_RE.test(trimmed)) continue;
    const cleaned = cleanLine(trimmed);
    if (!cleaned) continue;

    const hasPin = PLACE_PIN_PREFIX_RE.test(cleaned);
    const hasNumber = NUMBER_PREFIX_RE.test(cleaned);
    const hasBullet = BULLET_PREFIX_RE.test(cleaned);

    // Only accept un-pinned lines when we're confident this is a place list (avoid pulling recipe steps as places).
    if (!hasPin && !(looksLikePlaceGuide && (hasNumber || hasBullet))) continue;

    const body = cleaned
      .replace(NUMBER_PREFIX_RE, '')
      .replace(BULLET_PREFIX_RE, '')
      .replace(PLACE_PIN_PREFIX_RE, '')
      .trim();

    if (!body || body.length < 2) continue;
    // Skip lines that clearly look like recipe measurements or cooking instructions.
    if (!hasPin && (SIMPLE_QTY_HINT_RE.test(expandUnicodeFractions(body)) || COOKING_VERBS_RE.test(body))) continue;
    // Skip lines that look like workout sets.
    if (!hasPin && WORKOUT_DETAIL_RE.test(body)) continue;

    let name = body;
    let note: string | undefined;

    // Split "Name — short tip" or "Name - short tip" or "Name: short tip" or "Name (short tip)"
    const dash = /^(.{2,70}?)\s+(?:[—–-]|·|\|)\s+(.+)$/.exec(body);
    const colon = !dash ? /^(.{2,60}?)\s*:\s+(.+)$/.exec(body) : null;
    const paren = !dash && !colon ? /^(.{2,65}?)\s*\(([^)]{3,120})\)\s*$/.exec(body) : null;

    if (dash) {
      name = dash[1].trim();
      note = dash[2].trim();
    } else if (colon) {
      name = colon[1].trim();
      note = colon[2].trim();
    } else if (paren) {
      name = paren[1].trim();
      note = paren[2].trim();
    }

    // Strip leading emoji left after numbering, e.g. "1. ☕ % Arabica"
    name = name.replace(PLACE_PIN_PREFIX_RE, '').trim();
    if (!name || name.length > 85) continue;
    // Skip full-sentence intro lines that aren't place names.
    if (!hasPin && name.split(/\s+/).length > 9 && /[.!?]$/.test(name)) continue;

    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    // If the name already includes a comma + city ("Hot Clube de Portugal, Lisbon"), keep it clean.
    const spotCity = name.includes(',') ? undefined : cityHint;
    spots.push({
      id: uid(),
      name,
      ...(note && { note }),
      ...(spotCity && { cityHint: spotCity }),
    });
  }

  // Only treat as a multi-spot guide if we found at least 2 spots (or 1+ pinned spot on a non-recipe).
  if (spots.length < 2) return [];
  return spots.slice(0, 30);
}

// ---------------------------------------------------------------------------
// Main entry point

export function planKindForItem(type: Item['type'], text: string): PlanKind {
  if (type === 'recipe') return 'recipe';
  if (type === 'workout') return 'workout';
  if (INGREDIENTS_HEAD_RE.test(text) || /\bingredients?\s*:/i.test(text)) return 'recipe';
  if (/\b\d+\s*[x×]\s*\d+\b|\bsets?\s+of\b/i.test(text)) return 'workout';
  return 'checklist';
}

export function unpackItem(
  item: Pick<Item, 'type' | 'title' | 'sharedText' | 'description' | 'note' | 'tags'>,
  opts: { text?: string; forceKind?: PlanKind } = {},
): UnpackDraft {
  const sourceText = (opts.text !== undefined ? opts.text : sourceTextFor(item)).trim();
  const kind = opts.forceKind ?? planKindForItem(item.type, sourceText);

  let plan: ActionPlan | undefined;
  if (sourceText) {
    if (kind === 'recipe') plan = parseRecipe(sourceText) ?? parseChecklist(sourceText);
    else if (kind === 'workout') plan = parseWorkout(sourceText) ?? parseChecklist(sourceText);
    else plan = parseChecklist(sourceText);
    if (plan && opts.forceKind) plan = { ...plan, kind: opts.forceKind };
  }

  const spots = sourceText && kind !== 'recipe' && kind !== 'workout'
    ? extractPlaceSpots(item.title, sourceText, item.tags, item.type)
    : [];

  const recommended: 'plan' | 'spots' = spots.length >= 2 && !opts.forceKind ? 'spots' : 'plan';
  return { plan, spots, recommended, sourceText };
}

// ---------------------------------------------------------------------------
// Cross-recipe Shopping List aggregator

function normalizeSupplyKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/\([^)]*\)/g, '')
    .replace(/[^a-z0-9\p{L}\s]/gu, ' ')
    .replace(/\b(?:fresh|chopped|minced|diced|sliced|grated|crushed|melted|softened|optional|to\s+taste|for\s+serving|finely|roughly)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Collects ingredients / supplies across all active (`todo`) unpacked saves. */
export function buildShoppingList(items: Item[], opts: { includeDoneItems?: boolean } = {}): ShoppingEntry[] {
  const groups = new Map<string, ShoppingEntry>();

  for (const item of items) {
    if (!opts.includeDoneItems && item.status !== 'todo') continue;
    const supplies = item.plan?.supplies;
    if (!supplies?.length) continue;

    for (const s of supplies) {
      const key = normalizeSupplyKey(s.text) || s.text.toLowerCase().trim();
      const existing = groups.get(key);
      const ref = {
        itemId: item.id,
        itemTitle: item.title,
        stepId: s.id,
        detail: s.detail,
        done: s.done,
      };
      if (existing) {
        existing.refs.push(ref);
        existing.done = existing.refs.every((r) => r.done);
      } else {
        groups.set(key, {
          key,
          name: s.text,
          done: s.done,
          refs: [ref],
        });
      }
    }
  }

  return [...groups.values()].sort((a, b) => Number(a.done) - Number(b.done) || a.name.localeCompare(b.name));
}

export function formatShoppingListText(entries: ShoppingEntry[], includeChecked = false): string {
  const list = includeChecked ? entries : entries.filter((e) => !e.done);
  return list
    .map((e) => {
      const details = e.refs.map((r) => r.detail).filter(Boolean);
      const qty = details.length ? `${details.join(' + ')} ` : '';
      return `${e.done ? '☑' : '☐'} ${qty}${e.name}`;
    })
    .join('\n');
}
