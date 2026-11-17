// Affiliate sync — pulls active Awin feeds, normalizes, and upserts into the
// unified `products` table. Designed to run on a schedule (nightly cron).
//
// Guards for a small database + serverless limits:
//   SITE_REGION    — only feeds for the site's market (US) are synced
//   MAX_PER_FEED   — cap products taken from any one feed
//   Every feed is STREAMED with a row cap (never loaded whole into memory).

import { createServiceClient } from "@/utils/supabase/admin";
import { listFeeds, downloadFeedCapped } from "./awin";
import { normalizeAwin } from "./normalize";
import { upsertProducts } from "./upsert-products";
import type { NormalizedProduct } from "./types";

// The site sells to US shoppers. A non-US advertiser joined in Awin (House-of-
// Sneakers DE, 9 feeds x ~36K rows in 5 languages, Nov 2026) made the sync run
// out of memory every night from 2026-11-08 — a memory kill logs nothing, so it
// stalled silently. Non-US feeds are now skipped and listed in feeds_skipped.
const SITE_REGION = "US";
const MAX_PER_FEED = 2_500;

// Deliberate, human-reviewed exclusions — merchants confirmed to have
// PERSISTENTLY broken/missing images (not a transient blip). This is stable
// curation, unlike a live per-image check which can't tell a momentary outage
// from a real gap. Remove a name here if the merchant fixes their feed; better
// still, un-join them in Awin so they drop out entirely.
const MERCHANT_BLOCKLIST = new Set<string>([
  "Black Canyon Home & Body", // images consistently 302 to Awin's "noimage" placeholder
]);

const isActive = (s: string) => /active|^joined/i.test(s) && !/not joined/i.test(s);

// NB: we deliberately do NOT gate products on a live image check at import.
// Awin's image proxy is intermittently flaky — it serves a "noimage" placeholder
// while a merchant's source CDN is momentarily down, then the real image once it
// recovers. A point-in-time check can't tell a transient blip from a truly
// missing image, so gating here wrongly drops good products. Broken images are
// handled gracefully at RENDER time instead (GiftImage retries, then falls back).

export interface SyncSummary {
  ran_at: string;
  network: string;
  feeds_active: number;
  feeds_processed: number;
  feeds_skipped: { advertiser: string; reason: string; size: number }[];
  imported: number;
  deactivated: number;
  per_feed: { advertiser: string; feedId: string; kept: number }[];
  status: string;
  note?: string;
}

export async function syncAwin(): Promise<SyncSummary> {
  const admin = createServiceClient();
  const ranAt = new Date().toISOString();
  const feeds = (await listFeeds()).filter((f) => isActive(f.membershipStatus));

  const skipped: SyncSummary["feeds_skipped"] = [];
  const perFeed: SyncSummary["per_feed"] = [];
  const byId = new Map<string, NormalizedProduct>();

  for (const feed of feeds) {
    if (MERCHANT_BLOCKLIST.has(feed.advertiserName)) {
      skipped.push({ advertiser: feed.advertiserName, reason: "blocklisted (persistently broken images)", size: feed.noOfProducts });
      continue;
    }
    if (feed.region && feed.region.toUpperCase() !== SITE_REGION) {
      skipped.push({ advertiser: feed.advertiserName, reason: `not a ${SITE_REGION} feed (region ${feed.region}, ${feed.language || "?"})`, size: feed.noOfProducts });
      continue;
    }
    try {
      // Every feed streams in as a capped slice, whatever size Awin reports, so
      // memory stays bounded. We over-pull raw rows so we still clear
      // MAX_PER_FEED viable products after the gift-viability filter.
      const rows = await downloadFeedCapped(feed.feedId, MAX_PER_FEED * 5);
      let kept = 0;
      for (const row of rows) {
        if (kept >= MAX_PER_FEED) break;
        const p = normalizeAwin(row, feed.feedId);
        if (!p) continue;
        byId.set(`${p.network}:${p.network_product_id}`, p);
        kept++;
      }
      perFeed.push({ advertiser: feed.advertiserName, feedId: feed.feedId, kept });
    } catch (e: any) {
      skipped.push({ advertiser: feed.advertiserName, reason: e?.message || "download failed", size: feed.noOfProducts });
    }
  }

  // Stage-aware, tag-safe upsert: new rows get a review status; existing rows
  // only get volatile fields refreshed (approved tags/status never overwritten).
  const products = [...byId.values()];
  const imported = await upsertProducts(admin, products, "awin", ranAt);

  // Anything from a processed network no longer in the feeds → mark inactive.
  let deactivated = 0;
  if (imported > 0) {
    const { data: gone } = await admin
      .from("products")
      .update({ active: false, updated_at: ranAt })
      .eq("network", "awin")
      .lt("last_seen_at", ranAt)
      .select("id");
    deactivated = gone?.length ?? 0;
  }

  const summary: SyncSummary = {
    ran_at: ranAt,
    network: "awin",
    feeds_active: feeds.length,
    feeds_processed: perFeed.length,
    feeds_skipped: skipped,
    imported,
    deactivated,
    per_feed: perFeed,
    status: "ok",
  };

  // Log the run (best-effort).
  await admin.from("affiliate_sync_runs").insert({
    network: "awin",
    feeds_processed: perFeed.length,
    imported,
    deactivated,
    status: "ok",
    detail: summary as any,
    finished_at: new Date().toISOString(),
  });

  return summary;
}
