# KindlyBox Quiz & Recommendation Audit

**Date:** 2026-10-02
**Scope:** Read-only audit of the gift quiz, recommendation engine, product data model, affiliate wiring, and the supporting Supabase schema — measured against the "smarter quiz" target vision.
**Status:** Report only. No code, data, or schema was changed.

---

## 1. Current State — how it works today

### 1.1 Stack & deployment
- **Next.js 14.2.35** (App Router), React 18, TypeScript, Tailwind. `package.json`.
- **Supabase** (Postgres + Auth + Storage) via `@supabase/ssr` and `@supabase/supabase-js`.
- **Email:** Resend (`resend` + `@react-email`). **Payments:** Stripe. **AI:** Google Gemini (`@google/generative-ai`).
- **Deploy:** GitHub (Whattab/Kindlybox) → **Vercel** auto-deploy on push to `master`. One Vercel cron: daily affiliate sync at 06:00 UTC (`vercel.json`).
- Build is lax: `typescript.ignoreBuildErrors` + `eslint.ignoreDuringBuilds` are on, and `images.remotePatterns` allows **any** https host (`next.config.mjs`). Type/lint errors do not block deploys.

### 1.2 Quiz flow — a fixed 7-step form (no branching)
- UI: [src/components/quiz/QuizFlow.tsx](../src/components/quiz/QuizFlow.tsx) — a single client component with a hardcoded `quizSteps` array.
- Page shell + URL prefill: [src/app/quiz/page.tsx](../src/app/quiz/page.tsx) (reads `recipient/occasion/budget/ageGroup/gender/interests` from `searchParams` — used by reminder emails to pre-fill).
- **Steps, always in this order:** occasion → recipient (+ optional recipient name) → age group → gender → interests (pick up to 3, + one free-text box) → budget → email capture (skipped if logged in).
- The flow is **linear and static**: `nextStep()`/`prevStep()` just increment an index (`QuizFlow.tsx:128-143`). No answer ever changes which question comes next, and no question is ever skipped (except email for logged-in users). Every user answers all 7.
- Questions are **category-based**, not life-based ("What are their hobbies?" with product-category chips like "Home & Kitchen"), which is the opposite of the target ("about the person's life, not product categories").
- Submit: `POST /api/quiz/submit` → on success routes to `/results/<sessionId>`.

### 1.3 Recommendation logic — single-stage keyword scoring
- Core: [src/lib/recommend.ts](../src/lib/recommend.ts) — `getRecommendations(answers, catalogue, {seed})`.
- API orchestration: [src/app/api/quiz/submit/route.ts](../src/app/api/quiz/submit/route.ts).
  1. Loads **all active `gifts`** (`select("*").eq("active", true)`).
  2. Loads a pre-filtered slice of affiliate **`products`** via `loadProductCandidates()` ([src/lib/affiliate/candidates.ts](../src/lib/affiliate/candidates.ts)) — SQL-filtered by gender, budget band, and tag/recipient/occasion overlap (GIN indexes), capped at a few hundred rows.
  3. Concatenates both into one `catalogue` and scores them identically ("free blend").
- **Scoring** (`recommend.ts:203-431`): filter by budget → gender → drop sympathy items → age filter, then a **weighted keyword score**:
  - Interests are the dominant signal: exact tag match `34`, vocabulary/keyword match `12` (via `INTEREST_VOCAB`), recipient `20`, occasion `18`, free-text tokens `6` (max 4), theme signals `8` (max 3), price-fit `8`, age-fit `8`, purchasable `4`.
  - Ties broken by #reasons, then by having a real destination, over a deterministic seeded shuffle so equally-good gifts rotate.
  - Returns the top 3 **distinct** (deduped by name), preferring "qualified" matches; falls back so the quiz never dead-ends.
- This is **one-stage**: hard filters and scoring live in the same pass, but there is **no deliberate diversity** step — the final 3 can all be the same style/type. There is no style, gift-type, experience-level, delivery-speed, rating, or hierarchical-interest signal (none of those exist in the data).
- **Free text is NOT interpreted by AI.** It is tokenized and keyword-matched (`recommend.ts:211-215, 332-345`). Gemini is used **only** to write the post-hoc "why we picked this" sentence.

### 1.4 AI usage
- [src/lib/personalize.ts](../src/lib/personalize.ts): Gemini **`gemini-2.5-flash`**, one call per recommended gift (3 per quiz), generating a one-line "why this fits" note. Fails soft to a templated fallback (`buildFallbackNote`). Capped at 120 output tokens, thinking disabled, 2 retries. Key: `GEMINI_API_KEY`.
- Gemini is also used in the **content/article** pipeline (`src/lib/intelligence/*`, `writer.ts`) — separate from the quiz.
- **No AI touches recommendation selection or tag interpretation.** The "interpret free text into existing tags only" target item does not exist.

### 1.5 "Why this fits" explanation
- **Exists.** Generated at submit time, stored on `gift_suggestions.personalized_reason` (migration `20260607_personalized_reason.sql`), rendered in the results card and the email. Tied to quiz answers via the prompt (`personalize.ts:44-78`). This is the most mature part of the target vision.

### 1.6 Product data model & ingestion (hybrid-ish, but no staging)
- **Two catalogues:**
  - `gifts` — hand-curated / manually added (also where **Bookshop.org books** land via [src/app/dashboard/books](../src/app/dashboard/books), and where Amazon items would go if added). Columns: name, description, image_url, price_min/max, `tags/occasions/recipients` (text[]), gender, slug, destination_url, affiliate_url/network, active. Schema: `20260314194428_initial_schema.sql`, `20260605_gift_redirect_handler.sql`, `20260726_gift_gender.sql`.
  - `products` — network feeds (Awin, CJ, Rakuten). Schema: `20260830_affiliate_products.sql`. Columns include `network, network_product_id, merchant_name, title, price, tags/occasions/recipients (text[]), gender, affiliate_link, in_stock, active, last_seen_at`. GIN indexes on tags/occasions/recipients.
- **Ingestion:** nightly cron [src/app/api/cron/affiliate-sync/route.ts](../src/app/api/cron/affiliate-sync/route.ts) runs `syncAwin` / `syncCj` / `syncRakuten`. Each downloads the feed, **auto-normalizes tags** from merchant profiles + keyword rules ([src/lib/affiliate/normalize.ts](../src/lib/affiliate/normalize.ts)), upserts, and deactivates rows not seen this run. Re-tagging in place: `scripts/retag-products.ts`.
- **Tags are `text[]` columns**, not a relational tag system. There is **no `tags` table, no `product_tags` join, no weights, no `ltree` hierarchy, no `tag_synonyms`.**
- **No staging/approval workflow.** `products` has `active`/`in_stock` but **no `status` (staged/approved/rejected)** column. Synced products go live automatically once tagged; there is no human approval gate. (The `staged/approved/rejected` pattern that *does* exist is for the **articles** content pipeline, not products — `20260817_intelligence_engine.sql`.)
- **Amazon** is manual (SiteStripe links in `gifts` / article blocks); not synced; no PA-API (gated until 10 sales).

### 1.7 Affiliate links & click tracking
- Two link paths:
  - **Results page** ([src/app/results/[sessionId]/page.tsx:175-183](../src/app/results/%5BsessionId%5D/page.tsx)) links **directly** to `gift.affiliate_url` / `product.affiliate_link` (new tab, `rel="sponsored nofollow"` for products).
  - **Redirect route** [src/app/go/[slug]/route.ts](../src/app/go/%5Bslug%5D/route.ts) — looks up a **gift by slug** and 302s to `destination_url`. Used by emails/blog, **but the results page bypasses it.** It only works for `gifts` (not `products`).
- **No click tracking whatsoever.** `gift_suggestions.clicked_at` exists (`initial_schema.sql:79`) but is **never written** anywhere in the codebase. Outbound links do not record who clicked what, and **the quiz path is not encoded** into any network's tracking parameter (no Amazon subtag, CJ SID, Awin `clickref`, or Rakuten `u1`). The "learning loop" does not exist.
- No post-occasion "Did they love it?" feedback mechanism exists.

### 1.8 Results page & refinement
- [src/app/results/[sessionId]/page.tsx](../src/app/results/%5BsessionId%5D/page.tsx): renders the 3 picks (gift or product, normalized), the AI "why" note, price, Buy button, and **Save to profile** (logged-in → `saveGiftToProfile`; logged-out → login redirect). **Share** buttons exist (`ShareButtons`). A KindlyBox digital-extra callout is appended when `EXTRAS_ENABLED` (`suggestDigitalExtra`, rules-based, no AI). Affiliate disclosure is a small centered footer line.
- **No refinement controls.** There are **no** "Cheaper / More unique / Arrives sooner / Experience instead" buttons and **no per-pick "Not quite" swap.** Results are static once generated.

### 1.9 Saved profiles, occasions, reminders
- **Occasions + reminders exist.** `occasions` and `reminders` tables (`initial_schema.sql`), created from the dashboard ([src/app/dashboard/occasions/actions.ts](../src/app/dashboard/occasions/actions.ts) inserts future-dated reminders). Reminder emails sent by [src/app/api/reminders/process/route.ts](../src/app/api/reminders/process/route.ts), which **pre-fills the quiz** via URL params from the occasion.
- **"Save to profile"** writes to `purchases` (via `results/.../actions.ts`).
- **No reusable recipient profiles** that let you "skip to results," avoid repeat gifts, or carry interest/avoid data between quizzes. `occasions.recipient_*` are free-text fields, not structured recipient records tied to quiz answers or gift history.

### 1.10 Schema summary (public schema)
| Table | Purpose | RLS |
|---|---|---|
| `profiles` | user settings, timezone, reminder_days | owner-scoped ✅ |
| `occasions` | saved events | owner-scoped ✅ |
| `reminders` | reminder queue | owner-scoped ✅ |
| `gifts` | curated catalogue (+ books, Amazon manual) | public read of `active` ✅; writes service-role |
| `products` | network feeds (Awin/CJ/Rakuten) | **service-role only** (no public policy) ✅ |
| `quiz_sessions` | answers + captured email | owner read; writes service-role ✅ |
| `gift_suggestions` | the 3 picks per session | owner-via-session read; writes service-role ✅ |
| `purchases` | saved/ordered gifts | owner-scoped ✅ |
| `affiliate_sync_runs` | sync observability | service-role only ✅ |
| + orders/articles/intelligence tables | checkout & content pipeline | RLS present (later migrations) |

RLS was **re-secured** in `20260823_rls_restore.sql` after a period where the anon key could read all sessions/profiles and delete gifts. Current policies look correct. Defaults: `profiles.timezone='Europe/London'`, `default_currency='GBP'` — stale for a US-focused site.

---

## 2. Gap Analysis vs. target vision

Legend: ✅ exists · 🟡 partial · ❌ missing

### Target item 1 — Rich tagged catalog (relationship, age, occasion, style, gift type, experience level, avoid flags, price, shipping, 3-level interest tree)
**🟡 Partial.** `gifts`/`products` carry `tags/occasions/recipients` (text[]), price, gender. **Missing:** gift *style* (practical/sentimental/luxe/quirky/experience), gift *type* (physical/experience/consumable/personalized/digital), *experience level*, *avoid flags*, *shipping speed*, and any **hierarchical** interest tree. Tags are flat arrays with no weights and no synonyms.

### Target item 2 — Branching questions (5–8 adaptive taps)
**❌ Missing.** The flow is a fixed 7-step linear form (`QuizFlow.tsx`). No conditional next-question logic, no skipping.

### Target item 3 — Better questions (life-based, picture choices, "avoid" options)
**🟡 Partial.** Choices have icons (not photos). Questions are **product-category** based, not life-based. There are **no "avoid"/dealbreaker options** (no alcohol, minimalist, "has everything", etc.).

### Target item 4 — One optional free-text, AI→existing tags only
**🟡 Partial.** The free-text box exists (`QuizFlow.tsx:322-334`), but it is **keyword-matched, not AI-interpreted into tags** (`recommend.ts`). Gemini is only used for the "why" note.

### Target item 5 — Two-stage recommendation (hard filters → weighted scoring → diverse final 3)
**🟡 Partial.** Hard filters (budget/gender/age/sympathy) + weighted scoring exist in `recommend.ts`, with more points for exact interest matches. **Missing:** deeper-match weighting for a *hierarchy* (no hierarchy exists), occasion/style/rating signals beyond basics, delivery-deadline filtering, avoid-flag filtering, and the **deliberate diversity** of the final 3 (practical/sentimental/experience).

### Target item 6 — "Why this fits" per pick
**✅ Exists.** `personalize.ts` + `gift_suggestions.personalized_reason`, tied to answers. The strongest-built feature.

### Target item 7 — Results refinement (Cheaper / More unique / Arrives sooner / Experience instead; "Not quite" swap; save & share)
**🟡 Partial.** Save ✅ and Share ✅ exist. **All refinement buttons and the per-pick "Not quite" swap are missing.** Results are static.

### Target item 8 — Learning loop (tag clicks with quiz path per network; post-occasion feedback)
**❌ Missing.** No click tracking (`clicked_at` unused), no per-network tracking params carrying the quiz path, no feedback capture. Only a session-level `match_score` is stored.

### Target item 9 — Saved recipient profiles (skip to results, avoid repeats, power reminders)
**🟡 Partial.** Occasions + reminders + saved purchases exist and reminders pre-fill the quiz. **Missing:** structured, reusable recipient profiles that store interests/avoids and drive "skip to results" + repeat-avoidance.

### Hybrid product model (selective staging imports, AI-suggested tags from an approved list with human approval, scheduled price/stock/image-only resync, Amazon manual by ASIN, no Amazon price unless from API)
**🟡 Partial.**
- Selective imports: 🟡 feeds are imported and auto-tagged, but **not into a staging table** and **not with per-merchant selectivity beyond blocklists/profiles**.
- AI-suggested tags from approved list + human approval: ❌ tagging is **rule/keyword-based**, not AI, and there is **no approval gate** (no `status` column).
- Scheduled price/stock/image-only resync: 🟡 the nightly sync **re-tags every run** (it does not preserve human tags — it overwrites from the normalizer), so a "don't touch tags" resync does not exist.
- Out-of-stock hidden: 🟡 `in_stock`/`active` exist and unseen rows are deactivated; verify the candidate query actually excludes `in_stock=false` (today it filters `active=true` + non-null image only — see Risk R5).
- Amazon manual by ASIN: ✅ (SiteStripe). No Amazon price from API: 🟡 — **no PA-API**, but manually-entered Amazon prices are displayed (see Risk R2).

---

## 3. Risks & problems (ranked by severity)

**R1 — No approval gate on auto-tagged feed products going live (Medium-High / data quality).**
Synced products are tagged by keyword rules and become quiz-eligible immediately. The codebase history shows repeated tag-quality problems (garbage products under wrong tags, an anti-vax tee nearly shipped into a "Mom" guide). Without a `status=staged→approved` gate, a bad feed row can surface in results the next morning. Also: `retag-products.ts` / nightly normalize **overwrite tags in place**, so any manual correction is lost on the next sync.

**R2 — Amazon price display may violate the Associates Operating Agreement (Medium / compliance).**
Amazon forbids displaying a price unless pulled live from their Product Advertising API. Amazon items are added manually with a hand-entered price, and prices are rendered on article product cards (and would render in quiz results if an Amazon item were in `gifts`). Confirm no manually-entered Amazon price is shown; if any are, remove the price or show "See price on Amazon." (Non-Amazon feed prices from Awin/CJ/Rakuten are fine.)

**R3 — No click tracking = no attribution and no learning loop (Medium / growth).**
`clicked_at` is never written and the quiz path is not encoded into network subtags. You cannot tell which quiz answers drive clicks/sales, cannot do the planned learning loop, and lose per-path conversion insight. (Not a security issue — just blind.)

**R4 — `getRecommendations` loads the entire `gifts` table every quiz (Low-Medium / performance).**
`submit/route.ts` does `from("gifts").select("*").eq("active", true)` with no limit, then scores in JS. Fine at current catalogue size; will degrade as `gifts` grows (books are being bulk-added). `products` is already pre-filtered in SQL; `gifts` is not.

**R5 — Out-of-stock products can still be recommended (Low-Medium / UX+compliance).**
`loadProductCandidates` filters `active=true` and `image_url not null` but **does not filter `in_stock=true`** (`candidates.ts:60`). A product in the feed but out of stock can be suggested, sending buyers to a dead/again-unavailable listing.

**R6 — Synchronous Gemini + Resend calls on the submit path (Low / performance+reliability).**
The quiz submit awaits 3 Gemini calls and an email send before responding. Both fail soft, but they add latency to the visitor's "Finding gifts…" wait and couple the response to third-party uptime. Consider generating the "why" notes and sending email after the session row is created / in the background.

**R7 — Default timezone/currency are UK (`Europe/London`/`GBP`) on a US site (Low / correctness).**
`profiles` defaults (`initial_schema.sql:11-12`) will mis-schedule reminders and mislabel currency for US users.

**R8 — Build ignores type & lint errors; images allow any host (Low / hygiene).**
`ignoreBuildErrors`/`ignoreDuringBuilds` and `remotePatterns: '**'` mean regressions ship silently and any remote image URL is trusted. Acceptable for velocity, worth revisiting.

**No critical security holes found** in the quiz/results path: service-role clients are only used in server components/route handlers and server actions (not shipped to the browser), RLS is restored and owner-scoped, results rely on unguessable session UUIDs, and cron routes check `CRON_SECRET` in production.

---

## 4. Implementation order

> **Superseded by [docs/quiz-decisions.md](quiz-decisions.md).** The owner's decisions file replaces this section's original phase order and the Phase 0 tag-system recommendation. Where the two disagree, the decisions file wins. The 8-step order below mirrors `quiz-decisions.md` §1; the tag design lives in that file's §2 and the branching question graph in its §4. Work one step at a time, each starting in plan mode and waiting for owner approval before code is written.

| Step | Work | Maps to (old) | Key notes |
|---|---|---|---|
| **1** | **Quick wins + trusted-merchant safety gate** | R5, R2, R7 + temp R1 | Fix **R5** (filter `in_stock=true` in candidates). Fix **R2** (stop displaying manually-entered Amazon prices; show "See price on Amazon"). Fix **R7** (US defaults for new profiles: `America/Chicago`, `USD`). Temp **R1** safety: only products from a trusted-merchant allowlist are quiz-eligible until staging exists. |
| **2** | **Click tracking + network subtags** | old Phase 4 (minus feedback email) | Route all outbound clicks (gifts + products) through a tracking redirect; write `clicked_at` + session + pick; append quiz path to Amazon tag / CJ SID / Awin `clickref` / Rakuten `u1`. Baseline data before changing the quiz. |
| **3** | **Tag taxonomy + staging/approval** | old Phase 0 | Use the tag design in decisions §2 (`tags` table as source of truth, `ltree` hierarchy, `text[]` on products/gifts, `tag_synonyms`, review queue). Nightly sync updates price/stock/image only — never overwrites approved tags. |
| **4** | **AI tagging + free-text interpretation** | old Phases 1 + 3 merged | One shared Gemini capability mapping text → approved tags only; used for feed tagging and the quiz free-text answer. Keyword matching stays as fallback. |
| **5** | **Two-stage recommender + diversity** | old Phase 2 | Stage A hard filters → Stage B weighted scoring → adaptive diversity (decisions §3.3). Also fix **R4** (pre-filter `gifts` in SQL). |
| **6** | **Branching quiz** | old Phase 5 | Decision-graph questions per decisions §4. Ship behind a **feature flag** so old/new quizzes can be compared and the new one disabled instantly. |
| **7** | **Results refinement buttons** | old Phase 6 (part) | Cheaper / More unique / Experience instead / Last-minute ideas, plus per-pick "Not quite" swap. |
| **8** | **Recipient profiles + post-occasion feedback** | old Phase 6 (part) + new | New `recipients` table (occasions link via `recipient_id`); "Did they love it?" email + capture table. |

**Holiday caution (decisions §1):** avoid deploying risky quiz changes between mid-November and December 31 unless behind a feature flag.

**Engineering rules in force (decisions §6):** plan-mode-first per step; stay within the current step's scope; run `tsc --noEmit` + tests before every commit; DB changes only via new migration files tested on dev Supabase (never prod first); secrets stay in env; after each step, summarize + explain testing + mark the step complete here.

### Step 1 — ✅ Complete (2026-10-03, branch `quiz-upgrade`)
- **R5 + R1 gate** (`candidates.ts`, new `trusted-merchants.ts`): quiz product candidates now require `in_stock=true` AND a merchant on the 9-merchant allowlist. Verified live: 0 untrusted merchants leak, 1 OOS row excluded.
- **Keyword blocklist** (new `blocklist.ts`): feed-product titles matching political/offensive/medical-claim/trademark terms are dropped from quiz candidates. Tuned to avoid false positives (bare `treats`/`heal`/`cure`/`miracle` removed so pet treats and "Hope Heals" bouquets pass). Live: blocks the political hoodies, clears the bouquet.
- **R2 Amazon price leaks** (new `amazon-display.ts`): hand-entered Amazon prices no longer shown anywhere — results page, results email (`GiftSuggestions.tsx`), quiz-submit API response, and blog article cards all render "See price on Amazon". Verified clean: Gemini prompt, reminder email, blog JSON-LD, results JSON-LD. DB prices kept for internal budget filtering only.
- **R7** (migration `20261003_us_profile_defaults.sql`): new-profile defaults set to `America/Chicago` + `USD`. **Not yet applied** — owner to run on dev then prod.
- **Testing:** Vitest added (`npm test`) — 15 unit tests across the 3 new helpers, all passing; `tsc --noEmit` introduces no new errors in Step 1 files (pre-existing project errors untouched).
- **Deferred:** the R7 migration must be applied to Supabase; nothing pushed/deployed.

### Step 2 — ✅ Complete (2026-10-03, branch `quiz-upgrade`)
- **Tracking redirect** (new `src/app/go/s/[id]/route.ts`): quiz results "Buy" clicks now route through `/go/s/<suggestionId>`, which resolves the pick's destination, appends the network subtag, logs the click, and 302s out. Results page Buy buttons rerouted ([results page](src/app/results/[sessionId]/page.tsx)); feed products + curated gifts both covered. The email links to the results page (not affiliate), so no email change.
- **Network subtags** (new `src/lib/affiliate/tracking.ts`): appends `ascsubtag` (Amazon), `clickref` (Awin), `sid` (CJ), `u1` (Rakuten); Bookshop/other unchanged. Subtag value `kb-<suggestionId>` maps back to session + pick + answers.
- **Amazon attribution fix:** Amazon gift links were shipping **untagged** (no commission). The redirect now injects `tag=` (from new `AMAZON_ASSOCIATE_TAG` env, fallback `kindlybox0c-20`) when missing. Verified on live data: tag injected + ascsubtag added.
- **Click log** (migration `20261003_affiliate_clicks.sql`): new service-only `affiliate_clicks` table (session, suggestion, source, ids, network, subtag, destination, time); also sets `gift_suggestions.clicked_at` on first click. Logging is fail-soft.
- **Testing:** 9 new tracking unit tests (24 total, all pass); `tsc --noEmit` no new errors; live read-only check confirmed correct param appending per network.
- **Owner actions:** apply `affiliate_clicks` migration (dev→prod); set `AMAZON_ASSOCIATE_TAG=kindlybox0c-20` in `.env.local` + Vercel. (Still nothing pushed/deployed.)

### Step 3a — ✅ on dev + prod (2026-10-05, branch `step-3a`)
- **Tag taxonomy data layer** (migration `20261005_tag_taxonomy.sql`, `scripts/seed-tags.ts`): new `tags` table (Postgres `ltree` hierarchy) + `tag_synonyms`, seeded with **129 tags** across 8 dimensions (interest tree of 14 roots + 65 children; recipient, life_stage, occasion, style, gift_type, experience_level, avoid_flag) and **73 synonyms**. `label` matches the exact strings already in `gifts.tags`/`products.tags`, so no catalogue rewrite.
- **Dev-first:** `kindlybox-dev` set up and schema-mirrored; 3a applied + seeded + verified on dev. Nothing reads these tables yet (inert data layer), so zero risk to the app.
- **Promoted to prod** (migration + `seed-tags.ts --prod`); verified identical to dev (129 tags / 73 synonyms). Next: 3b (tag columns on products/gifts + combined view), then 3c (staging/approval).

### Step 3b — ✅ on dev + prod (2026-10-05, branch `step-3b`)
- **Catalogue tag columns + combined view** (migration `20261005_catalogue_view.sql`): added `style[]`, `gift_type[]`, `avoid_flags[]`, `experience_level`, `primary_interest` to **both** `products` and `gifts` (empty defaults; Step 4 fills them), with a static `experience_level` CHECK and GIN indexes on the product array columns. Created the `catalogue` **view** (`security_invoker = true`) unifying active gifts + active products for the Step 5 recommender.
- **Verified on dev:** union works via service role; the CHECK rejects bad values; and the anon key sees **only gifts** through the view (products RLS holds — no leak). Nothing reads the view yet.
- **Promoted to prod**; verified with real data (service role via `catalogue`: 64 gifts + 11,541 products; anon: 64 gifts + 0 products — no leak). Then 3c.

### Step 3c — ✅ on dev + prod + deployed (2026-10-07, branch `step-3c`)
- **Staging & approval workflow** (migration `20261006_product_status.sql`): `products.status` (staged/approved/rejected, default approved); `catalogue` view now exposes `status`.
- **Two-tier blocklist redesign** ([blocklist.ts](src/lib/affiliate/blocklist.ts)): `isHardBlocked` (slurs/explicit/hate/restricted/medical-claim → reject), `isReviewFlagged` (mild profanity/partisan/rec-drugs → stage), `isTrademarkBlocked` (reject only on untrusted merchants). Removed false positives (`xxx`, bare `treats`/`heals`/`cure`, bare `harris`). Added `Giftcards.com` to trusted merchants.
- **Stage-aware, tag-safe sync** (new [upsert-products.ts](src/lib/affiliate/upsert-products.ts)): `computeStatus` + partition new/existing; existing rows get volatile fields only (tags/status preserved). All three syncs refactored to use it.
- **Quiz gate** ([candidates.ts](src/lib/affiliate/candidates.ts)): now `status='approved'` + in_stock (retires Step 1's trusted-merchant filter); blocklist is merchant-aware (legit Gucci watches no longer excluded).
- **Admin review queue** ([products dashboard](src/app/dashboard/products/page.tsx) + `actions.ts`): status/merchant/category/price filters, per-card Approve/Reject, and bulk approve-all/reject-all for the filtered set.
- **Verified on dev:** tag-safe upsert (existing tags preserved, price updated), status computation, approved-only gate, view `status` column. 35 unit tests pass.
- **Prod:** migration applied; `restatus-existing-products.ts --prod` set 18 → staged, 0 rejected, 11,523 approved (quiz-eligible: 11,522). Code merged to master + deployed. Step 1's trusted-merchant quiz gate retired. **Step 3 complete.** ⚠ **Awin sync is failing (pre-existing, since ~Sep 18) — deferred until after the quiz upgrade; see memory `awin-sync-broken`.**

### Step 4a — ✅ on dev (2026-10-07, branch `step-4a`)
- **Free-text → approved tags** (new [ai-tags.ts](src/lib/ai-tags.ts)): `interpretFreeText(text)` maps a shopper's note to **existing** taxonomy labels only — a deterministic synonym/label layer + a Gemini pass (same fail-soft client as personalize), with hallucinations dropped and results capped. No migration (reads 3a's `tags`/`tag_synonyms`).
- **Wired into the quiz** ([submit route](src/app/api/quiz/submit/route.ts)): interpreted interests blend into the quiz interests (candidate selection + scoring); full interpretation stored on `quiz_sessions.answers.interpreted` for Step 5. `recommend.ts` `maxInterests` 3→5 so merged interests are scored. Fully fail-soft.
- **Verified on live vocabulary:** "espresso"→coffee/home & kitchen; "sourdough"→baking/cooking; "no alcohol"→avoid flag; "green thumb"→gardening/indoor plants; etc. 41 unit tests pass.
- **Deployed with 4b** (2026-10-08).

### Step 4b — ✅ on dev/prod-data (2026-10-08, branch `step-4b`, carries 4a)
- **Catalogue AI-tagging** ([ai-tags.ts](src/lib/ai-tags.ts) `tagItem` + `scripts/ai-tag-gifts.ts`, `scripts/ai-tag-products.ts`): maps an item to approved interests (incl. sub-interests), style, gift_type, avoid_flags, primary_interest. **All 64 gifts tagged on prod** (additive — existing tags kept); the 10 coffee items now carry `coffee`. Product tagging is a selective script (cost-controlled; not bulk-run).
- **Budget = ceiling, not band** (owner principle: relevance over price) — [recommend.ts](src/lib/recommend.ts) `withinBudget` + [candidates.ts](src/lib/affiliate/candidates.ts): cheaper relevant items are no longer hidden by a higher budget; `priceFit` kept as a soft in-band nudge.
- `ai-tags.ts` refactored to take the DB client as a param (no `@/` import), so scripts can reuse `tagItem`.
- **Verified:** the coffee quiz now returns coffee gear in the top 3 at every budget (was padding with hydroponics). 41 unit tests pass.
- **Deployed** (master `8fb6603`, ships 4a + 4b). **Step 4 complete.** Next: Step 5 (two-stage recommender + diversity + budget soft-preference polish).

### Step 5a — ✅ deployed (2026-10-10, master `5f674b7`, branch `step-5a`)
- **Two-stage pipeline + occasion weighting** ([recommend.ts](src/lib/recommend.ts)): Stage A hard filters now include an **avoid-flags** drop (a `no alcohol` shopper never sees a wine/alcohol gift; same for scent-sensitive etc.), acting on Step 4a's interpreted `avoid_flags`. Stage B adds **specific-occasion weighting**: for `baby shower / wedding / graduation / promotion-retirement`, an occasion-tag match scores `occasionSpecific` (≈42, above a lone interest's +34) and **gates** the qualified set, so occasion-appropriate items lead; generic occasions (birthday) still let interest drive.
- **Age-filter bug fixed:** a baby shower no longer excludes baby items because the recipient's age group is adult (`babyContext` skips the age filter).
- New fields `style`/`gift_type`/`avoid_flags`/`primary_interest` carried through [candidates.ts](src/lib/affiliate/candidates.ts) `toGift` + the submit route passes `avoidFlags`.
- **Verified:** coffee sim still coffee-first (87% OXO grinder, no regression); baby-shower sim now occasion-gated (dog license + pure-interest adult hoodies gone). 45 unit tests pass; tsc clean for 5a files. New `recommend.test.ts` covers occasion weighting + avoid-flags.
- **Verified on live data (sim):** the baby-shower complaint (anime hoodies + graduation keychain, a master-era result) is fixed — 5a gates to the 958 baby-shower products, so cross-occasion junk is gone. Reusable sim: `scripts/quiz-sim.ts`.
- **Known residual → 5b:** *within* the gated occasion pool, items tie on the occasion score, so ranking is arbitrary (a "Gamer Name Wood Sign" tagged `baby shower` can tie with the diaper cake / baby blanket). 5b must rank within the pool by relevance/quality/diversity so the best gifts surface. Separately, affiliate products with dead `productserve` images ("No image available") persist until the **Awin feed sync** (deferred) is fixed.

### Step 5b — ✅ deployed (2026-10-10, master `db1a3f8`, branch `step-5b`)
- **Adaptive result diversity** ([recommend.ts](src/lib/recommend.ts) `styleOf` + `pickDiverse`): within the *relevant* (near-top, within `DIVERSITY_WINDOW` of the best) qualified set, the trio now prefers one gift per distinct **feel** (practical / sentimental / treat / experience / fun) instead of three near-identical items. Degrades to plain top-by-score when the shortlist is stylistically uniform, so a focused "coffee" quiz still returns 3 coffee items. Dormant `giftFeel` plumbing (2-of-3 match + wildcard) is ready for the Step 6 question.
- **Style signal:** the `style` dimension is set on all 64 gifts but **0 of 22k products**, so `styleOf` uses the real tag when present and otherwise **derives** a bucket deterministically from `gift_type` + name/desc keywords (flowers→treat, monogram→sentimental, …). Auto-upgrades when the product re-tag runs.
- **Sympathy rule:** a `sympathy` occasion excludes `fun & quirky` items (and keeps its own condolence/memorial items, which celebratory occasions still drop).
- **Avoid-flag hardening:** `no alcohol` / `scent-sensitive` now also match on interest tag + keywords (`AVOID_SIGNALS`), so a wine chiller / candle can't slip through when its `avoid_flags` tag is missing (fixed a live sim showing "Huski Wine Chiller" for a no-alcohol shopper).
- **Verified (sim on live data):** baby-shower now returns 3 feels incl. a genuine treat (chocolate strawberries) not 3× wood signs; coffee unchanged (3 coffee items); no-alcohol no longer shows the wine chiller; sympathy shows no fun/quirky. 52 unit tests pass; tsc clean.
- **Known residual (tag quality, not 5b):** a few curated gifts are loosely tagged (a gaming chair / dumbbells carry `home & kitchen`), and the best baby item (diaper cake) still ties with a "Gamer Name Wood Sign" for the practical slot — both resolved by tag cleanup / the deferred product re-tag. Dead affiliate images still await the Awin fix.

### Tag-quality fix — ✅ gifts + deterministic cleanup (2026-10-11, branch `tag-quality`)
*Prerequisite for Steps 6-8: the recommender was correct but scoring dirty tags.*
- **`tagItem` extended** ([ai-tags.ts](src/lib/ai-tags.ts)) to emit `occasions` + `recipients` (+ stricter interest prompt, cap 4) so future re-tags can replace the keyword-normalizer data. `finalizeItemTags` validates both dimensions.
- **Gift cleanup (applied to prod)** via `scripts/retag-gifts.ts` (replace interests/style, **preserve** curated occasions/recipients): stripped Step 4b's additive magnets — `pets` off wind chimes/wine chiller, `home & kitchen` off dumbbells/flowers, `gaming` off a running watch, junk "books for mom". Gaming chair hand-fixed to `[gaming, pc gaming]`. **Result:** no-alcohol/home & kitchen quiz no longer surfaces the chair or dumbbells; coffee unchanged.
- **Product re-tag — NOT run (owner cost decision).** A dry run proved Gemini Flash won't drop `baby shower` from sport/gamer name signs even when told to, so the paid AI re-tag was low-ROI. Instead:
- **Deterministic baby-shower cleanup (applied to prod)** via `scripts/clean-baby-shower-tags.ts`: removed `baby shower` from **323** products with non-newborn themes (sport/gaming/adult-hobby titles) or adult apparel/jewelry lacking infant-sizing words. **Result:** baby-shower quiz returns a kids-clothing eGift card + nursery items, not dog licenses / adult hoodies / dirt-bike tees.
- **Still available if wanted:** the full/targeted AI re-tag (`scripts/ai-tag-products.ts`, resumable via the `20261010_product_ai_tagged_at` migration) — good for filling `style` catalogue-wide, but 5b derives `style` fine, so it's optional. Awin dead-image fix still deferred.

### Step 6 — branching quiz, split into 6a–6d (approved 2026-10-11)
6a foundation → 6b new quiz screens + switch (`QUIZ_V2_PERCENT`, `?quiz=v1|v2`) → 6c "Email me these picks" on results → 6d retire v1. Owner choices: optional him/her/either chip on S1 (not for mom/dad); email capture moves to results (v2 only); env-var switch, no migration. v1 stays only as a fallback until v2 is proven.

### Step 6a — ✅ on branch `step-6a` (2026-10-11) — no visitor-facing change
- **Question graph as data** ([graph.ts](src/lib/quiz-v2/graph.ts)): S1–S7 per decisions §4 — relationship + life stage + optional gender, occasion options that depend on S1 (anniversary/Valentine's for partner, graduation for child/teen/20s, Mother's/Father's Day for mom/dad), "free Saturday" (≤2), depth + "how into it" (depth options hidden below 10 products), gift feel, budget + avoids, free text. Sympathy skips S3–S4 and never offers "fun". `pruneState` drops answers invalidated by an earlier change.
- **Answer mapping** ([map.ts](src/lib/quiz-v2/map.ts)): v2 answers → existing `QuizAnswers` (recommender, candidates, personalize unchanged). Child → no alcohol + no intimate + no luxe; coworker → no intimate. **URL prefill normaliser** now understands reminder-email values v1 silently ignored (`partner`, `colleague`, `christmas`, `new baby`, `housewarming`) and still accepts v1 values.
- **Recommender** ([recommend.ts](src/lib/recommend.ts)): new optional `experienceLevel` ("has all the gear" → small boost for consumables/experiences/luxe), `excludeIntimate`, `excludeLuxe`; adult life-stage age ranges (`30s-40s`, `50s-60s`, `70+`). **Gift-feel fix:** a chosen feel now only applies within 20 points of the best score (a "treat for a coffee lover" was returning chocolates over coffee gear). **Dedupe fix:** "Name - variant" rows count as one gift (a sympathy trio showed the same bouquet twice). These two fixes are the only v1-visible changes (dedupe; v1 never sets a feel).
- **Sim** ([quiz-sim.ts](scripts/quiz-sim.ts)): 6 v2 scenarios through the real mapper + `--depth-counts`. 92 unit tests pass; tsc clean for touched files.
- **Known (catalogue, not quiz):** depth tags are rare on products — only gardening (468), gaming (44), coffee (11), audio (11) clear the 10+ bar, so S4 mostly hides until the deferred product re-tag runs. No products tagged fishing/hiking/camping/baking, so "fisherman dad" falls back to novelty apparel; sympathy has few fitting items.
- **Merged to master** (`c2fef59`).

### Step 6b — ✅ on branch `step-6b` (2026-10-12) — ships OFF (v1 for all visitors)
- **Switch** ([version.ts](src/lib/quiz-v2/version.ts), [quiz page](src/app/quiz/page.tsx)): `?quiz=v1|v2` override → `kb_quiz` cookie (90 days, written by `QuizVersionCookie`) → `QUIZ_V2_PERCENT` (unset/0 = everyone v1). Extra **emergency stop** `QUIZ_V2_OFF=1` forces v1 for everyone, ignoring cookies and URL (cookies would otherwise keep earlier v2 visitors on v2).
- **New quiz UI** ([QuizFlowV2.tsx](src/components/quiz/v2/QuizFlowV2.tsx)): renders the 6a graph; answers re-pruned on every change; Back follows visited screens; progress counts only visible screens. Keeps v1's email step until 6c.
- **Depth availability** ([depth-available.ts](src/lib/quiz-v2/depth-available.ts)): counts per depth tag, cached 24h, failure not cached and fails open. Live today: gardening, coffee, audio, gaming.
- **Submit** ([route](src/app/api/quiz/submit/route.ts)): v2 posts raw state; server validates (`parseV2State`) and maps (`toQuizAnswers`); shopper avoid chips merge with interpreted ones; gift feel / level / relationship rules reach the recommender. Session stores mapped answers top-level (results page unchanged) + `quizVersion: "v2"` + raw `v2`. v1 requests unchanged.
- **Verified:** 103 unit tests; tsc clean for touched files (one pre-existing error on the v1 prefill line in `quiz/page.tsx`); lint clean for new files. Local server (prod data, read-only): `/quiz` → v1; `?quiz=v2` → v2; cookie keeps v2; partner prefill shows gender + age chips. **Not yet done:** a full click-through + submit (prod writes a session and sends an email; dev DB is empty) — owner previews on prod via `?quiz=v2` after deploy.
- **Deployed** 2026-10-12 (`9e22b57`; first push was blocked by Vercel Hobby because commits carried a Co-Authored-By trailer — see GO-LIVE.md).

### Step 6b fixes — from the owner's phone test (2026-10-12, branch `step-6b-fixes`)
- **Mobile scroll:** each new screen opened scrolled down with its question above the fold (owner missed Anniversary/Valentine's, which were present). Now scrolls to the top on every step; picking Child scrolls to a prominent "How old are they?" with a "Pick their age to continue" hint. Verified in Edge at 390×844.
- **Pet supplies** (a dog joint supplement for a fit partner) only show when the shopper picked pets or mentioned an animal.
- **Young children** no longer get adult tees/hoodies; kid-sizing is read from the **title** (Printerval descriptions say "for kids" on adult hoodies). Also improves v1.
- **Email:** Resend shows all three v2 emails delivered (likely Spam/Promotions); one v1 run bounced on a "gmail.col" typo → add a typo check in 6c.
- **Deployed** 2026-10-12 (`2e9ec79`), re-verified on the live site in Edge at phone size.
- **Still open (catalogue):** cookie banner covers Continue on phones until dismissed (site-wide component); a toddler "who loves animals" gets pet-store items because the catalogue has no kids' animal toys/books.

---

## 5. Open questions for you

1. **Tag system:** Are you willing to move to a relational tag model (`tags` + `product_tags` with weights, possibly `ltree` for the interest tree), or should we keep `text[]` columns + a validated vocabulary and layer hierarchy/synonyms on top? (Affects Phase 0 heavily.)
2. **Approval workload:** With feeds this large, do you want to approve **every** product, or auto-approve trusted merchants and only stage new/low-confidence ones?
3. **Scoring philosophy:** When you say the final 3 should be "diverse," what's the default mix — always practical + sentimental + experience/wildcard, or adaptive to the occasion?
4. **Delivery deadlines:** Do we have (or can we derive) reliable **shipping-speed** data per source? Amazon none via API yet; Awin/CJ/Rakuten feeds vary. Without it, "Arrives sooner" can't be a hard filter.
5. **Amazon prices:** Do you currently display any **manually-entered** Amazon price anywhere (articles or quiz)? If so, confirm we should strip it until PA-API is available (post-10-sales).
6. **AI budget/model:** Keep Gemini `2.5-flash` for both tagging and free-text interpretation, or standardize on one model? Expected quiz volume (for cost/rate-limit planning)?
7. **Recipient profiles vs. occasions:** Should recipient profiles be a new first-class table, or an extension of the existing `occasions.recipient_*` fields?
8. **Avoid flags:** What's the initial list you want (no alcohol, minimalist, has-everything, scent-free, no-pork/kosher/halal, etc.)?
9. **Antigravity coexistence:** Several target areas (results page, recommend, quiz) overlap with the other AI tool's territory. Which files should Claude Code own for this work so we don't collide?

---

*Awaiting your review before any implementation. Nothing in the project was modified to produce this report except this file.*

### Step 6c — ✅ on branch `step-6c` (2026-10-13) — "Email me these picks"
- **v2 has no email screen:** the quiz ends at "Tell us one thing about them" → results. Logged-in shoppers are still emailed at submit.
- **Results page** ([EmailPicksForm](src/app/results/[sessionId]/EmailPicksForm.tsx), `emailMyPicks` in [actions.ts](src/app/results/[sessionId]/actions.ts)): shown when the session has no captured email. **One email per session** — the address is claimed with a conditional update (only while `email_captured` is empty), so a shared results link can't be used to spam; the claim is released if Resend fails so the shopper can retry.
- **Shared sender** ([quiz-email.ts](src/lib/quiz-email.ts)): `sendResultsEmail` (moved from the submit route, same behaviour), `loadSessionPicks`, and `normalizeSuggestion` / `SUGGESTION_SELECT` now shared with the results page.
- **Typo check** ([email-typo.ts](src/lib/email-typo.ts)): "Did you mean x@gmail.com?" one-tap fix (gmail.col/.con, gmial, hotmial, yahooo, outlok…), on the results form **and** v1's email step. Never blocks.
- **Verified:** 109 unit tests; tsc clean for touched files; Edge at phone size — v2 run lands on results with no email screen, form shows, `test@gmail.col` → suggestion → fixed. **Not yet:** a real send (needs owner OK; done after deploy).
- **Deployed** 2026-10-13 (`d9c6a58`).

### Step 6c fixes — from the owner's test (2026-10-13, branch `step-6c-fixes`)
- **Typo still sent:** the owner's `@gmail.col` went out and bounced (Resend log). The hint did render (verified live in Edge) but was easy to miss. Now pressing "Email me these picks" with a known typo **stops and asks** ("Yes, send to …@gmail.com" / "No, keep …"), and the server action refuses a known typo unless explicitly confirmed. Verified locally in Edge: no request sent until a choice is made.
- **Email buy buttons went to the results page** (by design since Step 2). Now non-Amazon picks link **straight to the shop** via the tracked redirect `/go/s/<suggestionId>` (click logged + network subtag), button "Buy this gift →". **Amazon picks still open the results page** — Amazon's Associates Operating Agreement forbids affiliate links in emails. Logic in [email-buy-link.ts](src/lib/email-buy-link.ts); submit route now saves suggestion ids before emailing.
- **Owner decision (2026-10-13): keep Amazon product photos in the results email.** Flagged risk: Amazon's IP License limits displaying Program Content (incl. product images) to "your Site". The email's Amazon picks keep linking to the results page (not straight to Amazon) — Amazon's email-link permission requires opt-in and its wording ("…direct messaging from your social media Sites") is ambiguous.

### Post-rollout leftovers (2026-10-13, branch `leftovers`)
- **v2 at 100%** since 2026-10-13 (`QUIZ_V2_PERCENT=100`, a Vercel *Shared* team variable). 6d (remove v1) planned ~2026-10-27, before the mid-Nov freeze.
- **Cookie notice no longer blocks Continue on phones:** extra bottom space on the quiz page so the button scrolls clear of the fixed site-wide notice (CookieNotice itself untouched). Verified in Edge at 390×844: Continue tappable on 3 screens with the notice up.
- **Email greeting** now uses the shopper's own first name (or none), not the gift recipient's ("…are here, Mona"). The "why we picked this" notes still use the recipient's name.
- **Greeting rule (owner, 2026-10-14):** the email greets the shopper's own first name if given, otherwise the gift recipient's name, otherwise no name — at submit (logged-in) and from "Email me these picks".
- **Checked owner report "email links went to Amazon":** the 04:06 UTC email's three buttons all pointed to the results page (all three picks were Amazon gifts). The three Amazon clicks in `affiliate_clicks` (04:04:54–04:05:30) were made from the results page *before* the email was sent — website links, which Amazon allows.

### Affiliate sync fixed (2026-10-14)
- **Root cause:** the nightly cron never ran in production — `CRON_SECRET` and **all network credentials** (`AWIN_*`, `CJ_*`, `RAKUTEN_*`) existed only in local `.env.local`, never on Vercel. Every successful run in the log had been triggered from a dev machine. The sync code itself was fine (dev runs: Awin ~15 s, CJ 23 s, Rakuten 13 s).
- **Fixes:** owner added `CRON_SECRET` + the 8 network keys as Vercel *project* variables; code (`sync-fix`) logs failures to `affiliate_sync_runs` (status "error"), flags a missing `CRON_SECRET`, gives the dashboard sync button `maxDuration=300`, and shows "Last sync" per network on the Products dashboard (red when failed/overdue). GO-LIVE.md env list updated.
- **First prod sync** 14:41 UTC: Awin 12,381 active (was 11,140), 11,730 quiz-eligible, **548 new awaiting review**; CJ 36; Rakuten 357. Quiz sims sensible. Next: confirm the 06:00 UTC nightly run on 2026-10-15.
- Small follow-up noted: colour variants ("Rainbow Blue/Pink Baby Blanket") can both appear in one trio.
- **Variant dedupe tightened (2026-10-14):** `variantKey` in [recommend.ts](src/lib/recommend.ts) also ignores colour/size words, so "Rainbow Blue/Pink Baby Blanket" count as one gift (florist " - " variants were already merged). Baby-shower sim now: one blanket + basket + towels. Sympathy picks changed after the sync for catalogue reasons (fewer active friend/sympathy-tagged items: 189 vs 352 candidates) — verified identical with and without this change. Sympathy stock remains a catalogue gap.

### Step 7a — ✅ on branch `step-7a` (2026-10-14) — refinement buttons
- **Shared pipeline** ([quiz-run.ts](src/lib/quiz-run.ts) `runRecommendation`): catalogue → recommend → save session → "why" notes → save picks; the submit route and refinements both use it (submit behaviour unchanged). `answersFromSession` rebuilds the recommender's answers from a stored session (v2 re-mapped, interpreted tags re-blended).
- **Buttons** ([RefineBar](src/app/results/[sessionId]/RefineBar.tsx), `refineResults` in [actions.ts](src/app/results/[sessionId]/actions.ts)): Cheaper / More unique / An experience instead / Last-minute ideas. Each opens a **new session** (`answers.refinedFrom/refinement/refinementDepth/shown`) with a "Cheaper picks · ← previous picks" banner; never repeats a gift (or colour/size/boy-girl variant) already shown; chain capped at 10; "nothing new" shows a note instead of an empty page.
- **Recommender** options: `excludeIds/excludeNames`, `priceCeiling`, `refinement` (unique = practical −20; experience/last-minute = no-ship filter on TITLE + type tags), `strict` (no unrelated fallback; needs a real interest TAG). Cheaper = one budget band down + below the priciest current pick. Gift cards/subscriptions pulled into candidates for the no-ship buttons.
- **Verified:** 125 unit tests; tsc/lint clean for touched files; `quiz-sim --refine` on coffee-mom / teen-gamer / baby-shower; Edge 390×844 locally: buttons show, Cheaper → new page + banner + email form, Back returns, Last-minute → gift cards.
- **Known limits (catalogue):** gift cards carry only a "gift cards" tag, so their relevance is loose (coffee mom gets restaurant/HelloFresh cards; no coffee-shop cards in stock) — cheap fix: AI-tag the ~357 gift cards. Only 1 curated true experience. Found a drug-joke hoodie ("Fukitol … 500mg") approved in the catalogue → candidate for the blocklist.
- **Deployed** 2026-10-14 (`e8adedb`).

### Step 7b — ✅ on branch `step-7b` (2026-10-14) — "Not quite" swap
- Each gift card has **"Not quite — swap this one"** ([SwapButton](src/app/results/[sessionId]/SwapButton.tsx), `swapPick` action, `swapOnePick` in [quiz-run.ts](src/lib/quiz-run.ts)). Keeps the other picks, replaces that one with the best gift not yet shown in the chain (strict match first, then best remaining), saves a new session (`refinement: "swap"`, banner "Swapped one gift · ← previous picks"); only the new pick gets a fresh "why" note. Shares the 10-deep cap; a dead end shows "couldn't find another gift to swap in".
- **Verified:** Edge 390×844 locally — teen-gamer run, swapped #2 (a second headphone stand) → MAONO gaming mic; #1 and #3 kept; banner shown. 125 tests; tsc/lint clean for touched files. **Step 7 complete** once deployed.

### Amazon importer v2 (2026-10-15, branch `amazon-importer-v2`)
- **Quiz-aligned form** ([AmazonImporter](src/app/dashboard/amazon-gifts/AmazonImporter.tsx), [actions](src/app/dashboard/amazon-gifts/actions.ts), helpers in [amazon-assist.ts](src/lib/amazon-assist.ts)): choices come from the live `tags` table — 14 broad interests with their 65 sub-hobbies, all 14 occasions (adds holidays / thank you / sympathy / just because), gift feel, gift type, avoid flags. A sub-hobby also saves its broad interest. Saves style / gift_type / avoid_flags / primary_interest (no migration). `gift-vocab.ts` and `ai-tags.ts` untouched (owner choice).
- **One paste** ([amazon-paste.ts](src/lib/affiliate/amazon-paste.ts)): ASIN, URL, or SiteStripe Image HTML → ASIN + official image link. **Suggest with AI**: tags + shopper-words blurb + gender; name rules for avoid flags.
- **Where the quiz needs gifts** panel + **Needs attention** list with a conservative "Fill missing tags with AI".
- **Live findings:** fishing/hiking/camping/baking 0 gifts; holidays / just because / sympathy / thank you 0; 4 Amazon gifts with placeholder images.
- **Verified:** 133 tests; tsc/lint clean; AI suggestions sensible; panels computed on live data. Owner checks the admin page after deploy.

### Gift together — group gifting, option 1 (2026-10-15, branch `group-gift`)
- **No money handled by KindlyBox.** Results page → **Gift together** → `/together/new` (organiser name, note, Venmo / PayPal.me / Cash App) → shareable `/together/<id>`. Friends join by name (no login), vote on the picks; organiser chooses the gift and types the total (never pre-filled for Amazon — Associates price rule); page shows the per-person split (rounded up to the cent) and pay-the-organiser links (PayPal / Cash App pre-fill the amount). Only the organiser sees **Buy the gift** (tracked `/go/s/<id>`).
- **Identity:** httpOnly cookies scoped to `/together` — organiser manage key + member id; private `?k=<key>` organiser link for other devices (never put in the creator's address bar). Caps: 50 members, 20 groups per session. Helpers + tests in [group-gift.ts](src/lib/group-gift.ts); actions in [together/actions.ts](src/app/together/actions.ts).
- **Migration** `20261015_group_gifts.sql` (service-role only, RLS on, no policies) — applied to prod by the owner 2026-10-15.
- **Gotcha found in testing:** Next 14 cached the Supabase reads on the group page despite `dynamic = "force-dynamic"` (new members didn't appear); fixed with `unstable_noStore()`. Watch for this on any page whose data changes between requests.
- **Verified:** Edge 390×844 locally against prod data — organiser + 2 friends, invalid-handle error, votes/tallies, $90 ÷ 3 = $30.00, friends see no organiser controls; test rows deleted. 142 tests; build passes.

### Gift together — Dashboard → Group Gifts (2026-10-17, branch `group-gift-dashboard`)
- **Groups linked to accounts** (migration `20261017_group_gift_owner.sql`, applied to prod by the owner): `organiser_user_id`, `organiser_email`, `link_emails_sent`. Set at creation when signed in; groups started signed out are claimed the first time the organiser's browser opens the group or `/dashboard/group-gifts` while signed in (`claimBrowserGroups` in [viewer.ts](src/app/together/viewer.ts)). Signed-in organiser gets full controls on any device (page hands their browser the key).
- **Dashboard → Group Gifts** ([page](src/app/dashboard/group-gifts/page.tsx)): who it's for, occasion, date, people in, Voting / Gift chosen, Open group.
- **Signed-out organisers:** "Don't lose your group" box — sign in / create account, **Email me my organiser link** (Resend, max 5 per group, [group-gift-email.ts](src/lib/group-gift-email.ts)), or copy the private link.
- **Results page** shows **Open your group** instead of creating a duplicate. Organiser cookies moved to path `/` (old `/together` cookies still work on group pages).
- **PayPal fix (same day, shipped):** the PayPal box accepts email, paypal.me/x with or without https/www, paypal.com/paypalme/x; email shown with Copy (no pay link); app names like "Zelle" refused.
- **Verified:** Edge 390×844 against prod with a temporary account (deleted after): signed-out create → save box → email sent (Resend sandbox) → results "Open your group" → sign in → dashboard lists it; fresh device sign-in → dashboard → full organiser controls, vote, choose + $60 total, Buy visible; stranger with invite link has no organiser controls. 144 tests; build passes.

### Step 6d — ✅ old quiz (v1) retired (2026-10-20, branch `step-6d`)
- **The branching quiz is the only quiz.** Removed `QuizFlow.tsx` (v1), the version switch (`quiz-v2/version.ts` + test, `QuizVersionCookie`, `?quiz=v1|v2`, `kb_quiz` cookie). `QUIZ_V2_PERCENT` / `QUIZ_V2_OFF` are no longer read — safe to delete on Vercel (Shared tab).
- **Submit route** accepts only the v2 payload; anything else gets 400 "This quiz page is out of date — please refresh". Signed-out shoppers' email is captured only via "Email me these picks"; signed-in shoppers still get their picks emailed at submit.
- **Kept working:** old-style links (`/quiz?recipient=dad&occasion=birthday&interests=gardening`) prefill the quiz via `prefillFromParams`; results pages for old v1 sessions still render (checked two from 2026-10-10/11).
- **Verified:** Edge 390×844 locally against prod — prefilled link → 7 screens → results; `?quiz=v1` shows the new quiz; old-style POST → 400 with the refresh message; test session deleted. 142 tests (6 switch tests removed with the switch); build passes. **Step 6 complete.**

### Printerval hidden from all quizzes (2026-10-20, branch `hide-printerval`)
- **Why (owner decision):** an emailed Printerval pick 404'd on printerval.com although the Awin feed still listed it in stock that morning; anime hoodies were auto-tagged "outdoor/ adventure"; 5 of 51 recent sessions showed 2+ near-identical Printerval shirts. Its site blocks automated checks, so dead links can't be detected from our side.
- **How:** new `everywhere: true` option in [merchant-exclusions.ts](src/lib/affiliate/merchant-exclusions.ts); hidden merchants are excluded in the candidate SQL (not only in JS) so Printerval's 2,482 fashion rows can't fill the per-query limits. Covers first picks, refinements and swap (all go through `loadProductCandidates`). Products stay in the DB / Products dashboard. Eligible pool 12,168 → 9,686.
- **Verified:** 4 sample quizzes (incl. the owner's "SAM" test) — no Printerval, 3 picks each; test sessions deleted. 143 tests; build passes.
- **Still open:** same-shop doubles (Flowers Fast ×2, PawFurEver ×2 in samples) → proposed "one gift per shop" rule; fashion now has few feed products.

### One gift per shop (2026-10-20, branch `one-per-shop`)
- **Owner rule:** results never show two gifts from the same shop. Feed products carry `merchant` (from `merchant_name`); `pickDiverse` keeps each shop's best match (pool is best-first). Curated gifts have no shop and are exempt (each hand-picked). The "Not quite" swap passes `excludeMerchants` = the kept picks' shops. `SUGGESTION_SELECT` now includes `products.merchant_name`.
- **Before:** 15 of 51 sessions (14 days) showed 2+ picks from one shop (Flowers Fast, Giftcards.com, Printerval, PawFurEver).
- **Verified:** re-ran the 42 non-refinement sessions from the last 14 days against live data — 0 same-shop doubles, all 42 still get 3 gifts. 146 tests (3 new); build passes.

### Gift cards AI-tagged (2026-10-26, branch `gift-card-tags`)
- **Data (applied to prod):** [ai-tag-gift-cards.ts](scripts/ai-tag-gift-cards.ts) tagged all 367 active gift cards (362 Giftcards.com + 5 PawFurEver) from the brand name (feed descriptions are boilerplate that leaked "coffee"/"dinner"). Keeps the feed tags `gift cards`/`travel`; ≤2 interests; gift-card rules in the prompt via a new optional `hint` on `tagItem`: restaurants/fast food/delivery get **no** cooking/home & kitchen tags (no dining interest exists), gas/grocery/pharmacy/department/"choice"/Visa cards get no interests; specialty brands map to their hobby (Starbucks → coffee, GameStop → gaming, REI → hiking, Michaels → art & crafts). `gift_type` = physical for mailed cards, else digital. The nightly sync never overwrites tags of existing products. Re-runnable.
- **Owner rule — where cards appear:** only "Last-minute ideas", "An experience instead", and quizzes where the shopper picked the **experience** feel (`isGiftCard` in [recommend.ts](src/lib/recommend.ts)); other first picks never include a gift card. The experience feel also pulls cards/subscriptions into the candidates.
- **One per shop, by brand:** for Giftcards.com the brand is the shop (`shopOf`), otherwise a Last-minute page could hold only one card. "Lowe's"/"Lowes", "Macy's Physical"/"Macys eGift" count as one brand.
- **Fixes found on the way:** a "Not quite" swap on a Last-minute / Experience page now keeps that page's rule (`swapMode` in the stored answers) — before, it swapped in a physical gift. "Physical Gift Card" titles no longer count as last-minute. quiz-sim now carries merchant names (it couldn't see the shop rule).
- **Verified:** quiz-sim on live data — teen gamer Last-minute: Discord / Google Play / Xbox cards (was loose matches); fisherman dad: Bass Pro / Cabela's / Go Play Golf; fit partner (experience feel): Spa Finder + iFIT in first picks; coffee mom: Starbucks first, then Lowe's / Kohl's (home & kitchen — only coffee chain cards in stock: Starbucks, Peet's, Coffee Bean). Gamer/coffee/fisherman first picks: no gift cards. 158 tests (7 new); build passes; no new lint errors.
- **Noticed, not fixed:** coworker "thank you" Last-minute shows a grief book ("It's OK That You're Not OK") — sympathy item leaking into a thank-you.

### Blocklist: disguised profanity + articles gated (2026-10-26, branch `blocklist-disguised`)
- **Found:** the "Fukitol … 500mg" pill-joke shirts (12 rows) were approved — whole-word matching can't see "fuck" inside "Fukitol". A sweep of approved titles found more of the same kind, all Printerval (already hidden from quizzes since 2026-10-20): "Bad Mother Fcker", "Dilf" shirts, "Hooker And Blow", "Let's Get Drunk And Drive The Golf Cart", ball-innuendo golf/bowling shirts, "Unmasked Unmuzzled Unvaccinated".
- **Blocklist** ([blocklist.ts](src/lib/affiliate/blocklist.ts)): new `DISGUISED` review terms (fukitol, fuk, fck, fcker, dilf, milf, hooker and blow, drunk and drive, wash your balls / lot of balls / my balls, unvaccinated, unmuzzled, anti vax). Review tier = staged for owner review, same as other profanity. Clean look-alikes stay clean (Ufuk rug, golf balls, bowling balls).
- **Existing rows (applied to prod):** [restatus-existing-products.ts](scripts/restatus-existing-products.ts) now changes only currently-APPROVED rows (it used to move owner-rejected products back to staged) and lists titles on `--dry`. Run: 46 approved → staged, 0 false positives, all Printerval. They wait in Products → staged.
- **Articles gap closed** ([writer.ts](src/lib/intelligence/writer.ts)): the article auto-pick and the editor's product picker used only `active` — staged/rejected products, Printerval and blocklisted titles could reach an article. Both now use the quiz's gate (`articleSafe`: approved, not hidden-everywhere, not blocklisted).
- **Article audit:** the 3 published articles are clean. Drafts hold ~50 cards that would no longer be chosen (mostly Printerval shirts, some inactive flowers, one rejected PawFurEver tag) — re-pick products before publishing any draft.
- **Verified:** 160 tests (2 new); build passes; no new lint errors.

### Nine new occasions + "Christmas & holidays" (2026-10-27, branch `more-occasions`)
- **Catalogue:** added get well soon, engagement, bridal shower, new baby, congratulations, hostess gift, galentine's day, farewell, bachelor/bachelorette party to `tags` (seed-tags.ts, run on dev + prod → 23 occasions). Importer, "Suggest with AI" and the gaps panel read the live list. `gift-vocab.OCCASIONS` now lists all 23.
- **Christmas (owner choice):** no new occasion — "holidays" is SHOWN as "Christmas & holidays" (`vocabLabel` in gift-vocab; quiz button label). Stored value unchanged, so existing tags keep working.
- **Quiz (owner choice):** the nine are `GATED_OCCASIONS` in graph.ts — offered only when the catalogue has `MIN_OCCASION_GIFTS` (5) gifts+products for them ([occasion-available.ts](src/lib/quiz-v2/occasion-available.ts), cached 24h, fails open, excludes hidden merchants) and only for relationships where they fit (e.g. no bridal shower for a child; Galentine's for friend/sibling/coworker). The old "New baby" button (→ catalogue "baby shower") is now labelled **Baby shower**; the new quiz id `newborn` → catalogue "new baby".
- **Scoring:** new baby, get well soon, engagement, bridal shower, hostess gift, farewell, bachelor/bachelorette party join `SPECIFIC_OCCASIONS` (occasion-tagged items lead).
- **Verified:** AI tags sample products with the right new occasions; quiz occasion screen shows "Christmas & holidays", "Baby shower", none of the (unstocked) new ones. 166 tests; build passes.

### Loose ends + site test (2026-11-17, branch `loose-ends-nov`)
- **New occasions stocked:** [tag-occasions-from-titles.ts](scripts/tag-occasions-from-titles.ts) adds `congratulations` / `get well soon` to approved products whose titles name them (applied to prod: 21 rows). Congratulations 1 → 7 (now offered in the quiz); get well 5 → 17. No farewell rule — florist "Sweet Farewell" items are funeral sprays. Engagement (3) and Galentine's (1) stay hidden until stocked. `congratulations` joins `SPECIFIC_OCCASIONS`.
- **Gift baskets stay rejected:** all 530 "Design It Yourself Gift Baskets" images 404 at the shop → Awin "noimage" placeholder (checked 60).
- **Grief book fixed:** an item tagged only sympathy (+ "just because") is skipped outside a sympathy quiz (`isSympathyOnly`); "grief"/"remembrance" join the sympathy words.
- **Toddler + animals:** pet-store items never go to under-12s (free text can't re-enable them; fixed an `&&`/`||` precedence slip); pets-tagged items stay only if the title says toy/plush/kids. Catalogue gap remains: no kids' animal toys/books.
- **Site test:** all public + sitemap pages 200; recent results pages render with working images. Fixed: dead "Tech Lovers" homepage photo; deactivated the July test gift "Stanley Quencher" (example.com image, amazon.com/dp/EXAMPLE link).
- **Open (owner):** nightly affiliate sync has logged nothing since 2026-11-07 (endpoint healthy, returns 401 without the secret — check Vercel → Cron Jobs / logs); LOOMY Home (807 products, ~80% images broken) and Bond Touch (30, all broken) show "no image" in the quiz; only 1 quiz session since Nov 1.
- **Note:** run tests from PowerShell (`npm test`) — from Git Bash vitest sees the drive as `c:` and every suite fails with "reading 'config'". 172 tests; build passes.

## Congratulations & achievements (2026-11-22)
- New always-on quiz button **Congratulations & achievements** (replaces the gated "Congratulations / new job" button; no other occasion removed). It asks **What are they celebrating?**: Graduation, New job, Promotion, Engagement, Wedding, New home, New baby, Another achievement.
- New catalogue occasions `new job`, `promotion`, `achievement` (gift-vocab, seed-tags, AI tagger hints). New home → `house warming`; wedding/new baby/graduation/engagement use their existing tags.
- Matching: a new-job / promotion / achievement quiz also finds gifts tagged plain `congratulations` (`occasionMatches` in gift-vocab). Gating counts each milestone's OWN tag only, so New job / Promotion / Engagement / Another achievement stay hidden until they have 5+ gifts of their own.
- Live data needs `npx tsx scripts/seed-tags.ts --prod` (dev already seeded) so the importer offers the new tags.
