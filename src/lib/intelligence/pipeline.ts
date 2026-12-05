// KindlyBox Gift Intelligence Engine — Phase 1 pipeline.
//
// One run:
//   1. Load context: upcoming occasions, first-party quiz demand, catalog
//      (curated gifts + approved affiliate products), weights, past Google checks
//   2. Harvest real search queries (Google Autocomplete): the core seeds every
//      run, plus a rotating batch of the owner's guide topics
//      (docs/KINDLYBOX_CONTENT_TOPICS.md) — least-recently-checked first
//   3. Candidates: recipients × occasions × Google niches × the guide topics
//   4. Score each 0–100 across 7 factors (weighted) with honest provenance.
//      Growth = how many of Google's suggestions are new since the last check;
//      freshness drops once a topic already has an article.
//   5. Build a mandatory evidence-based "Why now?"
//   6. AI-polish titles for new topics only (fail-soft) and upsert
//
// Every score carries provenance (measured | ai_estimated) so the dashboard can
// always show "genuinely popular" vs "AI's best guess".

import { createServiceClient } from "@/utils/supabase/admin";
import { upcomingOccasions, type UpcomingOccasion } from "./holiday-calendar";
import { harvest } from "./google-suggest";
import { getFirstPartyDemand, type FirstPartyDemand } from "./firstparty";
import { enrichTitles, type TitleEnrichment } from "./enrich";
import { CONTENT_TOPICS } from "./content-topics";
import { termRegex, type GuideTopic } from "./guide-topics";
import { merchantsHiddenEverywhere } from "@/lib/affiliate/merchant-exclusions";

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(n)));
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
const titleCase = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase());

// Two phrasings of the same topic ("Best Gifts for Moms" / "gifts for mom")
// share one key, so the guide never duplicates an existing opportunity.
export const topicKey = (s: string) =>
  norm(s)
    .replace(/^(the )?best /, "")
    .replace(/[^a-z0-9$ ]/g, "")
    .split(" ")
    .map((w) => (w.length > 3 ? w.replace(/s$/, "") : w))
    .join(" ");

// How many Google-suggestion seeds from the guide to check per run.
const GUIDE_SEEDS_PER_RUN = 30;
// Guide topics already covered by an article get this freshness.
const COVERED_FRESHNESS = 10;
// Topics past this point in the queue still get scored and saved, but only
// the newest/un-polished ones are sent to the AI title polish each run.
const ENRICH_PER_RUN = 40;

// Friendly labels for the recipient keys the quiz collects.
const RECIPIENT_LABEL: Record<string, string> = {
  her: "Her", him: "Him", mom: "Mom", dad: "Dad", parent: "Parents",
  partner: "Your Partner", friend: "Friends", sibling: "Siblings",
  "co-worker": "Coworkers", coworker: "Coworkers", child: "Kids", graduate: "Graduates",
};
const recipientLabel = (k: string) => RECIPIENT_LABEL[k] || titleCase(k);

// Guide section → the quiz interests that signal demand for it.
const SECTION_INTERESTS: Record<string, string[]> = {
  "Sports fans and players": ["fitness & wellness", "outdoor/ adventure"],
  "Fitness and wellness": ["fitness & wellness", "self-care"],
  "Food and drink": ["home & kitchen", "coffee"],
  "Tech and gadgets": ["tech & gadgets", "gaming", "audio"],
  "Tools, DIY and making things": ["tech & gadgets"],
  "Outdoors and adventure": ["outdoor/ adventure"],
  "Home and garden": ["home & kitchen", "home decor", "gardening"],
  "Arts, crafts and creativity": ["art & crafts"],
  "Music, movies and entertainment": ["music & instruments", "movies & tv", "audio"],
  "Reading, learning and games": ["books & reading", "board games", "gaming"],
  Travel: ["travel", "outdoor/ adventure"],
  "Fashion, beauty and style": ["fashion & accessories", "self-care"],
  "Pets and animals": ["pets"],
  "Collectors and fans": ["movies & tv", "books & reading"],
};

interface Item {
  id: string; name: string; hay: string; title: string; price: number | null;
  affiliate_url: string | null; source: "gift" | "product";
}

interface Candidate {
  topic: string;
  primary_keyword: string;
  category: string;
  recipientKey?: string;
  occasionKey?: string;
  occasion?: UpcomingOccasion;
  guide?: GuideTopic;
}

// ---- scoring helpers ------------------------------------------------------

function scoreSearch(keyword: string, own: string[] | undefined, allSuggestions: string[]): { score: number; provenance: string } {
  // Best evidence: Google's suggestions for this exact phrase.
  if (own && own.length > 0) return { score: clamp(55 + own.length * 4.5, 55, 100), provenance: "measured" };
  const k = keyword.toLowerCase();
  const stop = new Set(["for", "best", "gifts", "gift", "the", "and", "ideas", "a"]);
  const terms = k.split(/\s+/).filter((w) => w.length > 2 && !stop.has(w));
  let matches = 0;
  for (const s of allSuggestions) {
    if (s.includes(k) || (terms.length > 0 && terms.every((t) => s.includes(t)))) matches++;
  }
  if (matches > 0) return { score: clamp(60 + matches * 6, 60, 100), provenance: "measured" };
  const partial = allSuggestions.some((s) => terms.some((t) => s.includes(t)));
  return { score: partial ? 55 : 45, provenance: "ai_estimated" };
}

// Higher competition_score = LESS competition = better opportunity (specific,
// long-tail topics are easier to rank for than broad head terms).
function scoreCompetition(topic: string): number {
  const words = topic.split(/\s+/).length;
  let s = 40 + (words - 3) * 10;
  if (/personalized|custom|unique/i.test(topic)) s += 12;
  return clamp(s, 25, 92);
}

// Generic words that would match almost any gift — excluded from catalog search
// so product matches reflect the actual recipient/occasion/interest, not "gift".
const CATALOG_STOP = new Set(["for", "best", "gift", "gifts", "ideas", "idea", "the", "and", "your", "top", "great", "good"]);

function catalogMatch(items: Item[], terms: string[], priceMax?: number) {
  const needles = [...new Set(terms.map((t) => t.toLowerCase()))].filter((t) => t.length > 2 && !CATALOG_STOP.has(t));
  if (needles.length === 0 && priceMax == null) {
    return { score: 30, products: [] as { gift_id: string; name: string; affiliate_url: string | null }[], count: 0, withAff: 0 };
  }
  const res = needles.map(termRegex);
  const matched = items.filter((g) =>
    (priceMax == null || (g.price != null && g.price <= priceMax)) &&
    (res.length === 0 || res.some((r) => r.test(g.hay))),
  );
  const withAff = matched.filter((g) => g.affiliate_url);
  // Suggested products: the name itself matches first (a tackle box for
  // fishing beats a tag-only match), curated gifts before feed products.
  const rank = (g: Item) =>
    (g.affiliate_url ? 0 : 4) + (res.length && res.some((r) => r.test(g.title)) ? 0 : 2) + (g.source === "gift" ? 0 : 1);
  const ordered = [...matched].sort((a, b) => rank(a) - rank(b));
  const products = ordered.slice(0, 5).map((g) => ({ gift_id: g.id, name: g.name, affiliate_url: g.affiliate_url }));
  const n = withAff.length;
  const score = n >= 6 ? 90 : n >= 3 ? 75 : n >= 1 ? 58 : matched.length >= 1 ? 40 : 25;
  return { score, products, count: matched.length, withAff: withAff.length };
}

// Growth from Google: share of this check's suggestions that weren't there last
// time. Searches people newly type = rising interest. 50 = unchanged.
function growthFromEvidence(ev: any): number | null {
  if (!ev || typeof ev.new_count !== "number" || !ev.had_previous) return null;
  const total = Array.isArray(ev.suggestions) ? ev.suggestions.length : 0;
  if (total === 0) return null;
  return clamp(50 + (ev.new_count / total) * 50, 50, 100);
}

// ---- catalog --------------------------------------------------------------

async function loadCatalog(admin: ReturnType<typeof createServiceClient>): Promise<Item[]> {
  const items: Item[] = [];
  const { data: gifts } = await admin
    .from("gifts")
    .select("id, name, description, tags, occasions, recipients, affiliate_url, price_min, price_max")
    .eq("active", true);
  for (const g of gifts || []) {
    items.push({
      id: g.id, name: g.name, title: (g.name || "").toLowerCase(), source: "gift", affiliate_url: g.affiliate_url,
      price: g.price_max ?? g.price_min ?? null,
      hay: [g.name, g.description, (g.tags || []).join(" "), (g.occasions || []).join(" "), (g.recipients || []).join(" ")].join(" ").toLowerCase(),
    });
  }

  // Approved, in-stock affiliate products (same gate as the quiz). Title + tags
  // only — long feed descriptions produce too many accidental matches.
  const hidden = merchantsHiddenEverywhere();
  const PAGE = 1000;
  for (let from = 0; from < 50_000; from += PAGE) {
    let q = admin
      .from("products")
      .select("id, title, tags, occasions, recipients, primary_interest, affiliate_link, price")
      .eq("active", true).eq("in_stock", true).eq("status", "approved")
      .not("image_url", "is", null)
      .order("id")
      .range(from, from + PAGE - 1);
    if (hidden.length) q = q.not("merchant_name", "in", `(${hidden.map((m) => `"${m.replace(/"/g, '\\"')}"`).join(",")})`);
    const { data, error } = await q;
    if (error || !data || data.length === 0) break;
    for (const p of data) {
      items.push({
        id: p.id, name: p.title, title: (p.title || "").toLowerCase(), source: "product", affiliate_url: p.affiliate_link, price: p.price ?? null,
        hay: [p.title, (p.tags || []).join(" "), p.primary_interest || "", (p.occasions || []).join(" "), (p.recipients || []).join(" ")].join(" ").toLowerCase(),
      });
    }
    if (data.length < PAGE) break;
  }
  return items;
}

// ---- candidate generation -------------------------------------------------

function buildCandidates(demand: FirstPartyDemand, occasions: UpcomingOccasion[], suggestBySeed: Map<string, string[]>): Candidate[] {
  const out: Candidate[] = [];
  const seen = new Set<string>();
  const push = (c: Candidate) => {
    const key = topicKey(c.primary_keyword);
    if (seen.has(norm(c.topic)) || seen.has(key)) return;
    seen.add(norm(c.topic)); seen.add(key);
    out.push(c);
  };

  // A. Recipients — from real first-party demand, plus a couple of evergreens.
  const recipients = new Set<string>([...Object.keys(demand.recipients), "her", "him", "mom", "dad"]);
  for (const key of recipients) {
    const label = recipientLabel(key);
    push({ topic: `Best Gifts for ${label}`, primary_keyword: `gifts for ${key}`, category: "Recipient", recipientKey: key });
    push({ topic: `Best Personalized Gifts for ${label}`, primary_keyword: `personalized gifts for ${key}`, category: "Personalized", recipientKey: key });
  }

  // B. Occasions — anything within the shopping horizon (~4 months out).
  for (const occ of occasions.filter((o) => o.daysUntil <= 120)) {
    push({ topic: `Best ${occ.label} Gifts`, primary_keyword: `${occ.label.toLowerCase()} gifts`, category: "Seasonal", occasionKey: occ.key, occasion: occ });
    if (occ.recipientHint) {
      const hint = recipientLabel(occ.recipientHint);
      push({ topic: `Best ${occ.label} Gifts for ${hint}`, primary_keyword: `${occ.label.toLowerCase()} gifts for ${occ.recipientHint}`, category: "Seasonal", occasionKey: occ.key, occasion: occ, recipientKey: occ.recipientHint });
    }
  }

  // C. Niches straight from Google's autocomplete (real emerging long-tail).
  for (const seed of ["unique gifts for", "personalized gifts for"]) {
    const sugg = suggestBySeed.get(seed) || [];
    for (const s of sugg.slice(0, 4)) {
      push({ topic: titleCase(s), primary_keyword: s, category: "Search Trend" });
    }
  }

  // D. The owner's content guide. Holidays the calendar already times are
  // left to (B), so they only surface in their shopping window.
  const calendarKeys = new Set(occasions.map((o) => topicKey(`${o.label} gifts`)));
  for (const g of CONTENT_TOPICS) {
    if (calendarKeys.has(topicKey(g.keyword))) continue;
    push({ topic: g.topic, primary_keyword: g.keyword, category: g.section, guide: g });
  }

  return out;
}

// ---- main run -------------------------------------------------------------

export interface RunSummary {
  ran_at: string;
  trends_stored: number;
  candidates: number;
  opportunities_new: number;
  opportunities_updated: number;
  top: { topic: string; overall_score: number; why_now: string }[];
}

async function inChunks<T>(rows: T[], size: number, fn: (r: T) => PromiseLike<unknown>) {
  for (let i = 0; i < rows.length; i += size) await Promise.all(rows.slice(i, i + size).map(fn));
}

// dryRun: read and score everything but write nothing (no DB writes, no AI polish).
export async function runIntelligenceEngine(opts: { dryRun?: boolean } = {}): Promise<RunSummary & { scored?: unknown[] }> {
  const dry = !!opts.dryRun;
  const admin = createServiceClient();
  const now = new Date().toISOString();

  // 1. Context
  const [{ data: weightRows }, items, demand, { data: sources }, { data: existing }, { data: articles }] = await Promise.all([
    admin.from("scoring_weights").select("factor, weight"),
    loadCatalog(admin),
    getFirstPartyDemand(),
    admin.from("trend_sources").select("id, source_name"),
    admin.from("content_opportunities").select("id, topic, primary_keyword, status, suggested_title"),
    admin.from("articles").select("opportunity_id, status"),
  ]);
  const weights: Record<string, number> = {};
  for (const w of weightRows || []) weights[w.factor] = Number(w.weight);
  const occasions = upcomingOccasions();
  const sourceId = (name: string) => (sources || []).find((s) => s.source_name === name)?.id ?? null;
  const gtSource = sourceId("Google Trends");

  // Past Google checks (for rotation, growth and search evidence).
  const { data: trendRows } = gtSource
    ? await admin.from("gift_trends").select("trend_name, last_updated, evidence").eq("source_id", gtSource)
    : { data: [] as { trend_name: string; last_updated: string | null; evidence: any }[] };
  const pastBySeed = new Map((trendRows || []).map((t) => [t.trend_name, t]));

  // 2. Harvest: core seeds every run + the guide topics checked longest ago.
  const topRecipients = Object.keys(demand.recipients).slice(0, 6);
  const coreSeeds = [
    "personalized gifts for", "unique gifts for", "gift ideas for", "best gifts for",
    ...topRecipients.map((r) => `gifts for ${r}`),
    ...occasions.filter((o) => o.daysUntil <= 120).map((o) => `${o.label.toLowerCase()} gifts`),
  ];
  const guideSeeds = [...new Set(CONTENT_TOPICS.map((g) => g.keyword))]
    .filter((k) => !coreSeeds.includes(k))
    .sort((a, b) => (pastBySeed.get(a)?.last_updated || "").localeCompare(pastBySeed.get(b)?.last_updated || ""))
    .slice(0, GUIDE_SEEDS_PER_RUN);
  const harvested = await harvest([...new Set([...coreSeeds, ...guideSeeds])]);

  // 2b. Store harvested clusters as trend evidence (measured), noting how many
  // suggestions are new since the previous check — the growth signal.
  let trendsStored = 0;
  const evidenceBySeed = new Map<string, any>();
  for (const t of trendRows || []) evidenceBySeed.set(t.trend_name, t.evidence);
  await inChunks(harvested.filter((h) => h.suggestions.length > 0), 10, async (h) => {
    const prev: string[] = pastBySeed.get(h.seed)?.evidence?.suggestions || [];
    const prevSet = new Set(prev.map((s) => s.toLowerCase()));
    const newOnes = h.suggestions.filter((s) => !prevSet.has(s.toLowerCase()));
    const evidence = { suggestions: h.suggestions, new_count: newOnes.length, new_suggestions: newOnes, had_previous: prev.length > 0 };
    evidenceBySeed.set(h.seed, evidence);
    if (dry) return;
    const { error } = await admin.from("gift_trends").upsert(
      {
        trend_name: h.seed,
        category: "Search",
        search_volume: h.suggestions.length,
        trend_direction: evidence.had_previous && newOnes.length >= 3 ? "rising" : "steady",
        source_id: gtSource,
        source: "Google Autocomplete",
        source_url: "https://suggestqueries.google.com",
        provenance: "measured",
        confidence: 0.8,
        related_keywords: h.suggestions.slice(0, 10),
        evidence,
        last_updated: now,
      },
      { onConflict: "trend_name,source_id" },
    );
    if (!error) trendsStored++;
  });

  const suggestBySeed = new Map<string, string[]>();
  for (const [seed, ev] of evidenceBySeed) {
    if (Array.isArray(ev?.suggestions)) suggestBySeed.set(seed, ev.suggestions.map((s: string) => s.toLowerCase()));
  }
  const allSuggestions = [...suggestBySeed.values()].flat();

  // Mark the active sources as checked.
  for (const name of ["Google Trends", "Holiday & Occasion Calendar", "KindlyBox Quiz Data"]) {
    const id = sourceId(name);
    if (id && !dry) await admin.from("trend_sources").update({ last_checked: now, last_status: "ok" }).eq("id", id);
  }

  // 3. Candidates, each tied to its existing row (by topic or same keyword).
  const candidates = buildCandidates(demand, occasions, suggestBySeed);
  const rowByKey = new Map<string, NonNullable<typeof existing>[number]>();
  for (const r of existing || []) {
    rowByKey.set(norm(r.topic), r);
    if (r.primary_keyword && !rowByKey.has(topicKey(r.primary_keyword))) rowByKey.set(topicKey(r.primary_keyword), r);
    if (!rowByKey.has(topicKey(r.topic))) rowByKey.set(topicKey(r.topic), r);
  }
  const rowFor = (c: Candidate) =>
    rowByKey.get(norm(c.topic)) || rowByKey.get(topicKey(c.primary_keyword)) || rowByKey.get(topicKey(c.topic));
  const articleOpp = new Set((articles || []).map((a) => a.opportunity_id).filter(Boolean));
  const COVERED_STATUS = new Set(["WRITING", "REVIEW", "PUBLISHED"]);

  // 4. AI title polish — only topics that don't have a polished title yet.
  const needPolish = candidates.filter((c) => {
    const r = rowFor(c);
    return !r || !r.suggested_title || norm(r.suggested_title) === norm(r.topic);
  }).slice(0, ENRICH_PER_RUN);
  const enrichment: Record<string, TitleEnrichment> = dry ? {} : await enrichTitles(
    needPolish.map((c) => ({ topic: c.topic, primary_keyword: c.primary_keyword })),
  );

  const scored = candidates.map((c) => {
    const row = rowFor(c);
    const covered = !!row && (articleOpp.has(row.id) || COVERED_STATUS.has(row.status));
    const own = suggestBySeed.get(c.primary_keyword);
    const search = scoreSearch(c.primary_keyword, own, allSuggestions);
    const competition = scoreCompetition(c.topic);
    const terms = c.guide
      ? c.guide.terms
      : [c.recipientKey ? recipientLabel(c.recipientKey) : "", c.occasion?.label || "", ...c.primary_keyword.split(/\s+/)].filter(Boolean);
    const cat = catalogMatch(items, terms, c.guide?.priceMax);

    const measuredGrowth = growthFromEvidence(evidenceBySeed.get(c.primary_keyword));
    const growth = measuredGrowth ??
      (c.occasion && c.occasion.daysUntil >= 7 && c.occasion.daysUntil <= 56 ? 72 : c.category === "Search Trend" ? 60 : 50);
    const seasonal = c.occasion ? c.occasion.seasonalScore : 45;

    // First-party demand: recipient → occasion → quiz interests for the guide section/terms.
    let kindlybox = 20;
    let interestHit: { label: string; pct: number } | null = null;
    if (c.recipientKey && demand.recipients[c.recipientKey] != null) kindlybox = demand.recipients[c.recipientKey];
    else if (c.occasionKey && demand.occasions[c.occasionKey] != null) kindlybox = demand.occasions[c.occasionKey];
    else if (c.guide) {
      const res = c.guide.terms.map(termRegex);
      const viaTerms = Object.keys(demand.interests).filter((i) => res.some((r) => r.test(i)));
      const viaOcc = Object.keys(demand.occasions).filter((o) => res.some((r) => r.test(o)));
      const keys = [...viaTerms, ...(SECTION_INTERESTS[c.guide.section] || [])];
      for (const k of keys) {
        const v = demand.interests[k];
        if (v != null && v > kindlybox) { kindlybox = v; interestHit = { label: k, pct: demand.interestPct[k] || 0 }; }
      }
      for (const o of viaOcc) if (demand.occasions[o] > kindlybox) kindlybox = demand.occasions[o];
      // A section match is a looser signal than a direct hit.
      if (interestHit && !viaTerms.includes(interestHit.label)) kindlybox = Math.max(20, Math.round(kindlybox * 0.6));
    }
    const freshness = covered ? COVERED_FRESHNESS : 100;

    const factors: Record<string, number> = {
      search: search.score, growth, competition, affiliate: cat.score,
      seasonal, kindlybox, freshness,
    };
    let ws = 0, tw = 0;
    for (const [f, v] of Object.entries(factors)) { const w = weights[f] ?? 1; ws += v * w; tw += w; }
    const overall = clamp(ws / (tw || 1), 0, 100);

    // Mandatory, evidence-based "Why now?" — real numbers only.
    const pieces: string[] = [];
    if (covered) pieces.push("already has an article, so it's ranked lower");
    if (c.occasion) pieces.push(`${c.occasion.label} is ${c.occasion.daysUntil} days away`);
    if (c.recipientKey && demand.recipientPct[c.recipientKey]) pieces.push(`${demand.recipientPct[c.recipientKey]}% of recent quiz shoppers are buying for ${recipientLabel(c.recipientKey).toLowerCase()}`);
    if (c.occasionKey && demand.occasionPct[c.occasionKey]) pieces.push(`${demand.occasionPct[c.occasionKey]}% of recent quizzes are for this occasion`);
    if (interestHit && interestHit.pct) pieces.push(`${interestHit.pct}% of recent quizzes pick "${interestHit.label}"`);
    if (search.provenance === "measured") pieces.push(`"${c.primary_keyword}" shows real Google search demand`);
    const ev = evidenceBySeed.get(c.primary_keyword);
    if (measuredGrowth != null && ev?.new_count > 0) pieces.push(`${ev.new_count} new Google searches since the last check`);
    if (cat.count > 0) pieces.push(`${cat.count} matching product${cat.count > 1 ? "s" : ""} in your catalog${cat.withAff > 0 ? ` (${cat.withAff} with affiliate links)` : ""}`);
    else if (c.guide) pieces.push("no matching products yet — add some before writing");
    if (pieces.length === 0) pieces.push("Evergreen gift topic with steady year-round demand");
    const why_now = pieces.join("; ").replace(/^./, (ch) => ch.toUpperCase()) + ".";

    const e = enrichment[c.topic];
    return {
      candidate: c, row, enriched: e,
      content_type: e?.content_type || (c.category === "Seasonal" || c.guide ? "gift_guide" : "listicle"),
      factors, overall, why_now,
      recommended_products: cat.products,
      score_breakdown: {
        weights,
        factors: {
          search: { score: search.score, provenance: search.provenance },
          growth: { score: growth, provenance: measuredGrowth != null ? "measured" : "ai_estimated" },
          competition: { score: competition, provenance: "heuristic" },
          affiliate: { score: cat.score, provenance: "measured", matches: cat.count, with_affiliate: cat.withAff },
          seasonal: { score: seasonal, provenance: c.occasion ? "measured" : "n/a" },
          kindlybox: { score: kindlybox, provenance: c.recipientKey || c.occasionKey || interestHit ? "measured" : "ai_estimated" },
          freshness: { score: freshness, provenance: "measured" },
        },
        ...(c.guide ? { guide_section: c.guide.section } : {}),
      },
    };
  });

  scored.sort((a, b) => b.overall - a.overall);

  // 6. Upsert opportunities (never clobber human-progressed rows).
  // Never overwrite rows a human has acted on — including dismissed ones, so a
  // re-run can't resurrect something you archived.
  const LOCKED = new Set(["APPROVED", "WRITING", "REVIEW", "PUBLISHED", "ARCHIVED"]);

  let created = 0, updated = 0;
  await inChunks(dry ? [] : scored, 20, async (s) => {
    const row: Record<string, any> = {
      primary_keyword: s.candidate.primary_keyword,
      search_score: s.factors.search,
      growth_score: s.factors.growth,
      competition_score: s.factors.competition,
      affiliate_score: s.factors.affiliate,
      seasonal_score: s.factors.seasonal,
      kindlybox_score: s.factors.kindlybox,
      freshness_score: s.factors.freshness,
      overall_score: s.overall,
      score_breakdown: s.score_breakdown,
      why_now: s.why_now,
      recommended_products: s.recommended_products,
      updated_at: now,
    };
    // Only (re)write the title when the AI polished it this run, so a good
    // title isn't replaced by the plain topic.
    if (s.enriched) {
      row.suggested_title = s.enriched.suggested_title;
      row.content_type = s.enriched.content_type;
      row.secondary_keywords = s.enriched.secondary_keywords;
    }
    const found = s.row;
    if (found) {
      if (LOCKED.has(found.status)) return;
      const { error } = await admin.from("content_opportunities").update(row).eq("id", found.id);
      if (!error) updated++;
    } else {
      const { error } = await admin.from("content_opportunities").insert({
        ...row,
        topic: s.candidate.topic,
        suggested_title: s.enriched?.suggested_title || s.candidate.topic,
        content_type: s.content_type,
        secondary_keywords: s.enriched?.secondary_keywords || [],
        status: "RECOMMENDED",
      });
      if (!error) created++;
    }
  });

  return {
    ran_at: now,
    trends_stored: trendsStored,
    candidates: candidates.length,
    opportunities_new: created,
    opportunities_updated: updated,
    ...(dry ? { scored: scored.map((s) => ({ topic: s.candidate.topic, row: s.row?.id ?? null, status: s.row?.status ?? null, overall: s.overall, factors: s.factors, why_now: s.why_now, products: s.recommended_products.map((p) => p.name) })) } : {}),
    top: scored.slice(0, 10).map((s) => ({ topic: s.candidate.topic, overall_score: s.overall, why_now: s.why_now })),
  };
}
