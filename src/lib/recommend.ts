import { occasionMatches } from "./gift-vocab";

export interface QuizAnswers {
  recipient: string;
  occasion: string;
  interests: string[];
  budget: string;
  ageGroup: string;
  gender: string;
  freeText?: string;
  recipientName?: string;
  avoidFlags?: string[]; // interpreted "avoid" constraints (Step 4a/5a), e.g. "no alcohol"
  giftFeel?: string;     // optional "feel" (Step 6 question): practical/sentimental/treat/experience/fun/surprise me
  // Step 6 branching-quiz signals (v1 never sets these, so its results are unchanged).
  experienceLevel?: string;  // beginner / enthusiast / expert ("has all the gear")
  excludeIntimate?: boolean; // child or coworker: no romantic/intimate items
  excludeLuxe?: boolean;     // child: no luxe-styled items
}

export interface Gift {
  id: string;
  name: string;
  description: string;
  image_url: string;
  price_min: number;
  price_max: number;
  tags: string[];
  occasions: string[];
  recipients: string[];
  gender?: string | null; // 'male' | 'female' | 'unisex'; missing = unisex
  slug?: string | null;
  destination_url?: string | null;
  affiliate_url: string | null;
  affiliate_network: string | null;
  active: boolean;
  // Step 4b taxonomy columns (optional — may be empty until an item is tagged).
  style?: string[] | null;
  gift_type?: string[] | null;
  avoid_flags?: string[] | null;
  primary_interest?: string | null;
  /** Shop a feed product comes from. Results show at most one gift per shop;
   *  curated gifts leave this empty — each was hand-picked, so they're exempt. */
  merchant?: string | null;
}

export interface GiftScore {
  gift: Gift;
  score: number;
  matchScorePercent: number;
  /** Why this gift was picked — surfaced for debugging and future UI. */
  reasons: string[];
  /** True when the gift matched the shopper's actual interests, not just
   *  demographics. False means it's a fallback, shown because nothing better
   *  exists in the catalogue yet. */
  qualified: boolean;
}

// ---- weights --------------------------------------------------------------
// Interests are what the shopper actually told us about the PERSON, so they
// now outweigh the demographic signals. Previously recipient + occasion (55)
// swamped a single interest (15), which meant an untagged interest left dozens
// of gifts tied on identical scores and the "top 3" was really "first 3 rows".
const W = {
  // The gap between these two must exceed the occasion weight, otherwise a
  // loosely-relevant gift that happens to carry the occasion tag outranks a
  // gift genuinely tagged with the interest.
  interestExact: 34,     // interest matches a gift tag outright
  interestPartial: 12,   // interest's vocabulary appears in name/description
  maxInterests: 5,       // user picks up to 3; Step 4a adds interpreted free-text interests

  recipient: 20,
  occasion: 18,          // generic occasions (birthday, anniversary…) — interest still leads
  occasionSpecific: 42,  // specific occasions (baby shower, wedding…) must beat a lone interest
  freeTextToken: 6,      // max 4
  themeSignal: 8,        // max 3
  signalBonus: 6,
  priceFit: 8,           // sits comfortably inside the chosen budget band
  purchasable: 4,        // has a real destination we can send the buyer to
  ageFit: 8,             // clearly suits the recipient's age group
  gearUpgrade: 6,        // "has all the gear": premium upgrades, consumables, experiences
  uniquePenalty: 20,     // "More unique" refinement: plain practical items sink below a tier
};

// Vocabulary for each quiz interest, so an interest can match a gift that was
// never tagged with it. "gaming" finding a Nintendo bundle matters more than
// tidy tagging, because the catalogue will always lag the quiz options.
const INTEREST_VOCAB: Record<string, string[]> = {
  // Audited for over-broad words that leak across categories (see "home" note
  // below). Removed: "smart" (smart-casual fashion), "style" (matches anything
  // "styled"), "explore"/"journey"/"voyage" (marketing copy), "creative",
  // "switch" (light switches), "series" (product naming), "collar" (shirt
  // collars), "print" (Printerval t-shirt prints). Concrete words still match.
  "tech & gadgets": ["tech", "gadget", "electronic", "device", "wireless", "bluetooth", "digital", "camera", "headphone", "speaker", "charger", "kindle", "e-reader"],
  "fashion & accessories": ["fashion", "scarf", "jewelry", "jewellery", "necklace", "bracelet", "ring", "rings", "earring", "earrings", "pendant", "sterling silver", "gold plated", "diamond", "gemstone", "watch", "wallet", "purse", "handbag", "accessory", "cashmere", "silk"],
  "books & reading": ["book", "reading", "read", "journal", "notebook", "novel", "kindle", "e-reader", "literature", "bookmark", "stationery"],
  // NB: no bare "home" here — it matched every "home decor" product (blankets,
  // gemstones) and leaked non-cooking gifts into "home & kitchen" results.
  "home & kitchen": ["kitchen", "cook", "cooking", "cooks", "chef", "recipe", "recipes", "culinary", "mug", "cookware", "kitchenware", "pasta", "dining", "coffee", "tea", "bake", "baking", "utensil", "cutting board", "apron", "grill", "barware"],
  "fitness & wellness": ["fitness", "wellness", "yoga", "gym", "workout", "exercise", "massage", "spa", "acupressure", "relax", "meditation", "sleep", "self care", "selfcare", "aromatherapy"],
  "outdoor/ adventure": ["outdoor", "adventure", "hike", "hiking", "camp", "camping", "trail", "backpack", "climbing", "fishing"],
  "art & crafts": ["art", "craft", "paint", "painting", "drawing", "sketch", "diy", "knit", "knitting", "pottery", "calligraphy", "embroidery"],
  "music & instruments": ["music", "instrument", "guitar", "piano", "vinyl", "record", "headphone", "speaker", "audio", "turntable", "ukulele"],
  gaming: ["gaming", "game", "gamer", "console", "controller", "playstation", "xbox", "nintendo", "puzzle", "board game", "arcade", "dice"],
  gardening: ["garden", "gardening", "plant", "herb", "seed", "planter", "succulent", "botanical", "grow", "greenhouse", "bonsai"],
  "movies & tv": ["movie", "film", "cinema", "tv", "streaming", "projector", "popcorn", "blu-ray"],
  travel: ["travel", "luggage", "suitcase", "passport", "trip", "map", "packing", "carry-on"],
  pets: ["pet", "dog", "cat", "puppy", "kitten", "paw", "leash", "kennel", "aquarium"],
  "home decor": ["decor", "decoration", "candle", "vase", "frame", "wall art", "cushion", "throw", "ornament", "lamp", "sculpture", "flower"],
};

const MAX_SCORE_FLOOR = 1; // never divide by zero

function normalizeText(value: string): string {
  return (value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

// Values in the catalogue aren't always clean — some rows carry a leading space
// (" anniversary") or different casing. Comparing normalized forms means a data
// typo can't silently cost a gift its points.
const normKey = (value: string) => (value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

function listIncludes(list: string[] | null | undefined, value: string): boolean {
  if (!list || !value) return false;
  const target = normKey(value);
  return list.some((item) => normKey(item) === target);
}

// Whole-word match. Interest vocabulary contains short words like "ring" and
// "art" that would otherwise match inside "watering can" or "party".
function containsWord(haystack: string, word: string): boolean {
  const w = word.trim();
  if (!w) return false;
  return new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}s?\\b`).test(haystack);
}

function tokenMatchesHaystack(token: string, haystack: string): boolean {
  if (haystack.includes(token)) {
    return true;
  }

  if (token.length > 3 && token.endsWith("s") && haystack.includes(token.slice(0, -1))) {
    return true;
  }

  if (token.length > 3 && !token.endsWith("s") && haystack.includes(`${token}s`)) {
    return true;
  }

  return false;
}

function getThemeSignals(text: string): string[] {
  const normalized = normalizeText(text);
  const aliases: Record<string, string[]> = {
    books: ["book", "books", "reading", "novel", "literature", "library"],
    food: ["cook", "cooking", "food", "kitchen", "baking", "coffee", "tea"],
    travel: ["travel", "trip", "adventure", "wander", "explore", "holiday"],
    home: ["home", "decor", "cozy", "comfort", "candle", "house", "bath", "bathroom", "towel", "towels", "linens"],
    tech: ["tech", "gadget", "device", "digital", "smart", "electronics"],
    wellness: ["wellness", "wellbeing", "fitness", "spa", "selfcare", "relax"],
    fashion: ["fashion", "style", "clothes", "accessories", "beauty"],
    sport: ["sport", "active", "gym", "outdoor", "running", "hike"],
  };

  return Object.entries(aliases)
    .filter(([, words]) => words.some((word) => normalized.includes(word)))
    .map(([signal]) => signal);
}

const BUDGET_BANDS: Record<string, [number, number]> = {
  "under-25": [0, 25],
  "25-50": [25, 50],
  "50-100": [50, 100],
  "100-200": [100, 200],
};

// Budget is a CEILING, not a band (owner decision): interest + free-text should
// drive the match, and a higher budget must NOT hide cheaper relevant items. We
// keep any item that starts at/below the band's max; "no-limit"/unknown keeps
// everything. The priceFit bonus below still nudges genuinely in-band items up.
const BUDGET_CEILING: Record<string, number> = { "under-25": 25, "25-50": 50, "50-100": 100, "100-200": 200 };
export function withinBudget(priceMin: number, budget: string): boolean {
  const ceil = BUDGET_CEILING[budget];
  return ceil == null ? true : (priceMin ?? 0) <= ceil;
}

// Occasions where the gift must genuinely fit the event — a baby-shower gift
// should be baby-appropriate even if a loosely-picked interest also matches. For
// these, an occasion-tag match outscores a single interest; generic occasions
// (birthday, anniversary…) keep the lower weight so interest still drives.
const SPECIFIC_OCCASIONS = new Set([
  "baby shower", "wedding", "graduation", "promotion/retirement",
  // Added 2026-10-27: the occasion defines the gift, so occasion-tagged items lead.
  "new baby", "get well soon", "engagement", "bridal shower", "hostess gift", "farewell", "bachelor/bachelorette party",
  // 2026-11-17: congratulations, once its catalogue reached the quiz's 5-gift bar.
  "congratulations",
  // 2026-11-22: "Congratulations & achievements" milestones.
  "new job", "promotion", "achievement",
]);
/** Event occasions where the occasion itself defines the gift (a gift can be added without an interest). */
export function isSpecificOccasion(occasion: string): boolean {
  return SPECIFIC_OCCASIONS.has((occasion || "").toLowerCase().trim());
}
// Birthday is open-ended: almost anything makes a birthday gift (owner,
// 2026-11-18). Tagging was uneven — a garden weeder lacked "birthday" while a
// neck fan had it, so the fan outranked better matches for a gardener. For a
// birthday quiz, every gift counts as fitting unless it's tied to another
// event (only event occasions, or an event word in its name).
const EVENT_ONLY_OCCASIONS = new Set([
  "baby shower", "new baby", "wedding", "bridal shower", "engagement", "sympathy", "holidays",
  "valentine's day", "get well soon", "graduation", "bachelor/bachelorette party", "hostess gift",
  "farewell", "congratulations", "galentine's day", "new job", "promotion", "achievement",
].map(normKey));
const EVENT_NAME_WORDS = /\b(christmas|xmas|valentine'?s?|baby shower|newborn|wedding|bridal|bride|groom|get well|sympathy|condolence|graduat\w*|class of|retirement|hanukkah|easter|halloween|thanksgiving)\b/i;
export function fitsBirthday(gift: { name?: string; occasions?: string[] | null }): boolean {
  if (listIncludes(gift.occasions, "birthday")) return true;
  if (EVENT_NAME_WORDS.test(gift.name || "")) return false;
  const occ = (gift.occasions || []).map(normKey).filter(Boolean);
  // A baby item stays a baby item even if also tagged mother's day (a milk warmer).
  if (occ.includes("baby shower") || occ.includes("new baby")) return false;
  return occ.length === 0 || occ.some((o) => !EVENT_ONLY_OCCASIONS.has(o));
}

export function occasionWeight(occasion: string): number {
  return SPECIFIC_OCCASIONS.has((occasion || "").toLowerCase().trim()) ? W.occasionSpecific : W.occasion;
}

// ---- gift "feel" (Step 5b diversity) --------------------------------------
// A single, salient style bucket per gift, used to vary the trio so a buyer
// isn't shown three near-identical things. The curated gifts carry real `style`
// tags; the 22k affiliate products don't yet (the deferred re-tag), so for them
// we DERIVE a bucket deterministically from signals already on the row. Once a
// product gets a real `style`, the first branch takes over — no code change.
export type StyleBucket = "experience" | "sentimental" | "treat" | "fun" | "practical";
const STYLE_FROM_TAG: Record<string, StyleBucket> = {
  experience: "experience", sentimental: "sentimental", luxe: "treat", "fun quirky": "fun", practical: "practical",
};
// When an item carries several styles, keep the most distinctive one.
const STYLE_PRIORITY: StyleBucket[] = ["experience", "sentimental", "treat", "fun", "practical"];
const TREAT_WORDS = ["chocolate", "flower", "bouquet", "rose", "candle", "soap", "lotion", "candy", "cookie", "truffle", "strawberry", "wine", "champagne", "perfume", "cologne"];
const SENTIMENTAL_WORDS = ["personalized", "personalised", "monogram", "custom", "engraved", "keepsake", "nameplate"];
const FUN_WORDS = ["funny", "gag", "novelty", "meme", "prank", "joke", "anime"];
const EXPERIENCE_WORDS = ["class", "workshop", "subscription", "voucher", "tour", "tasting"];

export function styleOf(gift: Gift): StyleBucket {
  const tags = (gift.style || []).map(normKey);
  if (tags.length) {
    for (const b of STYLE_PRIORITY) if (tags.some((t) => STYLE_FROM_TAG[t] === b)) return b;
  }
  const gt = (gift.gift_type || []).map(normKey);
  if (gt.includes("experience") || gt.includes("digital")) return "experience";
  const hay = [gift.name, gift.description, ...(gift.tags || [])].filter(Boolean).join(" ").toLowerCase();
  if (gt.includes("personalized") || SENTIMENTAL_WORDS.some((w) => containsWord(hay, w))) return "sentimental";
  if (EXPERIENCE_WORDS.some((w) => containsWord(hay, w)) || containsWord(hay, "gift card") || containsWord(hay, "giftcard")) return "experience";
  if (gt.includes("consumable") || TREAT_WORDS.some((w) => containsWord(hay, w))) return "treat";
  if (FUN_WORDS.some((w) => containsWord(hay, w))) return "fun";
  return "practical";
}

// Maps a quiz "gift feel" answer to a bucket; null = "surprise me"/unknown → default mix.
function feelBucket(feel: string): StyleBucket | null {
  const f = (feel || "").toLowerCase();
  if (f.includes("practical")) return "practical";
  if (f.includes("sentimental")) return "sentimental";
  if (f.includes("treat") || f.includes("luxe")) return "treat";
  if (f.includes("experience")) return "experience";
  if (f.includes("fun")) return "fun";
  return null;
}

// Age matching. Products rarely carry an age, so we use keywords to (a) filter
// obvious mismatches — kids' items for adults, alcohol/partner gifts for minors
// — and (b) lightly boost milestone-specific gifts. Neutral products (most of
// the catalogue) always pass the filter.
const BABY_WORDS = ["baby", "toddler", "infant", "newborn", "nursery", "onesie", "teether", "stroller", "preschool"];
const KID_WORDS = [...BABY_WORDS, "kids", "kid", "children", "girl", "girls", "boy", "boys", "playset", "coloring", "crayon"];
const ADULT_ONLY_WORDS = ["wine", "whiskey", "whisky", "beer", "vodka", "tequila", "bourbon", "cocktail", "liquor", "anniversary", "husband", "wife"];
// Adult-targeted apparel/jewelry — inappropriate for a young child even though
// it isn't "adult-only". Excluded for under-12 (but fine for teens, who wear
// adult sizes).
const ADULT_TARGETED_WORDS = ["men", "mens", "women", "womens", "adult", "boyfriend", "girlfriend", "dad", "father", "mom", "mother", "grandpa", "grandma", "grandfather", "grandmother", "papa", "nana"];
const MILESTONE_WORDS: Record<string, string[]> = {
  "13-19": ["16th", "18th", "sweet sixteen", "teen"],
  "20s": ["21st", "21 years"],
  "30s": ["30th", "30 years"],
  "40s": ["40th", "40 years"],
  "50+": ["50th", "60th", "70th", "80th", "50 years", "60 years", "retirement"],
  // Step 6 life stages (adult chips span two decades).
  "30s-40s": ["30th", "40th", "30 years", "40 years"],
  "50s-60s": ["50th", "60th", "50 years", "60 years", "retirement"],
  "70+": ["70th", "80th", "90th", "70 years", "80 years"],
};
const isChildAge = (a: string) => a === "under12" || a === "13-19";
// Clothing is sized: an adult tee/hoodie is wrong for a young child unless the
// listing is clearly kid-sized (Printerval-style feeds rarely say "men's").
const APPAREL_WORDS = ["t-shirt", "t shirt", "tshirt", "tee", "shirt", "hoodie", "pullover", "sweatshirt", "tank top", "sweater", "leggings", "jacket", "polo"];
const KID_SIZE_WORDS = ["kids", "kid", "toddler", "baby", "infant", "youth", "boys", "girls", "children", "child", "onesie", "bodysuit", "2t", "3t", "4t", "5t"];

// Supplies FOR an animal (a dog joint supplement, a cat toy) — only a fit when
// the shopper said the person is into pets; otherwise loose "wellness" tags
// put them in front of people shopping for a person.
const PET_SUPPLY_WORDS = ["for dogs", "for dog", "for cats", "for cat", "for pets", "for pet", "dog food", "cat food", "dog treat", "cat treat", "dog toy", "cat toy", "dog bed", "cat bed", "cat litter", "litter box", "leash", "dog collar", "cat collar", "kennel", "pet supplement"];
const PET_INTERESTS = ["pets", "dogs", "cats", "pet tech"];

// Avoid-flag hardening (Step 5b): most products don't carry the `avoid_flags`
// tag yet (the deferred re-tag), so an interpreted "no alcohol" / "scent-
// sensitive" shopper could still be shown a wine chiller or a candle. For the
// two keyword-detectable flags we also exclude by interest tag + name/desc, so
// the avoid promise holds regardless of tagging coverage.
const AVOID_SIGNALS: Record<string, { tags: string[]; words: string[] }> = {
  "no alcohol": { tags: ["wine & cocktails"], words: ["wine", "whiskey", "whisky", "beer", "vodka", "tequila", "bourbon", "cocktail", "liquor", "champagne", "prosecco", "rum", "gin", "brandy", "alcohol"] },
  "scent-sensitive": { tags: [], words: ["candle", "cologne", "perfume", "incense", "fragrance", "scented", "diffuser", "potpourri"] },
};

// Never a fit for the quiz's celebratory occasions — excluded outright.
const NEGATIVE_WORDS = ["sympathy", "funeral", "memorial", "condolence", "bereavement", "in loving memory", "grief", "remembrance"];

/** Tagged sympathy with no other real occasion ("just because" doesn't count) —
 *  e.g. a grief book tagged [just because, sympathy]. Multi-occasion items
 *  (a fruit basket also tagged birthday/thank you) are fine elsewhere. */
export const isSympathyOnly = (occasions: string[] | null | undefined): boolean => {
  const occ = (occasions || []).map((o) => o.toLowerCase().trim());
  return occ.includes("sympathy") && occ.every((o) => o === "sympathy" || o === "just because");
};

// A product tied to a SPECIFIC milestone age (e.g. Printerval's endless "57th
// Birthday" shirts) should only show to the matching decade.
const AGE_RANGES: Record<string, [number, number]> = {
  under12: [0, 12], "13-19": [13, 19], "20s": [20, 29], "30s": [30, 39], "40s": [40, 49], "50+": [50, 120],
  "30s-40s": [30, 49], "50s-60s": [50, 69], "70+": [70, 120],
};

// Romantic/intimate items — never for a child or a coworker (decisions §4).
const INTIMATE_WORDS = ["lingerie", "romantic", "romance", "sexy", "boudoir", "naughty", "kinky", "couple", "his and hers", "massage oil"];
function milestoneAge(text: string): number | null {
  const m = text.match(/\b(\d{1,3})\s*(?:st|nd|rd|th)?\s*(?:birthday|years?\s*old)\b/);
  return m ? parseInt(m[1], 10) : null;
}

// ---- Step 7 refinements ----------------------------------------------------
export type Refinement = "cheaper" | "unique" | "experience" | "last-minute";

export interface RecommendOptions {
  seed?: number;
  limit?: number;
  /** Gift/product ids already shown in this refinement chain. */
  excludeIds?: string[];
  /** variantKey()s of gifts already shown (so a colour variant can't sneak back). */
  excludeNames?: string[];
  /** Only gifts priced strictly below this ("Cheaper"). */
  priceCeiling?: number;
  refinement?: Refinement;
  /** Shops (shopOf keys) already on screen (a swap keeps the other picks) — never add a
   *  second gift from one of these. */
  excludeMerchants?: string[];
  /** Return nothing rather than fall back to gifts that don't match the
   *  answers (refinements: "nothing new" beats unrelated cheap filler). */
  strict?: boolean;
}

// Gifts that need no shipping — e-gift cards, digital items, subscriptions,
// classes, experiences ("Last-minute ideas", decisions §3.4). Matched on the
// TITLE + type tags only: descriptions say "experience"/"gift card" about
// ordinary physical products far too often.
// No bare "class": print-on-demand shirts say "Class Of 2021".
const NO_SHIP_WORDS = ["gift card", "giftcard", "egift", "e-gift", "subscription", "membership", "voucher", "masterclass", "online class", "cooking class", "class for two", "workshop", "lesson", "e-book", "ebook", "digital download"];
export function isNoShipGift(gift: Gift): boolean {
  const gt = (gift.gift_type || []).map(normKey);
  if (gt.includes("digital") || gt.includes("experience")) return true;
  const title = (gift.name || "").toLowerCase();
  // "Macy's Physical Gift Card" is mailed — not a last-minute gift.
  if (containsWord(title, "physical")) return false;
  return NO_SHIP_WORDS.some((w) => containsWord(title, w));
}

// Gift cards (owner rule, 2026-10-26) are offered only by "Last-minute ideas",
// "An experience instead", or when the shopper chose the "experience" feel —
// otherwise first picks stay matched gifts, now that cards carry interest tags.
const GIFT_CARD_WORDS = ["gift card", "giftcard", "egift", "e-gift"];
export function isGiftCard(gift: Gift): boolean {
  if (shopKey(gift.merchant) === "giftcards.com") return true;
  const title = (gift.name || "").toLowerCase();
  return GIFT_CARD_WORDS.some((w) => containsWord(title, w));
}

// "An experience instead": a real experience tag, or something no-ship.
export function isExperienceGift(gift: Gift): boolean {
  return (gift.style || []).map(normKey).includes("experience") || isNoShipGift(gift);
}

// "Cheaper": the next budget band down (the ceiling rule then keeps cheaper
// relevant items too). Already the lowest band → stays there.
const BUDGET_STEPS = ["under-25", "25-50", "50-100", "100-200", "no-limit"];
export function cheaperBudget(budget: string): string {
  const i = BUDGET_STEPS.indexOf(budget);
  return i <= 0 ? "under-25" : BUDGET_STEPS[i - 1];
}

// Colour and size words that only distinguish VARIANTS of one product.
const VARIANT_WORDS = new Set([
  "black", "white", "grey", "gray", "silver", "gold", "rose gold", "red", "pink", "blue", "navy", "green",
  "olive", "yellow", "orange", "purple", "lavender", "beige", "brown", "tan", "cream", "ivory", "teal",
  "small", "medium", "large", "xl", "xxl", "xs", "mini",
  "boy", "girl", "boys", "girls", // "Baby Boy / Baby Girl Balloon Bunch"
]);

/**
 * Dedupe key for "is this the same gift?". Florist/size variants ("Bouquet -
 * Standard" / "Bouquet - Deluxe") differ after " - "; colour/size variants
 * ("Rainbow Blue Baby Blanket" / "Rainbow Pink Baby Blanket") differ by one
 * word. Both collapse to one key. Falls back to the plain name if stripping
 * would leave nothing (e.g. a product literally named "Black").
 */
/** Normalised shop name for the one-gift-per-shop rule ("" = no shop). */
export function shopKey(merchant: string | null | undefined): string {
  return (merchant || "").toLowerCase().trim();
}

// The shop for the one-per-shop rule. Giftcards.com resells every brand's
// cards, so there the brand is the shop — otherwise a "Last-minute ideas" page
// could hold only one gift card. "Lowe's eGift Card" / "Lowes eGift Card" and
// "Macy's Physical Gift Card" / "Macys eGift Card" are one brand each.
const CARD_WORDS = new Set(["egift", "e", "gift", "giftcard", "card", "physical", "traditional", "and", "com"]);
export function shopOf(gift: Pick<Gift, "name" | "merchant">): string {
  const shop = shopKey(gift.merchant);
  if (shop !== "giftcards.com") return shop;
  const brand = (gift.name || "").toLowerCase().replace(/'/g, "").replace(/&/g, " and ")
    .split(/[^a-z]+/).filter((w) => w && !CARD_WORDS.has(w)).slice(0, 2).join(" ");
  return brand ? `${shop}:${brand}` : shop;
}

export function variantKey(name: string): string {
  const base = (name || "").split(" - ")[0].trim().toLowerCase();
  const stripped = base
    .replace(/rose gold/g, " ")
    .split(/[^a-z0-9&']+/)
    .filter((w) => w && !VARIANT_WORDS.has(w))
    .join(" ");
  return stripped || base;
}

// A small, deterministic shuffle so equally-good gifts take turns across
// quizzes instead of the same three winning forever on table order.
function seededShuffle<T>(items: T[], seed: number): T[] {
  const out = [...items];
  let s = seed || 1;
  for (let i = out.length - 1; i > 0; i--) {
    s = (s * 1664525 + 1013904223) % 4294967296;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function getRecommendations(
  answers: QuizAnswers,
  catalogue: Gift[],
  options: RecommendOptions = {},
): GiftScore[] {
  const limit = options.limit ?? 3;
  const seed = options.seed ?? 1;
  const occW = occasionWeight(answers.occasion);
  const specificOccasion = occW === W.occasionSpecific;

  const freeText = (answers.freeText || "").trim().toLowerCase();
  const freeTextTokens = freeText
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .filter((token) => token.length > 2);

  const interests = (answers.interests ?? []).filter(Boolean);
  const interestsText = interests.join(" ");
  const combinedSignalText = [freeText, interestsText].filter(Boolean).join(" ");
  const themeSignals = getThemeSignals(combinedSignalText);

  // 1. Filter by budget — a ceiling, so cheaper relevant items are never hidden.
  // Step 7 refinements: never repeat a gift (or a colour/size variant of one)
  // the shopper has already seen in this chain, and honour a price ceiling.
  const excludeIds = new Set(options.excludeIds || []);
  const excludeKeys = new Set(options.excludeNames || []);
  const excludeShops = new Set((options.excludeMerchants || []).map(shopKey).filter(Boolean));
  const unseen = excludeIds.size === 0 && excludeKeys.size === 0 && excludeShops.size === 0 ? catalogue : catalogue.filter(
    (gift) => !excludeIds.has(gift.id) && !excludeKeys.has(variantKey(gift.name || ""))
      && !(gift.merchant && excludeShops.has(shopOf(gift))),
  );
  const underCeiling = options.priceCeiling == null ? unseen : unseen.filter((gift) => (gift.price_min ?? 0) < options.priceCeiling!);
  // "Last-minute ideas" / "An experience instead" only offer gifts that fit.
  const refineFit = options.refinement === "last-minute" ? underCeiling.filter(isNoShipGift)
    : options.refinement === "experience" ? underCeiling.filter(isExperienceGift)
    : feelBucket(answers.giftFeel || "") === "experience" ? underCeiling
    : underCeiling.filter((gift) => !isGiftCard(gift));

  const filteredGifts = refineFit.filter(gift => withinBudget(gift.price_min, answers.budget));

  // 1b. Exclude gifts marked for the opposite gender. Relationship (recipient)
  //     and gender are separate answers, so a men's item must be filtered by
  //     gender even when the relationship (friend/sibling) matches. 'unisex'
  //     and unmarked gifts always qualify; an "unknown" quiz gender skips this.
  const wantGender = (answers.gender || "").toLowerCase();
  const genderedGifts = filteredGifts.filter(gift => {
    const g = (gift.gender || "unisex").toLowerCase();
    if (g === "unisex") return true;
    if (wantGender === "male") return g === "male";
    if (wantGender === "female") return g === "female";
    return true; // "unknown" or unset quiz gender → no gender filtering
  });

  // Drop sympathy/funeral items — they don't fit any CELEBRATORY occasion. But
  // for a sympathy occasion itself, condolence/memorial items are the point, so
  // we keep them (the fun/quirky exclusion below handles that occasion's rule).
  const isSympathy = (answers.occasion || "").toLowerCase().trim() === "sympathy";
  const occasionSafe = isSympathy ? genderedGifts : genderedGifts.filter(gift => {
    if (isSympathyOnly(gift.occasions)) return false;
    const hay = [gift.name, gift.description].filter(Boolean).join(" ").toLowerCase();
    return !NEGATIVE_WORDS.some(w => containsWord(hay, w));
  });

  // Age filter: drop clear age mismatches. Most (neutral) products pass through.
  // Exception: a baby-shower / new-baby gift is FOR a baby, so the quiz's (adult)
  // age group must not strip baby/kid items here — the specific-occasion gate
  // keeps results on-theme instead.
  const wantAge = (answers.ageGroup || "").toLowerCase();
  const babyContext = ["baby shower", "new baby"].includes((answers.occasion || "").toLowerCase().trim());
  const ageFiltered = (!wantAge || babyContext) ? occasionSafe : occasionSafe.filter(gift => {
    const hay = [gift.name, gift.description, ...(gift.tags || [])].filter(Boolean).join(" ").toLowerCase();
    // Explicit milestone age must match the recipient's decade.
    const ms = milestoneAge(hay);
    const range = AGE_RANGES[wantAge];
    if (ms != null && range && (ms < range[0] || ms > range[1])) return false;
    const hasBaby = BABY_WORDS.some(w => containsWord(hay, w));
    const hasKid = KID_WORDS.some(w => containsWord(hay, w));
    const hasAdultOnly = ADULT_ONLY_WORDS.some(w => containsWord(hay, w));
    const hasAdultTargeted = ADULT_TARGETED_WORDS.some(w => containsWord(hay, w));
    // young child: no adult apparel/jewelry ("men's"/"women's"), alcohol, or partner gifts
    if (wantAge === "under12") {
      // Title only: print-on-demand descriptions are boilerplate that mention
      // "kids" on adult hoodies too. Real kids' clothing says so in the title.
      const title = (gift.name || "").toLowerCase();
      const adultApparel = APPAREL_WORDS.some(w => containsWord(title, w)) && !KID_SIZE_WORDS.some(w => containsWord(title, w));
      return !hasAdultOnly && !hasAdultTargeted && !adultApparel;
    }
    if (wantAge === "13-19") return !hasAdultOnly && !hasBaby; // teen: no alcohol, no baby items
    return !hasKid;                                            // adult (20s+): no children's items
  });

  // Stage A: drop gifts that trip the shopper's avoid flags (no alcohol, scent-
  // sensitive, not into tech, …) — interpreted from free-text in Step 4a. A
  // gift's avoid_flags are the constraints it violates.
  const avoid = (answers.avoidFlags || []).map((a) => a.toLowerCase());
  const safeFromAvoids = avoid.length === 0 ? ageFiltered : ageFiltered.filter((gift) => {
    const flags = (gift.avoid_flags || []).map((f) => f.toLowerCase());
    if (flags.some((f) => avoid.includes(f))) return false;
    // Keyword/tag fallback for flags whose items the tagger often misses.
    const hay = [gift.name, gift.description].filter(Boolean).join(" ").toLowerCase();
    const tags = (gift.tags || []).map(normKey);
    return !avoid.some((a) => {
      const sig = AVOID_SIGNALS[a];
      if (!sig) return false;
      return sig.tags.some((t) => tags.includes(normKey(t))) || sig.words.some((w) => containsWord(hay, w));
    });
  });

  // Stage A: relationship rules from the branching quiz (Step 6) — nothing
  // romantic/intimate for a child or coworker, nothing luxe for a child.
  const relationshipSafe = !answers.excludeIntimate && !answers.excludeLuxe ? safeFromAvoids : safeFromAvoids.filter((gift) => {
    if (answers.excludeLuxe && (gift.style || []).some((t) => normKey(t) === "luxe")) return false;
    if (answers.excludeIntimate) {
      const hay = [gift.name, gift.description].filter(Boolean).join(" ").toLowerCase();
      if (INTIMATE_WORDS.some((w) => containsWord(hay, w))) return false;
    }
    return true;
  });

  // Stage A: pet supplies only when the shopper picked pets (or mentioned them).
  // Never for a young child: a toddler "who loves animals" wants animal toys and
  // books, not dog treats (owner's live test, 2026-10-12). The catalogue's
  // pets-tagged items are mostly pet-store goods (ID tags, treats), so for a young
  // child a pets-tagged item stays only if its title says it's a toy/kids' item.
  const youngChild = answers.ageGroup === "under12";
  const KID_ANIMAL_WORDS = ["toy", "plush", "stuffed", "stuffed animal", "puzzle", "kids", "kid", "children", "toddler", "baby", "coloring", "figure", "playset"];
  const wantsPets = !youngChild && (interests.some((i) => PET_INTERESTS.includes(normKey(i))) || /\b(pet|pets|dog|dogs|cat|cats|puppy|kitten)\b/.test(freeText));
  const petSafe = wantsPets ? relationshipSafe : relationshipSafe.filter((gift) => {
    if (youngChild && (gift.tags || []).some((t) => PET_INTERESTS.includes(normKey(t)))
      && !KID_ANIMAL_WORDS.some((w) => containsWord((gift.name || "").toLowerCase(), w))) return false;
    const hay = [gift.name, gift.description].filter(Boolean).join(" ").toLowerCase();
    return !PET_SUPPLY_WORDS.some((w) => containsWord(hay, w));
  });

  // Stage A: a sympathy occasion never shows fun/quirky items (owner rule).
  const stageA = !isSympathy ? petSafe : petSafe.filter((gift) => styleOf(gift) !== "fun");
  const expertGear = (answers.experienceLevel || "").toLowerCase() === "expert";

  // The best score these answers could possibly produce, so the percentage
  // means "how close to a perfect match", not a share of an arbitrary constant.
  const maxPossible = Math.max(
    MAX_SCORE_FLOOR,
    W.interestExact * Math.min(interests.length, W.maxInterests) +
      (answers.recipient ? W.recipient : 0) +
      (answers.occasion ? occW : 0) +
      (freeTextTokens.length > 0 ? Math.min(freeTextTokens.length, 4) * W.freeTextToken : 0) +
      (themeSignals.length > 0 ? Math.min(themeSignals.length, 3) * W.themeSignal : 0) +
      (freeTextTokens.length > 0 || themeSignals.length > 0 ? W.signalBonus : 0) +
      W.priceFit +
      W.purchasable +
      (answers.ageGroup ? W.ageFit : 0) +
      (expertGear ? W.gearUpgrade : 0),
  );

  // 2. Score remaining gifts
  const scoredGifts: GiftScore[] = stageA.map(gift => {
    let score = 0;
    const reasons: string[] = [];

    const haystack = [gift.name, gift.description, ...(gift.tags || [])]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();

    // Interests — the strongest signal. An exact tag scores full marks; the
    // interest's vocabulary appearing in the name/description scores half, so
    // an untagged-but-obviously-relevant gift still surfaces.
    let interestHits = 0;
    let exactHits = 0; // tagged matches only (strict refinements ignore loose word hits)
    let signalHit = false; // matched the buyer's free-text description or theme
    for (const interest of interests.slice(0, W.maxInterests)) {
      if (listIncludes(gift.tags, interest)) {
        score += W.interestExact;
        interestHits++;
        exactHits++;
        reasons.push(`tagged ${interest}`);
        continue;
      }
      const vocab = INTEREST_VOCAB[normKey(interest)] ?? INTEREST_VOCAB[interest] ?? [];
      if (vocab.some((word) => containsWord(haystack, word))) {
        score += W.interestPartial;
        interestHits++;
        reasons.push(`relevant to ${interest}`);
      }
    }

    if (listIncludes(gift.recipients, answers.recipient)) {
      score += W.recipient;
      reasons.push(`suits ${answers.recipient}`);
    }

    const occasionMatch = normKey(answers.occasion) === "birthday"
      ? fitsBirthday(gift)
      : occasionMatches(answers.occasion).some((o) => listIncludes(gift.occasions, o));
    if (occasionMatch) {
      score += occW;
      reasons.push(`fits ${answers.occasion}`);
    }

    // Free-text hints should be visible even with a small catalogue.
    if (freeTextTokens.length > 0 || themeSignals.length > 0) {
      const matchingTokens = freeTextTokens.filter((token) => tokenMatchesHaystack(token, haystack));
      const matchingThemes = themeSignals.filter((signal) => tokenMatchesHaystack(signal, haystack));

      score += Math.min(matchingTokens.length, 4) * W.freeTextToken;
      score += Math.min(matchingThemes.length, 3) * W.themeSignal;

      if (matchingTokens.length > 0 || matchingThemes.length > 0) {
        score += W.signalBonus;
        signalHit = true;
        reasons.push("matches what you described");
      }
    }

    // Price comfortably inside the chosen band beats scraping its edge.
    const band = BUDGET_BANDS[answers.budget];
    if (band) {
      const [lo, hi] = band;
      const mid = (gift.price_min + gift.price_max) / 2;
      if (mid >= lo && mid <= hi) {
        score += W.priceFit;
        reasons.push("priced right for your budget");
      }
    }

    // Age fit: a milestone-specific gift for their decade, or (for a child) a
    // clearly age-appropriate item.
    if (wantAge) {
      const milestone = (MILESTONE_WORDS[wantAge] || []).some((w) => containsWord(haystack, w));
      const kidMatch = isChildAge(wantAge) && KID_WORDS.some((w) => containsWord(haystack, w));
      if (milestone || kidMatch) {
        score += W.ageFit;
        reasons.push("suits their age");
      }
    }

    // "Has all the gear": they own the basics, so favour premium upgrades,
    // consumables and experiences over another starter item.
    if (expertGear) {
      const gt = (gift.gift_type || []).map(normKey);
      const st = (gift.style || []).map(normKey);
      if (gt.includes("consumable") || gt.includes("experience") || st.includes("luxe")) {
        score += W.gearUpgrade;
        reasons.push("an upgrade for someone who has the basics");
      }
    }

    // "More unique" (Step 7): push plain everyday items down so sentimental /
    // fun / treat / experience picks lead, without dropping relevance entirely.
    if (options.refinement === "unique") {
      const feel = styleOf(gift);
      if (feel === "practical") score -= W.uniquePenalty;
      else if (feel === "sentimental") score += W.ageFit; // personalized / keepsake items
    }

    // Prefer something the buyer can actually click through and buy. Only
    // destination_url proves that: slug and affiliate_url are auto-generated
    // for every gift, so including them made this bonus fire for all of them —
    // including gifts whose /go/ link dead-ends at "coming soon".
    if (gift.destination_url) {
      score += W.purchasable;
    }

    return {
      gift,
      score,
      matchScorePercent: Math.max(0, Math.min(100, Math.round((score / maxPossible) * 100))),
      reasons,
      // Qualified = genuinely matches what the shopper asked for. When they
      // SELECTED interests, the gift must actually match one of those interests
      // — a loose free-text/theme hit isn't enough, otherwise a "home & kitchen"
      // quiz leaks in home-decor blankets and gemstones (their "home" tag trips
      // the "home" theme). Free-text/theme only stands in as the qualifier when
      // no interests were picked; demographics only when nothing at all was
      // given, so the quiz never dead-ends.
      // For a SPECIFIC occasion (baby shower, wedding…) only occasion-appropriate
      // gifts qualify — a baby-shower gift must fit the event, not just a loosely
      // picked interest. (If none match, the pick() fallback still returns the
      // best-scoring gifts so the quiz never dead-ends.) Otherwise: interest
      // match when interests were picked, else free-text/theme, else demographics.
      qualified: specificOccasion
        ? occasionMatch
        : (interests.length > 0
            // Strict refinements need a real interest TAG: a loose word in a
            // description let a drug-joke hoodie into "cheaper coffee gifts".
            ? (options.strict ? exactHits > 0 : interestHits > 0)
            : freeTextTokens.length > 0 || themeSignals.length > 0
              ? signalHit
              : occasionMatch || listIncludes(gift.recipients, answers.recipient)),
    };
  });

  // 3. Rank: score first, then break ties on something meaningful rather than
  //    row order — more reasons to recommend it, then a real purchase link.
  const shuffled = seededShuffle(scoredGifts, seed);
  shuffled.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.reasons.length !== a.reasons.length) return b.reasons.length - a.reasons.length;
    const aBuy = a.gift.destination_url ? 1 : 0;
    const bBuy = b.gift.destination_url ? 1 : 0;
    return bBuy - aBuy; // equal-scoring gifts stay in shuffled order
  });

  // 4. Take the top DISTINCT gifts, with VARIETY (Step 5b). Within the relevant
  //    (near-top) set we prefer a different "feel" per slot so the buyer isn't
  //    shown three near-identical things — but we never trade real relevance for
  //    variety: when the shortlist is stylistically uniform (e.g. a focused
  //    "coffee" quiz), this degrades to plain top-by-score. Deduping by name
  //    keeps a duplicated catalogue row from filling more than one slot.
  const DIVERSITY_WINDOW = 8; // ~ one interest tier; only vary among items this close to the best
  // A chosen feel may pull in a lower-scoring item, but never across a whole
  // interest tier (34): "a treat for a coffee lover" must stay coffee-relevant,
  // not become chocolates that ignore the interest.
  const FEEL_WINDOW = 20;
  const feel = feelBucket(answers.giftFeel || "");
  const pickDiverse = (pool: GiftScore[]): GiftScore[] => {
    const deduped: GiftScore[] = [];
    const nameSeen = new Set<string>();
    const shopSeen = new Set<string>();
    for (const s of pool) {
      // Variants are the same gift to a shopper — see variantKey.
      const key = variantKey(s.gift.name || "");
      if (key && nameSeen.has(key)) continue;
      // One gift per shop (owner rule, 2026-10-20): the pool is best-first, so
      // each shop keeps only its best match. Curated gifts have no shop.
      const shop = shopOf(s.gift);
      if (shop && shopSeen.has(shop)) continue;
      if (key) nameSeen.add(key);
      if (shop) shopSeen.add(shop);
      deduped.push(s);
    }
    if (deduped.length <= limit) return deduped.slice(0, limit);

    const out: GiftScore[] = [];
    const picked = new Set<GiftScore>();
    const take = (s: GiftScore) => { out.push(s); picked.add(s); };

    if (feel) {
      // Gift feel chosen (Step 6): most picks match it, then a wildcard.
      const floor = deduped[0].score - FEEL_WINDOW;
      for (const s of deduped) { if (out.length >= limit - 1 || s.score < floor) break; if (styleOf(s.gift) === feel) take(s); }
      for (const s of deduped) { if (out.length >= limit) break; if (!picked.has(s) && styleOf(s.gift) !== feel) take(s); }
    } else {
      // Default mix: one gift per distinct feel, chosen among near-top items only.
      const top = deduped[0].score;
      const shortlist = deduped.filter((s) => s.score >= top - DIVERSITY_WINDOW);
      const usedBuckets = new Set<StyleBucket>();
      for (const s of shortlist) {
        if (out.length >= limit) break;
        const b = styleOf(s.gift);
        if (usedBuckets.has(b)) continue;
        usedBuckets.add(b);
        take(s);
      }
    }
    // Fill any remaining slots with the best-scoring leftovers (relevance first).
    for (const s of deduped) { if (out.length >= limit) break; if (!picked.has(s)) take(s); }
    return out.slice(0, limit);
  };

  // Prefer genuine matches, and return FEWER rather than padding the list with
  // gifts that don't match what the shopper asked for. Only when nothing
  // qualifies at all do we fall back, so the quiz never dead-ends.
  const qualified = pickDiverse(shuffled.filter((s) => s.qualified));
  if (qualified.length > 0 || options.strict) return qualified;
  return pickDiverse(shuffled);
}
