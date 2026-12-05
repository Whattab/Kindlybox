import { describe, it, expect } from "vitest";
import { parseGuideTopics, termRegex, titleCaseTopic, guideKeyword, guideTerms } from "./guide-topics";

const MD = `# Guide

## 1. Content rules
- Do **not** display prices

## 2. Article topics by category

### Sports fans and players
- Gifts for someone who loves soccer
- Gifts for golfers

### Food and drink
- Gifts for grill masters and BBQ lovers

### Tech and gadgets
- Gifts for gamers (console and PC)

### Budget and timing
- Gifts under $25

---

## 3. New Job occasion – starter gift ideas
- not a topic
`;

describe("parseGuideTopics", () => {
  const topics = parseGuideTopics(MD);

  it("reads only section 2 list items, with their section", () => {
    expect(topics.map((t) => t.topic)).toEqual([
      "Gifts for Someone Who Loves Soccer",
      "Gifts for Golfers",
      "Gifts for Grill Masters and BBQ Lovers",
      "Gifts for Gamers",
      "Gifts Under $25",
    ]);
    expect(topics[0].section).toBe("Sports fans and players");
  });

  it("builds keywords and match terms from the topic", () => {
    expect(topics[0]).toMatchObject({ keyword: "gifts for someone who loves soccer", terms: ["soccer"] });
    expect(topics[2].terms).toEqual(["grill", "bbq"]);
    expect(topics[3].keyword).toBe("gifts for gamers");
  });

  it("captures the budget cap", () => {
    expect(topics[4]).toMatchObject({ priceMax: 25, terms: [] });
  });
});

describe("guide helpers", () => {
  it("turns 'gift guide' into a searchable keyword", () => {
    expect(guideKeyword("Christmas gift guide")).toBe("christmas gifts");
    expect(titleCaseTopic("Christmas gift guide")).toBe("Christmas Gifts");
  });
  it("drops vague words but keeps 3D printing", () => {
    expect(guideTerms("gifts for 3d-printing fans")).toEqual(["3d-printing"]);
    expect(guideTerms("30th birthday gifts")).toEqual(["birthday"]);
  });
});

describe("termRegex", () => {
  const m = (term: string, text: string) => termRegex(term).test(text);
  it("matches common forms of the word", () => {
    expect(m("golfers", "Golf ball set")).toBe(true);
    expect(m("runners", "Running belt")).toBe(true);
    expect(m("cyclists", "Bike cycling gloves")).toBe(true);
    expect(m("hikers", "Hiking poles")).toBe(true);
    expect(m("jewelry", "jewelry box")).toBe(true);
    expect(m("home-workout", "home workout bands")).toBe(true);
  });
  it("does not match unrelated words that merely start the same", () => {
    expect(m("cat", "Catalog organizer")).toBe(false);
    expect(m("tea", "Team jersey")).toBe(false);
    expect(m("art", "Artificial plant")).toBe(false);
    expect(m("car", "Self care massager")).toBe(false);
    expect(m("car", "Car vacuum")).toBe(true);
    expect(m("car", "Cared For Bouquet")).toBe(false);
    expect(m("bakers", "Bake like a pro")).toBe(true);
  });
});
