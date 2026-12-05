# KindlyBox – notes for Claude

## Content work: always read the content guide first

Before any content work, read **docs/KINDLYBOX_CONTENT_TOPICS.md** and follow it. Content work includes:

- gift articles and blog posts
- article topics and the Gift Intelligence engine
- adding or tagging products
- new categories, tags or quiz options

The guide holds:

- the article topic list
- Amazon pricing and disclosure rules
- budget tiers
- product selection rules: 4.3★ or higher, 100–200+ reviews, about 70% best sellers and 30% hidden gems
- the article structure and SEO notes

The Gift Intelligence engine reads the guide's topics from `src/lib/intelligence/content-topics.ts`, which is generated from the guide. After the guide is edited, run `npx tsx scripts/gen-content-topics.ts` and commit the result.

Before you create an article, check that it doesn't already exist in the `articles` table or the content opportunities.

### Fitting the guide to the existing code

- **Tags:** the guide writes tags as slugs (`new-job`, `housewarming`, `tech-gadgets`). The catalogue stores the existing labels from the DB `tags` table and `src/lib/gift-vocab.ts`, such as "new job", "house warming" and "tech & gadgets". Map a guide tag to the existing label instead of creating a duplicate tag. Only add a tag when no equivalent exists, and seed it with `scripts/seed-tags.ts` (dev first, then `--prod`).
- **Amazon prices:** these are already hidden on public pages (`src/lib/amazon-display.ts`, used in results and blog). Keep it that way. Prices stay internal and are used only to match the quiz budget.
- **Disclosure:** the site-wide disclosure is in `src/components/SiteFooter.tsx`, and blog posts carry their own. Every page with Amazon links must include: "As an Amazon Associate, Kindlybox earns from qualifying purchases." As of 2026-12-05 neither disclosure has this exact sentence yet.
- **US-only:** every product must be US-based.
