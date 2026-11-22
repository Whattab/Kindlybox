import { describe, it, expect } from "vitest";
import { cheaperBudget, fitsBirthday, getRecommendations, isGiftCard, isNoShipGift, shopOf, styleOf, variantKey, type Gift, type QuizAnswers } from "./recommend";

let seq = 0;
const g = (o: Partial<Gift>): Gift => ({
  id: `g${seq++}`, name: "Item", description: "", image_url: "",
  price_min: 30, price_max: 30, tags: [], occasions: [], recipients: [], gender: "unisex",
  slug: null, destination_url: "https://x.com", affiliate_url: "https://x.com", affiliate_network: "amazon", active: true,
  ...o,
});
const base: QuizAnswers = { recipient: "", occasion: "birthday", interests: [], budget: "no-limit", ageGroup: "", gender: "unknown" };
const names = (r: ReturnType<typeof getRecommendations>) => r.map((x) => x.gift.name);

describe("occasion weighting", () => {
  it("specific occasion (baby shower) beats a lone interest match", () => {
    const baby = g({ name: "Baby Bouquet", occasions: ["baby shower"] });
    const hoodie = g({ name: "Adult Hoodie", tags: ["fashion & accessories"] });
    const recs = getRecommendations({ ...base, occasion: "baby shower", interests: ["fashion & accessories"] }, [baby, hoodie], { seed: 1, limit: 2 });
    expect(recs[0].gift.name).toBe("Baby Bouquet");
  });
  it("new baby keeps baby items for an adult shopper (age filter skipped)", () => {
    const onesie = g({ name: "Newborn Baby Onesie Set", occasions: ["new baby"] });
    const mug = g({ name: "Coffee Mug", tags: ["home & kitchen"] });
    const recs = getRecommendations({ ...base, occasion: "new baby", ageGroup: "30s" }, [onesie, mug], { seed: 1, limit: 2 });
    expect(recs[0].gift.name).toBe("Newborn Baby Onesie Set");
  });
  it("generic occasion (birthday) still lets interest lead", () => {
    const bdayOnly = g({ name: "Generic Birthday Thing", occasions: ["birthday"] });
    const hoodie = g({ name: "Hoodie", tags: ["fashion & accessories"], occasions: [] });
    const recs = getRecommendations({ ...base, occasion: "birthday", interests: ["fashion & accessories"] }, [bdayOnly, hoodie], { seed: 1, limit: 2 });
    expect(recs[0].gift.name).toBe("Hoodie");
  });
});

describe("avoid-flags filter", () => {
  const wine = g({ name: "Wine Set", tags: ["home & kitchen"], avoid_flags: ["no alcohol"] });
  const mug = g({ name: "Coffee Mug", tags: ["home & kitchen"] });
  const ans: QuizAnswers = { ...base, interests: ["home & kitchen"] };
  it("keeps the wine gift when there's no avoid flag", () => {
    expect(names(getRecommendations(ans, [wine, mug], { seed: 1, limit: 2 }))).toContain("Wine Set");
  });
  it("drops the wine gift when the shopper says no alcohol", () => {
    const out = names(getRecommendations({ ...ans, avoidFlags: ["no alcohol"] }, [wine, mug], { seed: 1, limit: 2 }));
    expect(out).not.toContain("Wine Set");
    expect(out).toContain("Coffee Mug");
  });
});

describe("result diversity (5b)", () => {
  it("varies the feel across the trio when options tie", () => {
    const pool = [
      g({ name: "Practical A", tags: ["home & kitchen"], style: ["practical"] }),
      g({ name: "Practical B", tags: ["home & kitchen"], style: ["practical"] }),
      g({ name: "Sentimental C", tags: ["home & kitchen"], style: ["sentimental"] }),
      g({ name: "Experience D", tags: ["home & kitchen"], style: ["experience"] }),
    ];
    const out = names(getRecommendations({ ...base, interests: ["home & kitchen"] }, pool, { seed: 1, limit: 3 }));
    expect(out).toContain("Sentimental C");
    expect(out).toContain("Experience D"); // the two distinct feels surface over a 2nd practical
  });

  it("does not dilute a focused interest with off-interest variety", () => {
    const pool = [
      g({ name: "Coffee Grinder", tags: ["home & kitchen", "coffee"], style: ["practical"] }),
      g({ name: "Coffee Scale", tags: ["home & kitchen", "coffee"], style: ["practical"] }),
      g({ name: "Pour Over", tags: ["home & kitchen", "coffee"], style: ["practical"] }),
      g({ name: "Sentimental Trinket", tags: ["home & kitchen"], style: ["sentimental"] }),
    ];
    const out = names(getRecommendations({ ...base, interests: ["home & kitchen", "coffee"] }, pool, { seed: 1, limit: 3 }));
    expect(out).not.toContain("Sentimental Trinket"); // coffee (2 interest hits) outscores the window
  });

  it("excludes fun/quirky items for a sympathy occasion", () => {
    const flowers = g({ name: "Peaceful Lily Plant", tags: ["home decor"], occasions: ["sympathy"], style: ["sentimental"] });
    const funny = g({ name: "Gag Novelty Mug", tags: ["home decor"], occasions: ["sympathy"], style: ["fun & quirky"] });
    const out = names(getRecommendations({ ...base, occasion: "sympathy", interests: [] }, [flowers, funny], { seed: 1, limit: 2 }));
    expect(out).not.toContain("Gag Novelty Mug");
    expect(out).toContain("Peaceful Lily Plant");
  });
});

describe("styleOf fallback (products carry no style tag yet)", () => {
  it("derives 'treat' for a flowers product", () => {
    expect(styleOf(g({ name: "Sweet Beginnings Bouquet" }))).toBe("treat");
  });
  it("derives 'sentimental' for a personalized product", () => {
    expect(styleOf(g({ name: "Monogram Name Wood Sign" }))).toBe("sentimental");
  });
  it("defaults to 'practical'", () => {
    expect(styleOf(g({ name: "Stainless Steel Water Bottle" }))).toBe("practical");
  });
  it("prefers a real style tag over derivation", () => {
    expect(styleOf(g({ name: "Funny Bouquet", style: ["practical"] }))).toBe("practical");
  });
});

describe("Step 6 relationship rules + experience level", () => {
  const romantic = g({ name: "Romantic Couples Massage Kit", tags: ["fitness & wellness"] });
  const luxe = g({ name: "Silk Robe", tags: ["fitness & wellness"], style: ["luxe"] });
  const plain = g({ name: "Yoga Mat", tags: ["fitness & wellness"] });
  const ans: QuizAnswers = { ...base, interests: ["fitness & wellness"] };

  it("leaves results alone when the flags are unset (v1 unchanged)", () => {
    expect(names(getRecommendations(ans, [romantic, luxe, plain], { seed: 1, limit: 3 }))).toHaveLength(3);
  });
  it("excludeIntimate drops romantic items (child / coworker)", () => {
    const out = names(getRecommendations({ ...ans, excludeIntimate: true }, [romantic, luxe, plain], { seed: 1, limit: 3 }));
    expect(out).not.toContain("Romantic Couples Massage Kit");
    expect(out).toContain("Silk Robe");
  });
  it("excludeLuxe drops luxe-styled items (child)", () => {
    const out = names(getRecommendations({ ...ans, excludeLuxe: true }, [romantic, luxe, plain], { seed: 1, limit: 3 }));
    expect(out).not.toContain("Silk Robe");
  });
  it("'has all the gear' favours consumables / experiences over another starter item", () => {
    const starter = g({ name: "Beginner Fly Rod", tags: ["fishing"] });
    const flies = g({ name: "Premium Fly Assortment", tags: ["fishing"], gift_type: ["consumable"] });
    const recs = getRecommendations({ ...base, interests: ["fishing"], experienceLevel: "expert" }, [starter, flies], { seed: 1, limit: 2 });
    expect(recs[0].gift.name).toBe("Premium Fly Assortment");
  });
  it("new adult life-stage age groups filter mismatched milestone items", () => {
    const m40 = g({ name: "40th Birthday Mug", tags: ["home & kitchen"] });
    const m70 = g({ name: "70th Birthday Mug", tags: ["home & kitchen"] });
    const out = names(getRecommendations({ ...base, interests: ["home & kitchen"], ageGroup: "30s-40s" }, [m40, m70], { seed: 1, limit: 2 }));
    expect(out).toEqual(["40th Birthday Mug"]);
  });
});

describe("gift feel (Step 6 question)", () => {
  const ans: QuizAnswers = { ...base, interests: ["coffee", "home & kitchen"], giftFeel: "treat" };
  it("2 of 3 picks match the chosen feel when they're relevant", () => {
    const pool = [
      g({ name: "Coffee Grinder", tags: ["coffee", "home & kitchen"], style: ["practical"] }),
      g({ name: "Coffee Truffles", tags: ["coffee", "home & kitchen"], style: ["luxe"] }),
      g({ name: "Espresso Gift Box", tags: ["coffee", "home & kitchen"], style: ["luxe"] }),
      g({ name: "Coffee Scale", tags: ["coffee", "home & kitchen"], style: ["practical"] }),
    ];
    const recs = getRecommendations(ans, pool, { seed: 1, limit: 3 });
    expect(recs.filter((r) => styleOf(r.gift) === "treat")).toHaveLength(2);
  });
  it("never trades a whole interest tier for the feel", () => {
    const pool = [
      g({ name: "Coffee Grinder", tags: ["coffee", "home & kitchen"], style: ["practical"] }),
      g({ name: "Pour Over", tags: ["coffee", "home & kitchen"], style: ["practical"] }),
      g({ name: "Coffee Scale", tags: ["coffee", "home & kitchen"], style: ["practical"] }),
      g({ name: "Chocolate Bouquet", description: "a kitchen treat", style: ["luxe"] }), // partial match only
    ];
    expect(names(getRecommendations(ans, pool, { seed: 1, limit: 3 }))).not.toContain("Chocolate Bouquet");
  });
  it("treats 'Name - variant' rows as one gift", () => {
    const pool = [
      g({ name: "Lavender Bouquet - Standard", tags: ["coffee"] }),
      g({ name: "Lavender Bouquet - Deluxe", tags: ["coffee"] }),
      g({ name: "Coffee Mug", tags: ["coffee"] }),
    ];
    const out = names(getRecommendations({ ...base, interests: ["coffee"] }, pool, { seed: 1, limit: 3 }));
    expect(out.filter((n) => n.startsWith("Lavender"))).toHaveLength(1);
  });
});

describe("live-test fixes (2026-10-12)", () => {
  it("drops pet supplies unless the shopper picked pets", () => {
    const supp = g({ name: "Hip & Joint Supplement for Dogs", tags: ["fitness & wellness"] });
    const watch = g({ name: "Running Smartwatch", tags: ["fitness & wellness"] });
    const ans: QuizAnswers = { ...base, interests: ["fitness & wellness"] };
    expect(names(getRecommendations(ans, [supp, watch], { seed: 1, limit: 2 }))).toEqual(["Running Smartwatch"]);
    expect(names(getRecommendations({ ...ans, interests: ["fitness & wellness", "pets"] }, [supp, watch], { seed: 1, limit: 2 }))).toContain("Hip & Joint Supplement for Dogs");
  });
  it("drops adult-sized apparel for a young child but keeps kid-sized", () => {
    const tee = g({ name: "Rothco Tactical Athletic Fit 3d T-shirt", tags: ["pets"] });
    const hoodie = g({ name: "Kawaii Corgi Pullover Hoodie", tags: ["pets"] });
    const kidTee = g({ name: "Toddler Dinosaur T-shirt", tags: ["pets"] });
    const plush = g({ name: "Plush Puppy Toy", tags: ["pets"] });
    const out = names(getRecommendations({ ...base, interests: ["pets"], ageGroup: "under12" }, [tee, hoodie, kidTee, plush], { seed: 1, limit: 4 }));
    expect(out).not.toContain("Rothco Tactical Athletic Fit 3d T-shirt");
    expect(out).not.toContain("Kawaii Corgi Pullover Hoodie");
    expect(out).toEqual(expect.arrayContaining(["Toddler Dinosaur T-shirt", "Plush Puppy Toy"]));
  });
});

describe("child apparel uses the title, not boilerplate descriptions", () => {
  it("drops an adult hoodie whose description mentions kids", () => {
    const hoodie = g({ name: "Kawaii Corgi Pullover Hoodie", description: "Hoodie for unisex. Also great for kids!", tags: ["pets"] });
    const plush = g({ name: "Plush Puppy Toy", tags: ["pets"] });
    expect(names(getRecommendations({ ...base, interests: ["pets"], ageGroup: "under12" }, [hoodie, plush], { seed: 1, limit: 2 }))).toEqual(["Plush Puppy Toy"]);
  });
});

describe("variantKey (colour / size / florist variants)", () => {
  it("collapses colour variants", () => {
    expect(variantKey("Rainbow Blue Baby Blanket - FedEx")).toBe(variantKey("Rainbow Pink Baby Blanket - FedEx"));
    expect(variantKey("Black Ceramic Mug")).toBe(variantKey("White Ceramic Mug"));
  });
  it("collapses size and florist variants", () => {
    expect(variantKey("Lavender Bouquet - Standard")).toBe(variantKey("Lavender Bouquet - Deluxe"));
    expect(variantKey("Cozy Throw Large")).toBe(variantKey("Cozy Throw Small"));
  });
  it("keeps genuinely different gifts apart", () => {
    expect(variantKey("Baby Blanket")).not.toBe(variantKey("Baby Bouquet"));
    expect(variantKey("Coffee Grinder")).not.toBe(variantKey("Coffee Scale"));
  });
  it("never collapses a name to nothing", () => {
    expect(variantKey("Black")).toBe("black");
  });
  it("only one colour variant makes the trio", () => {
    const pool = [
      g({ name: "Rainbow Blue Baby Blanket - FedEx", tags: ["home decor"] }),
      g({ name: "Rainbow Pink Baby Blanket - FedEx", tags: ["home decor"] }),
      g({ name: "Diaper Cake", tags: ["home decor"] }),
    ];
    const out = names(getRecommendations({ ...base, interests: ["home decor"] }, pool, { seed: 1, limit: 3 }));
    expect(out.filter((n) => n.includes("Baby Blanket"))).toHaveLength(1);
  });
});

describe("Step 7 refinements", () => {
  const ans: QuizAnswers = { ...base, interests: ["coffee"] };
  const grinder = g({ id: "grinder", name: "Coffee Grinder", tags: ["coffee"], price_min: 60, price_max: 60, style: ["practical"] });
  const mug = g({ id: "mug", name: "Coffee Mug", tags: ["coffee"], price_min: 15, price_max: 15, style: ["practical"] });
  const card = g({ id: "card", name: "Starbucks eGift Card", tags: ["coffee"], price_min: 25, price_max: 25 });
  const sub = g({ id: "sub", name: "Coffee of the Month Subscription", tags: ["coffee"], price_min: 40, price_max: 40 });
  const sign = g({ id: "sign", name: "Personalized Coffee Bar Sign", tags: ["coffee"], price_min: 30, price_max: 30 });
  const pool = [grinder, mug, card, sub, sign];

  it("never repeats gifts already shown (by id or variant name)", () => {
    const out = names(getRecommendations(ans, pool, { seed: 1, limit: 5, excludeIds: ["grinder"], excludeNames: [variantKey("Black Coffee Mug")] }));
    expect(out).not.toContain("Coffee Grinder");
    expect(out).not.toContain("Coffee Mug");
  });
  it("cheaper: only gifts below the ceiling", () => {
    const out = getRecommendations(ans, pool, { seed: 1, limit: 5, priceCeiling: 30 });
    expect(out.every((r) => r.gift.price_min < 30)).toBe(true);
  });
  it("last-minute: only no-shipping gifts", () => {
    expect(names(getRecommendations(ans, pool, { seed: 1, limit: 5, refinement: "last-minute" })).sort()).toEqual(["Coffee of the Month Subscription", "Starbucks eGift Card"]);
  });
  it("unique: practical items sink below sentimental ones", () => {
    const out = names(getRecommendations(ans, [grinder, mug, sign], { seed: 1, limit: 3, refinement: "unique" }));
    expect(out[0]).toBe("Personalized Coffee Bar Sign");
  });
  it("no-ship check ignores 'experience' in descriptions", () => {
    expect(isNoShipGift(g({ name: "Ceramic Vase", description: "A beautiful experience for any room" }))).toBe(false);
    expect(isNoShipGift(g({ name: "Pottery Class for Two" }))).toBe(true);
    expect(isNoShipGift(g({ name: "Game Class Of 2021 Graduation Tee" }))).toBe(false);
  });
  it("budget steps down one band", () => {
    expect(cheaperBudget("no-limit")).toBe("100-200");
    expect(cheaperBudget("50-100")).toBe("25-50");
    expect(cheaperBudget("under-25")).toBe("under-25");
  });
});

describe("strict mode (refinements)", () => {
  it("returns nothing instead of unrelated filler", () => {
    const knife = g({ name: "Santoku Knife", tags: ["cooking"] });
    expect(getRecommendations({ ...base, interests: ["coffee"] }, [knife], { seed: 1, strict: true })).toEqual([]);
    expect(getRecommendations({ ...base, interests: ["coffee"] }, [knife], { seed: 1 })).toHaveLength(1);
  });
});

describe("strict needs a real interest tag", () => {
  it("drops loose description-only matches", () => {
    const hoodie = g({ name: "Funny Hoodie", description: "perfect with your morning coffee", tags: ["fashion & accessories"] });
    const press = g({ name: "French Press", tags: ["coffee"] });
    expect(names(getRecommendations({ ...base, interests: ["coffee"] }, [hoodie, press], { seed: 1, limit: 3, strict: true }))).toEqual(["French Press"]);
  });
});

describe("one gift per shop (2026-10-20)", () => {
  it("never shows two gifts from the same shop — keeps the shop's best match", () => {
    const pool = [
      g({ name: "Rose Bouquet", tags: ["gardening"], merchant: "Flowers Fast" }),
      g({ name: "Tulip Bouquet", tags: ["gardening"], merchant: "Flowers Fast" }),
      g({ name: "Lily Bouquet", tags: ["gardening"], merchant: "flowers fast " }), // same shop, messy name
      g({ name: "Garden Kneeler", tags: ["gardening"], merchant: "Garden Co" }),
      g({ name: "Pruning Shears", tags: ["gardening"] }), // curated: no shop
    ];
    const out = getRecommendations({ ...base, interests: ["gardening"] }, pool, { seed: 3, limit: 3 });
    const shops = out.map((x) => (x.gift.merchant || "").toLowerCase().trim()).filter(Boolean);
    expect(new Set(shops).size).toBe(shops.length);
    expect(out).toHaveLength(3);
  });
  it("curated gifts (no shop) are exempt", () => {
    const pool = [
      g({ name: "Coffee Mug", tags: ["coffee"] }),
      g({ name: "Coffee Grinder", tags: ["coffee"] }),
      g({ name: "Coffee Scale", tags: ["coffee"] }),
    ];
    expect(getRecommendations({ ...base, interests: ["coffee"] }, pool, { seed: 1, limit: 3 })).toHaveLength(3);
  });
  it("a swap never adds a second gift from a shop already on screen", () => {
    const pool = [
      g({ name: "Rose Bouquet", tags: ["gardening"], merchant: "Flowers Fast" }),
      g({ name: "Garden Kneeler", tags: ["gardening"], merchant: "Garden Co" }),
    ];
    const one = getRecommendations({ ...base, interests: ["gardening"] }, pool, { seed: 1, limit: 1, excludeMerchants: ["Flowers Fast"] });
    expect(one.map((x) => x.gift.name)).toEqual(["Garden Kneeler"]);
  });
});

describe("gift cards only on request (2026-10-26)", () => {
  const card = g({ name: "Starbucks eGift Card", tags: ["gift cards", "coffee"], merchant: "Giftcards.com" });
  const press = g({ name: "French Press", tags: ["coffee"] });
  const ans: QuizAnswers = { ...base, interests: ["coffee"] };
  it("recognises gift cards by shop or title", () => {
    expect(isGiftCard(card)).toBe(true);
    expect(isGiftCard(g({ name: "Boost $20 Prepaid Phone Card", merchant: "Giftcards.com" }))).toBe(true);
    expect(isGiftCard(g({ name: "PawFurEver E-Gift Card", merchant: "PawFurEver" }))).toBe(true);
    expect(isGiftCard(press)).toBe(false);
  });
  it("first picks leave gift cards out", () => {
    expect(names(getRecommendations(ans, [card, press], { seed: 1, limit: 3 }))).toEqual(["French Press"]);
  });
  it("the 'experience' feel lets them in", () => {
    expect(names(getRecommendations({ ...ans, giftFeel: "experience" }, [card, press], { seed: 1, limit: 3 }))).toContain("Starbucks eGift Card");
  });
  it("last-minute offers them", () => {
    expect(names(getRecommendations(ans, [card, press], { seed: 1, limit: 3, refinement: "last-minute" }))).toEqual(["Starbucks eGift Card"]);
  });
  it("a mailed (physical) card isn't last-minute", () => {
    expect(isNoShipGift(g({ name: "Macy's Physical Gift Card" }))).toBe(false);
  });
});

describe("gift card brand is the shop (2026-10-26)", () => {
  const gc = (name: string) => g({ name, tags: ["gaming"], merchant: "Giftcards.com" });
  it("names the brand, merging spelling variants", () => {
    expect(shopOf(gc("Lowe's eGift Card"))).toBe(shopOf(gc("Lowes eGift Card")));
    expect(shopOf(gc("Macy's Physical Gift Card"))).toBe(shopOf(gc("Macys eGift Card")));
    expect(shopOf(gc("Dave & Buster's Gift Card"))).toBe(shopOf(gc("Dave And Busters eGift Card")));
    expect(shopOf(gc("Nintendo $20 eGift Card"))).not.toBe(shopOf(gc("Discord Gift Card")));
    expect(shopOf(g({ name: "Rose Bouquet", merchant: "Flowers Fast" }))).toBe("flowers fast");
  });
  it("a last-minute page can show several brands' cards, one per brand", () => {
    const pool = [gc("Discord Gift Card"), gc("Nintendo $20 eGift Card"), gc("Nintendo $35 eGift Card"), gc("Google Play eGift Card")];
    const out = names(getRecommendations({ ...base, interests: ["gaming"] }, pool, { seed: 1, limit: 3, refinement: "last-minute" }));
    expect(out).toHaveLength(3);
    expect(out.filter((n) => n.startsWith("Nintendo"))).toHaveLength(1);
  });
});

describe("sympathy-only items stay out of other occasions (2026-11-17)", () => {
  const grief = g({ name: "It's OK That You're Not OK", tags: ["books & reading"], occasions: ["just because", "sympathy"] });
  const basket = g({ name: "Dried Fruit Basket", tags: ["books & reading"], occasions: ["thank you", "birthday", "sympathy"] });
  const mug = g({ name: "Coffee Mug", tags: ["books & reading"] });
  it("a grief book never shows for thank you", () => {
    const out = names(getRecommendations({ ...base, occasion: "thank you", interests: ["books & reading"] }, [grief, basket, mug], { seed: 1, limit: 3 }));
    expect(out).not.toContain("It's OK That You're Not OK");
    expect(out).toContain("Dried Fruit Basket");
  });
  it("still shows for a sympathy quiz", () => {
    const out = names(getRecommendations({ ...base, occasion: "sympathy" }, [grief, mug], { seed: 1, limit: 2 }));
    expect(out).toContain("It's OK That You're Not OK");
  });
});

describe("pet supplies never go to a young child (2026-11-17)", () => {
  const treats = g({ name: "Peanut Butter Dog Treats", tags: ["pets"] });
  const idTag = g({ name: "Engraved Dog Tag, Personalized", tags: ["pets"] });
  const plush = g({ name: "Puppy Plush Toy", tags: ["pets"] });
  it("a toddler who loves animals gets the plush, not dog treats or a pet ID tag", () => {
    const out = names(getRecommendations({ ...base, occasion: "just because", ageGroup: "under12", interests: ["pets"] }, [treats, idTag, plush], { seed: 1, limit: 3 }));
    expect(out).toEqual(["Puppy Plush Toy"]);
  });
  it("an adult pet lover still gets dog treats", () => {
    const out = names(getRecommendations({ ...base, occasion: "just because", ageGroup: "30s-40s", interests: ["pets"] }, [treats, plush], { seed: 1, limit: 2 }));
    expect(out).toContain("Peanut Butter Dog Treats");
  });
});

describe("young child + 'dog' in free text still gets no pet supplies", () => {
  it("free text can't re-enable pet supplies for a toddler", () => {
    const treats = g({ name: "Peanut Butter Dog Treats" });
    const plush = g({ name: "Puppy Plush Toy", tags: ["pets"] });
    const out = names(getRecommendations({ ...base, occasion: "just because", ageGroup: "under12", freeText: "she loves her dog" }, [treats, plush], { seed: 1, limit: 2 }));
    expect(out).not.toContain("Peanut Butter Dog Treats");
  });
});

describe("birthday fits almost any gift", () => {
  it("counts untagged and everyday-occasion gifts as birthday gifts", () => {
    expect(fitsBirthday({ name: "Garden Weeder", occasions: ["house warming", "father's day"] })).toBe(true);
    expect(fitsBirthday({ name: "Garden Weeder", occasions: [] })).toBe(true);
    expect(fitsBirthday({ name: "Mug", occasions: ["birthday"] })).toBe(true);
  });
  it("does not count event-only gifts", () => {
    expect(fitsBirthday({ name: "Diaper Bag", occasions: ["baby shower", "new baby"] })).toBe(false);
    expect(fitsBirthday({ name: "Ornament", occasions: ["holidays", "valentine's day"] })).toBe(false);
    expect(fitsBirthday({ name: "Christmas Cactus", occasions: [] })).toBe(false);
    expect(fitsBirthday({ name: "Portable Milk Warmer", occasions: ["new baby", "baby shower", "mother's day"] })).toBe(false);
  });
  it("a gardener gets the garden tool over a birthday-tagged gadget", () => {
    const weeder = g({ name: "Garden Weeder", tags: ["gardening", "garden tools"], occasions: ["house warming", "father's day"] });
    const fan = g({ name: "Neck Fan", tags: ["gardening", "outdoor/ adventure"], occasions: ["birthday"] });
    const recs = getRecommendations({ ...base, interests: ["gardening", "garden tools"] }, [fan, weeder], { seed: 1, limit: 2 });
    expect(recs[0].gift.name).toBe("Garden Weeder");
  });
});

describe("milestone occasions also match plain congratulations gifts", () => {
  it("a new-job quiz finds a congratulations-tagged gift", () => {
    const congrats = g({ name: "Proud Of You Keepsake", occasions: ["congratulations"] });
    const other = g({ name: "Beach Towel", occasions: ["just because"] });
    const recs = getRecommendations({ ...base, occasion: "new job" }, [other, congrats], { seed: 1, limit: 2 });
    expect(recs[0].gift.name).toBe("Proud Of You Keepsake");
  });
});
