// Deterministic: ADD a newer occasion to approved products whose title names it
// outright ("Congratulations Balloon Bunch" → congratulations). The nightly sync
// never tags the nine 2026-10-27 occasions, so without this only hand-added
// gifts can reach the quiz's MIN_OCCASION_GIFTS bar.
//
//   npx tsx scripts/tag-occasions-from-titles.ts            # dry run — list matches
//   npx tsx scripts/tag-occasions-from-titles.ts --apply    # write the change
//   (--dev targets the dev DB)
//
// Only adds (never removes); skips gift cards (they have their own rules) and
// rings/bands ("Engagement Ring" is jewelry for the couple, not a gift for an
// engaged friend). Re-runnable: already-tagged rows are skipped.

import { config } from "dotenv";
import { createClient } from "@supabase/supabase-js";

const APPLY = process.argv.includes("--apply");
const useDev = process.argv.includes("--dev");
config({ path: useDev ? ".env.dev.local" : ".env.local", override: true });
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });

// search = DB pre-filter (substring); phrases = exact whole-word check.
const RULES: { occasion: string; search: string[]; phrases: RegExp }[] = [
  { occasion: "congratulations", search: ["congrat"], phrases: /\b(congrats|congratulations)\b/i },
  { occasion: "get well soon", search: ["get well", "feel better"], phrases: /\b(get well|feel better)\b/i },
  { occasion: "galentine's day", search: ["galentine"], phrases: /\bgalentine'?s?\b/i },
  // No "farewell" rule: in florist feeds "Sweet Farewell" etc. are funeral sprays.
];
// Never tag: gift cards (own placement rules), rings/bands (see header).
const SKIP_MERCHANTS = new Set(["Giftcards.com"]);
const SKIP_TITLE = /\b(ring|rings|band|bands)\b/i;

async function main() {
  const updates: { id: string; title: string; occasions: string[]; add: string }[] = [];
  for (const rule of RULES) {
    const rows: any[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await db.from("products")
        .select("id, title, merchant_name, occasions")
        .eq("status", "approved").eq("active", true)
        .or(rule.search.map((p) => `title.ilike.%${p}%`).join(","))
        .order("id").range(from, from + 999);
      if (error) { console.error(error.message); process.exit(1); }
      rows.push(...(data || []));
      if (!data || data.length < 1000) break;
    }
    for (const r of rows) {
      if (!rule.phrases.test(r.title) || SKIP_TITLE.test(r.title) || SKIP_MERCHANTS.has(r.merchant_name)) continue;
      const occ: string[] = r.occasions || [];
      if (occ.includes(rule.occasion)) continue;
      const pending = updates.find((u) => u.id === r.id);
      if (pending) { pending.occasions.push(rule.occasion); pending.add += ", " + rule.occasion; continue; }
      updates.push({ id: r.id, title: r.title, occasions: [...occ, rule.occasion], add: rule.occasion });
    }
  }
  for (const u of updates) console.log(`+ ${u.add.padEnd(18)} ${u.title.slice(0, 80)}`);
  console.log(`\n${updates.length} products ${APPLY ? "updated" : "would be updated (dry run — pass --apply)"}`);
  if (!APPLY) return;
  for (const u of updates) {
    const { error } = await db.from("products").update({ occasions: u.occasions }).eq("id", u.id);
    if (error) { console.error(u.title, error.message); process.exit(1); }
  }
}

main();
