// Parses the owner's content guide (docs/KINDLYBOX_CONTENT_TOPICS.md, section 2)
// into Gift Intelligence candidates. The guide is the source of truth; run
// `npx tsx scripts/gen-content-topics.ts` after editing it to refresh
// src/lib/intelligence/content-topics.ts.

export interface GuideTopic {
  topic: string;      // "Gifts for Someone Who Loves Cooking"
  keyword: string;    // "gifts for someone who loves cooking"
  section: string;    // "Food and drink"
  terms: string[];    // catalogue match words: ["cooking"]
  priceMax?: number;  // budget topics: "Gifts under $25" → 25
}

// Words that describe the shopper (or are too vague to find the right
// products) — excluded from catalogue matching.
const STOP = new Set([
  "gifts", "gift", "for", "someone", "who", "loves", "love", "lovers", "lover", "fans", "fan",
  "players", "player", "and", "the", "with", "that", "new", "people", "your", "their", "things",
  "trying", "starting", "going", "through", "needs", "guide", "ideas", "but", "aren't", "isn't",
  "don't", "not", "own", "has", "everything", "hard", "shop", "under", "who's", "best", "from",
  "about", "days", "day", "better", "time", "life", "look", "fast", "ship", "first", "real",
  "small", "members", "owners", "workers", "team", "home", "year", "ages", "busy", "hot", "food",
  "journey", "buffs", "makers", "riders", "learners", "agents", "offices", "drivers", "officers",
  "away", "tough", "abroad", "moving", "aging", "style", "men's", "early", "night", "social",
  "frequent", "record", "accessory", "content", "white", "card", "board", "expensive", "fixes",
  "hates", "improvers", "eaters", "masters", "builders", "plant-based", "sports",
]);

const SMALL = new Set(["for", "and", "the", "a", "an", "of", "to", "on", "in", "or", "but", "that"]);

const stripNotes = (s: string) =>
  s.replace(/\(.*?\)/g, "").replace(/\bgift guide\b/i, "gifts").replace(/[–—]/g, "-").replace(/\s+/g, " ").trim();

// Title from the guide line, keeping its own capitals (BBQ, STEM, DIY).
export function titleCaseTopic(line: string): string {
  return stripNotes(line)
    .split(" ")
    .map((w, i) => (i > 0 && SMALL.has(w.toLowerCase()) ? w.toLowerCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}

export function guideKeyword(line: string): string {
  return stripNotes(line).toLowerCase();
}

export function guideTerms(keyword: string): string[] {
  const words = keyword
    .replace(/[^a-z0-9'&\- ]/g, " ")
    .split(/[\s/]+/)
    .map((w) => w.replace(/^-+|-+$/g, ""))
    .filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+(th|st|nd|rd)?$/.test(w));
  return [...new Set(words)];
}

// Whole-word matcher for a term that also accepts its common forms:
// golfers → golf/golfer/golfing, cyclists → cycle/cycling, hikers → hike/hiking.
export function termRegex(term: string): RegExp {
  let stem = term.toLowerCase();
  // A silent "e" (bakers → bake, hikers → hike) only when we cut a suffix off;
  // otherwise "car" would match "care" and "hat" would match "hate".
  let allowE = false;
  if (/ists$/.test(stem)) { stem = stem.slice(0, -4); allowE = true; }
  else if (/ers$/.test(stem) && stem.length > 5) { stem = stem.slice(0, -3); allowE = true; }
  else if (/ies$/.test(stem)) stem = stem.slice(0, -3) + "y";
  else if (/[^s]s$/.test(stem) && stem.length > 4) stem = stem.slice(0, -1);
  if (/(.)\1$/.test(stem) && stem.length > 3) stem = stem.slice(0, -1); // runn → run, swimm → swim
  let ySuffix = "";
  if (stem.endsWith("y") && stem.length > 3) { stem = stem.slice(0, -1); ySuffix = "y|ies|"; }
  const esc = stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\?-/g, "[- ]?");
  const last = esc.slice(-1);
  // optional doubled final consonant (run → running), then a common ending
  return new RegExp(`\\b${esc}(?:${/[a-z]/.test(last) ? last + "?" : ""}(?:${ySuffix}s|es|${allowE ? "e|ed|" : ""}er|ers|ing|ist|ists))?\\b`, "i");
}

export function parseGuideTopics(md: string): GuideTopic[] {
  const out: GuideTopic[] = [];
  const start = md.search(/^## 2\./m);
  if (start < 0) return out;
  const rest = md.slice(start);
  const next = rest.slice(5).search(/^## \d/m);
  const body = next < 0 ? rest : rest.slice(0, next + 5);

  let section = "";
  for (const raw of body.split(/\r?\n/)) {
    const h = raw.match(/^###\s+(.*)$/);
    if (h) { section = h[1].replace(/\(.*?\)/g, "").trim(); continue; }
    const li = raw.match(/^\s*-\s+(.*\S)\s*$/);
    if (!li || !section) continue;
    const keyword = guideKeyword(li[1]);
    if (!keyword) continue;
    const price = keyword.match(/under \$(\d+)/);
    out.push({
      topic: titleCaseTopic(li[1]),
      keyword,
      section,
      terms: guideTerms(keyword),
      ...(price ? { priceMax: Number(price[1]) } : {}),
    });
  }
  return out;
}
