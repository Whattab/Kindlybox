// Server-only: which newer quiz occasions have enough gifts to be offered.
// Same pattern as depth-available.ts — counted once a day, fails open.

import { unstable_cache } from "next/cache";
import { createServiceClient } from "@/utils/supabase/admin";
import { merchantsHiddenEverywhere } from "@/lib/affiliate/merchant-exclusions";
import { GATED_MILESTONE_IDS, GATED_OCCASION_IDS, MIN_OCCASION_GIFTS } from "./graph";
import { catalogueOccasion, milestoneOccasion } from "./map";

// Gated occasion buttons and gated "What are they celebrating?" milestones share
// one list (engagement is both — same id, same catalogue label).
const GATED: { id: string; label: string }[] = [
  ...GATED_OCCASION_IDS.map((id) => ({ id, label: catalogueOccasion(id) })),
  ...GATED_MILESTONE_IDS.filter((id) => !(GATED_OCCASION_IDS as string[]).includes(id))
    .map((id) => ({ id, label: milestoneOccasion(id) })),
];
const ALL_GATED_IDS = GATED.map((g) => g.id);

// Throws on a DB error so unstable_cache doesn't keep a failure for a day.
const countOccasions = unstable_cache(
  async (): Promise<string[]> => {
    const db = createServiceClient();
    const hidden = merchantsHiddenEverywhere();
    const counts = await Promise.all(
      GATED.map(async ({ id, label }) => {
        // Counted on the option's OWN tag only: a milestone opens once it has
        // 5+ gifts of its own, not just borrowed general "congratulations" ones.
        const labels = [label];
        let products = db.from("products").select("id", { count: "exact", head: true })
          .eq("active", true).eq("in_stock", true).eq("status", "approved").overlaps("occasions", labels);
        if (hidden.length) products = products.not("merchant_name", "in", `(${hidden.map((m) => `"${m}"`).join(",")})`);
        const [p, g] = await Promise.all([
          products,
          db.from("gifts").select("id", { count: "exact", head: true }).eq("active", true).overlaps("occasions", labels),
        ]);
        if (p.error || g.error) throw p.error || g.error;
        return { id, total: (p.count || 0) + (g.count || 0) };
      }),
    );
    return counts.filter((c) => c.total >= MIN_OCCASION_GIFTS).map((c) => c.id);
  },
  ["quiz-v2-occasions-available-v2"],
  { revalidate: 60 * 60 * 24 },
);

/** Gated occasions with MIN_OCCASION_GIFTS+ gifts/products. Fails open. */
export async function getAvailableOccasions(): Promise<string[]> {
  try {
    return await countOccasions();
  } catch (err) {
    console.error("[quiz-v2] occasion count failed — showing all occasions", err);
    return ALL_GATED_IDS;
  }
}
