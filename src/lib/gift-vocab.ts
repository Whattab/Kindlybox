// Canonical quiz vocabulary — the single source of truth for the values the
// recommendation scorer understands. The quiz's answers are mapped onto these
// values in src/lib/quiz-v2/map.ts (toQuizAnswers). Both the admin add/edit form and the CSV
// bulk importer validate against these, so a typo can never reach the catalog.

export const TAGS = [
  "tech & gadgets", "fashion & accessories", "books & reading", "home & kitchen",
  "fitness & wellness", "outdoor/ adventure", "art & crafts", "music & instruments",
  "gaming", "gardening", "movies & tv", "travel", "pets", "home decor", "gift cards",
] as const;

export const OCCASIONS = [
  "birthday", "anniversary", "graduation", "baby shower", "wedding",
  "valentine's day", "promotion/retirement", "house warming", "mother's day", "father's day",
  "holidays", "thank you", "sympathy", "just because",
  "get well soon", "engagement", "bridal shower", "new baby", "congratulations", "hostess gift", "galentine's day", "farewell", "bachelor/bachelorette party",
  // 2026-11-22: the "Congratulations & achievements" quiz milestones (owner request).
  "new job", "promotion", "achievement",
] as const;

// A quiz occasion also finds gifts tagged with these broader occasions, so the
// new milestones aren't empty while their own catalogue fills up (e.g. a
// "new job" quiz still shows gifts tagged plain "congratulations").
const OCCASION_ALSO: Record<string, string[]> = {
  "new job": ["congratulations"],
  promotion: ["congratulations", "new job"],
  achievement: ["congratulations"],
};
/** Every catalogue occasion that counts as a match for this quiz occasion. */
export const occasionMatches = (occasion: string): string[] =>
  occasion ? [occasion, ...(OCCASION_ALSO[occasion] || [])] : [];

// How a stored vocabulary value is SHOWN. The stored value never changes (so
// existing tags keep working); only the label people read does.
const DISPLAY: Record<string, string> = {
  holidays: "Christmas & holidays",
  achievement: "other achievement",
};
export const vocabLabel = (value: string): string => DISPLAY[value] ?? value;

export const RECIPIENTS = [
  "him", "her", "parent", "child", "sibling", "co-worker", "teacher/mentor", "friend",
] as const;

export const AFFILIATE_NETWORKS = ["amazon", "awin", "etsy", "other"] as const;

// Who a gift is for, gender-wise. 'unisex' is the safe default; only mark a
// gift 'male'/'female' when it's clearly gendered.
export const GENDERS = ["male", "female", "unisex"] as const;

// ── Forgiving matching ───────────────────────────────────────────────────────
// Humans filling a spreadsheet type "Travel", "Fashion & Accessories", or
// "outdoor/adventure" — not the exact lowercase, oddly-spaced canonical values.
// We match on a normalized key (lowercase, strip everything but a-z0-9) so case,
// spacing, and punctuation differences all resolve to the canonical value, which
// is what actually gets stored (so the scorer still sees the exact strings).
// Genuine typos ("Gadggets", "Fintness") don't match — for those we suggest the
// closest canonical value instead of just rejecting.

export type VocabMatch = { value: string | null; suggestion: string | null };

function normKey(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function buildMap(values: readonly string[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const v of values) m.set(normKey(v), v);
  return m;
}

const TAG_MAP = buildMap(TAGS);
const OCCASION_MAP = buildMap(OCCASIONS);
const RECIPIENT_MAP = buildMap(RECIPIENTS);
const GENDER_MAP = buildMap(GENDERS);

function levenshtein(a: string, b: string): number {
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[n];
}

function matchVocab(map: Map<string, string>, raw: string): VocabMatch {
  const key = normKey(raw);
  const exact = map.get(key);
  if (exact) return { value: exact, suggestion: null };
  // No exact (normalized) match — offer the closest canonical value for typos.
  let best: string | null = null;
  let bestDist = Infinity;
  map.forEach((v, k) => {
    const d = levenshtein(key, k);
    if (d < bestDist) { bestDist = d; best = v; }
  });
  // Only suggest when it's plausibly the same word (short edit distance).
  const suggestion = best && bestDist <= Math.max(2, Math.ceil(key.length * 0.34)) ? best : null;
  return { value: null, suggestion };
}

export function canonicalTag(raw: string): VocabMatch {
  return matchVocab(TAG_MAP, raw);
}
export function canonicalOccasion(raw: string): VocabMatch {
  return matchVocab(OCCASION_MAP, raw);
}
export function canonicalRecipient(raw: string): VocabMatch {
  return matchVocab(RECIPIENT_MAP, raw);
}
export function canonicalGender(raw: string): VocabMatch {
  return matchVocab(GENDER_MAP, raw);
}
