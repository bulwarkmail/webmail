import { describe, it, expect } from "vitest";
import {
  buildKeywordTree,
  chooseKeywordId,
  composeKeywordId,
  countKeywordNodes,
  filterKeywordTree,
  generatedKeywordLevel,
  getParentKeywordId,
  hasChildKeywords,
  isKeywordDescendant,
  isKeywordNameTaken,
  normalizeKeywordLevel,
} from "@/lib/keyword-nesting";
import { formatKeyword, formatKeywordLabels, keywordRenderings } from "@/lib/keyword-format";
import type { KeywordDefinition } from "@/stores/settings-keywords";

const kw = (id: string, label: string): KeywordDefinition => ({ id, label, color: "blue" });

// Work
//   Clients
//     Acme
//   Personal
const KEYWORDS: KeywordDefinition[] = [
  kw("work", "Work"),
  kw("work/clients", "Clients"),
  kw("work/clients/acme", "Acme"),
  kw("work/personal", "Personal"),
];

describe("normalizeKeywordLevel", () => {
  it("lowercases and folds unsupported characters into single dashes", () => {
    expect(normalizeKeywordLevel("My Custom Tag!")).toBe("my-custom-tag");
    expect(normalizeKeywordLevel("  Spaced   Out  ")).toBe("spaced-out");
    expect(normalizeKeywordLevel("--Trimmed--")).toBe("trimmed");
  });

  it("treats a slash as part of the name, not as a level", () => {
    expect(normalizeKeywordLevel("Acme/R&D")).toBe("acme-r-d");
  });

  it("returns an empty string when nothing usable is left", () => {
    expect(normalizeKeywordLevel("   ")).toBe("");
    expect(normalizeKeywordLevel("!!!")).toBe("");
  });
});

describe("composeKeywordId", () => {
  it("returns a bare slug at the top level", () => {
    expect(composeKeywordId(null, "Work")).toBe("work");
    expect(composeKeywordId("", "Work")).toBe("work");
  });

  it("appends the slug below the parent", () => {
    expect(composeKeywordId("work/clients", "Acme")).toBe("work/clients/acme");
  });

  it("never produces a trailing separator for an unusable name", () => {
    expect(composeKeywordId("work", "!!!")).toBe("");
  });

  // Stalwart's keyword limit counts bytes; the id length check counts characters.
  it("leaves only one-byte characters in an id", () => {
    const id = composeKeywordId("work/clients", "Ärger & Überstunden");
    expect(new TextEncoder().encode(`$label:${id}`).length).toBe(`$label:${id}`.length);
  });
});

/** RFC 8621 keyword syntax plus the server's lowercase folding. */
const KEYWORD_RE = /^[!-~]+$/;
const isKeyword = (id: string) =>
  KEYWORD_RE.test(`$label:${id}`) && !/[(){\]%*"\\]/.test(id) && id === id.toLowerCase();

// #1613: a name without Latin letters or digits has no slug.
describe("chooseKeywordId", () => {
  it("uses the slug of the name when it has a free one", () => {
    expect(chooseKeywordId(null, "Work", [])).toBe("work");
    expect(chooseKeywordId("work", "Clients", ["work"])).toBe("work/clients");
  });

  it("gives a name with no slug of its own a valid keyword id", () => {
    for (const name of ["Работа", "Εργασία", "عمل", "עבודה", "工作", "仕事", "업무"]) {
      const id = chooseKeywordId(null, name, []);
      expect(id).toMatch(/^tag-[0-9a-z]+$/);
      expect(isKeyword(id)).toBe(true);
    }
  });

  it("gives different names different ids, and the same name the same id", () => {
    expect(chooseKeywordId(null, "Работа", [])).not.toBe(chooseKeywordId(null, "Счета", []));
    expect(chooseKeywordId(null, "Работа", [])).toBe(chooseKeywordId(null, " работа ", []));
  });

  it("does not hand a second name the slug another tag already has", () => {
    expect(chooseKeywordId(null, "Банк 1", [])).toBe("1");
    const second = chooseKeywordId(null, "Счета 1", ["1"]);
    expect(second).not.toBe("1");
    expect(second).toBe(generatedKeywordLevel("Счета 1"));
  });

  it("compares taken ids without case", () => {
    expect(chooseKeywordId(null, "Work", ["WORK"])).not.toBe("work");
  });

  it("counts on when even the generated id is taken", () => {
    const level = generatedKeywordLevel("Работа");
    expect(chooseKeywordId(null, "Работа", [level])).toBe(`${level}-2`);
    expect(chooseKeywordId(null, "Работа", [level, `${level}-2`])).toBe(`${level}-3`);
  });

  it("nests a generated id under its parent", () => {
    expect(chooseKeywordId("work", "Клиенты", ["work"])).toBe(`work/${generatedKeywordLevel("Клиенты")}`);
  });

  it("keeps the id of a renamed tag whose new name has no slug", () => {
    expect(chooseKeywordId(null, "Красный", ["blue"], "red")).toBe("red");
    expect(chooseKeywordId("work", "Клиенты", ["work"], "work/clients")).toBe("work/clients");
  });

  it("still gives a renamed tag the slug of a Latin name", () => {
    expect(chooseKeywordId(null, "Crimson", ["blue"], "red")).toBe("crimson");
  });

  it("gives a renamed tag that moves to another parent a new id", () => {
    expect(chooseKeywordId("home", "Клиенты", ["home"], "work/clients")).toBe(`home/${generatedKeywordLevel("Клиенты")}`);
  });

  it("returns nothing for an empty name", () => {
    expect(chooseKeywordId(null, "   ", [])).toBe("");
  });

  // A colour change saves the same name: the slug that is free now must not
  // replace the id the mail carries.
  it("keeps the id of an edited tag whose name keeps its slug", () => {
    const bills = generatedKeywordLevel("Счета 1");
    expect(chooseKeywordId(null, "Счета 1", [], bills, "Счета 1")).toBe(bills);
    expect(chooseKeywordId(null, "Work!", [], "from-plugin", "work")).toBe("from-plugin");
    expect(chooseKeywordId("work", "CLIENTS", ["work"], "work/old", "Clients")).toBe("work/old");
  });

  it("gives an edited tag a new id when the name gets another slug or the parent changes", () => {
    expect(chooseKeywordId(null, "Crimson", [], "from-plugin", "Red")).toBe("crimson");
    expect(chooseKeywordId("home", "Clients", ["home"], "work/clients", "Clients")).toBe("home/clients");
  });
});

describe("isKeywordNameTaken", () => {
  it("finds the same name under the same parent, ignoring case and spaces", () => {
    expect(isKeywordNameTaken(KEYWORDS, null, " work ")).toBe(true);
    expect(isKeywordNameTaken(KEYWORDS, "work", "CLIENTS")).toBe(true);
  });

  it("does not count a name under another parent or the tag being renamed", () => {
    expect(isKeywordNameTaken(KEYWORDS, null, "Clients")).toBe(false);
    expect(isKeywordNameTaken(KEYWORDS, "work", "Clients", "work/clients")).toBe(false);
  });
});

describe("getParentKeywordId", () => {
  it("drops the last level", () => {
    expect(getParentKeywordId("work/clients/acme")).toBe("work/clients");
  });

  it("returns null for a top-level tag", () => {
    expect(getParentKeywordId("work")).toBeNull();
  });
});

describe("isKeywordDescendant", () => {
  it("matches anything below the ancestor", () => {
    expect(isKeywordDescendant("work/clients/acme", "work")).toBe(true);
    expect(isKeywordDescendant("work/clients", "work")).toBe(true);
  });

  it("does not match the ancestor itself or a shared name prefix", () => {
    expect(isKeywordDescendant("work", "work")).toBe(false);
    expect(isKeywordDescendant("workshop/tools", "work")).toBe(false);
  });
});

describe("hasChildKeywords", () => {
  it("reports whether any defined tag sits below the given one", () => {
    expect(hasChildKeywords("work", KEYWORDS)).toBe(true);
    expect(hasChildKeywords("work/clients", KEYWORDS)).toBe(true);
    expect(hasChildKeywords("work/clients/acme", KEYWORDS)).toBe(false);
  });
});

describe("buildKeywordTree", () => {
  it("nests each tag under its parent and records the depth", () => {
    const [work] = buildKeywordTree(KEYWORDS);

    expect(work.id).toBe("work");
    expect(work.depth).toBe(0);
    expect(work.children.map((c) => c.id)).toEqual(["work/clients", "work/personal"]);

    const clients = work.children[0];
    expect(clients.depth).toBe(1);
    expect(clients.children.map((c) => c.id)).toEqual(["work/clients/acme"]);
    expect(clients.children[0].depth).toBe(2);
  });

  it("keeps the manual order within a level", () => {
    const reordered = [KEYWORDS[0], KEYWORDS[3], KEYWORDS[1], KEYWORDS[2]];
    const [work] = buildKeywordTree(reordered);

    expect(work.children.map((c) => c.id)).toEqual(["work/personal", "work/clients"]);
  });

  it("keeps a tag whose parent is not defined at the root", () => {
    const orphan = buildKeywordTree([kw("work/clients/acme", "Acme")]);

    expect(orphan).toHaveLength(1);
    expect(orphan[0].id).toBe("work/clients/acme");
    expect(orphan[0].depth).toBe(0);
  });

  it("returns every tag as a root when no id describes a hierarchy", () => {
    const flat = buildKeywordTree([kw("red", "Red"), kw("blue", "Blue")]);

    expect(flat.map((n) => n.id)).toEqual(["red", "blue"]);
    expect(flat.every((n) => n.depth === 0 && n.children.length === 0)).toBe(true);
  });
});

describe("filterKeywordTree", () => {
  const tree = buildKeywordTree(KEYWORDS);

  it("hands back the same nodes where nothing under them was dropped", () => {
    const all = filterKeywordTree(tree, () => true);
    expect(all[0]).toBe(tree[0]);
    const some = filterKeywordTree(tree, (node) => node.id !== "work/personal");
    // Work lost a child, so it is a new node; Clients and Acme are the same.
    expect(some[0]).not.toBe(tree[0]);
    expect(some[0].children[0]).toBe(tree[0].children[0]);
  });

  it("drops the nodes the predicate rejects", () => {
    const kept = filterKeywordTree(tree, (node) => node.id !== "work/personal");
    const [work] = kept;

    expect(work.children.map((c) => c.id)).toEqual(["work/clients"]);
  });

  it("keeps a rejected node when a descendant survives, so nothing is stranded", () => {
    const kept = filterKeywordTree(tree, (node) => node.id === "work/clients/acme");
    const [work] = kept;

    expect(work.id).toBe("work");
    expect(work.children.map((c) => c.id)).toEqual(["work/clients"]);
    expect(work.children[0].children.map((c) => c.id)).toEqual(["work/clients/acme"]);
  });

  it("keeps the depth of a surviving node so its indentation does not shift", () => {
    const kept = filterKeywordTree(tree, (node) => node.id === "work/clients/acme");

    expect(kept[0].children[0].children[0].depth).toBe(2);
  });

  it("returns nothing when the predicate rejects everything", () => {
    expect(filterKeywordTree(tree, () => false)).toEqual([]);
  });

  it("leaves the original tree untouched", () => {
    filterKeywordTree(tree, (node) => node.id === "work");

    expect(countKeywordNodes(tree)).toBe(4);
  });
});

describe("formatKeyword with nesting on", () => {
  it("joins the display name of every level", () => {
    expect(formatKeyword("work/clients/acme", KEYWORDS, true)).toBe("Work/Clients/Acme");
  });

  it("returns the plain display name for a tag with one level", () => {
    expect(formatKeyword("work", KEYWORDS, true)).toBe("Work");
  });

  it("falls back to the raw level for one this client does not know", () => {
    expect(formatKeyword("work/archive/2026", KEYWORDS, true)).toBe("Work/archive/2026");
    expect(formatKeyword("unknown", [], true)).toBe("unknown");
  });
});

describe("formatKeyword with nesting off", () => {
  it("names a tag by its own label, leaving a slash in the id uninterpreted", () => {
    // The setting says a slash means nothing, so an id that happens to contain
    // one - from before it was turned off, or from another client - is a single
    // opaque token rather than a hierarchy.
    expect(formatKeyword("work/clients/acme", KEYWORDS, false)).toBe("Acme");
    expect(formatKeyword("work", KEYWORDS, false)).toBe("Work");
  });

  it("falls back to the whole id when the tag has no definition", () => {
    expect(formatKeyword("work/archive/2026", KEYWORDS, false)).toBe("work/archive/2026");
  });
});

describe("keywordRenderings", () => {
  it("shortens by one intermediate level at a time, outermost first", () => {
    expect(keywordRenderings(["Work", "Clients", "Acme", "EU", "Sales"])).toEqual([
      "Work/Clients/Acme/EU/Sales",
      "Work/../Acme/EU/Sales",
      "Work/.../EU/Sales",
      "Work/.../Sales",
    ]);
  });

  it("collapses to a single ... as soon as the run covers more than one level", () => {
    expect(keywordRenderings(["Work", "Clients", "Acme", "Sales"])).toEqual([
      "Work/Clients/Acme/Sales",
      "Work/../Acme/Sales",
      "Work/.../Sales",
    ]);
  });

  it("uses .. for a lone intermediate level, never ...", () => {
    expect(keywordRenderings(["Work", "Clients", "Acme"])).toEqual([
      "Work/Clients/Acme",
      "Work/../Acme",
    ]);
  });

  it("has nothing to shorten without an intermediate level", () => {
    expect(keywordRenderings(["Work", "Acme"])).toEqual(["Work/Acme"]);
    expect(keywordRenderings(["Work"])).toEqual(["Work"]);
  });

  it("drops a rendering that would not come out shorter", () => {
    // "../" costs as much as the level it replaces, so shortening buys nothing.
    expect(keywordRenderings(["a", "it", "b"])).toEqual(["a/it/b"]);
    expect(keywordRenderings(["a", "x", "b"])).toEqual(["a/x/b"]);
  });
});

// How the components use the two together: resolve a tag to its display names,
// then hand the ladder to `useShortenedText` to pick a rung.
describe("keywordRenderings over formatKeywordLabels", () => {
  it("shortens a display name by the same ladder as an id", () => {
    const deep: KeywordDefinition[] = [
      kw("work", "Work"),
      kw("work/clients", "Clients"),
      kw("work/clients/acme", "Acme"),
      kw("work/clients/acme/eu", "Europe"),
    ];

    expect(keywordRenderings(formatKeywordLabels("work/clients/acme/eu", deep, true))).toEqual([
      "Work/Clients/Acme/Europe",
      "Work/../Acme/Europe",
      "Work/.../Europe",
    ]);
  });

  it("treats a slash inside one display name as part of that name, not a level", () => {
    const slashed: KeywordDefinition[] = [kw("work", "Work"), kw("work/acme-r-d", "Acme/R&D")];

    // Two levels, so there is no intermediate level to shorten.
    expect(keywordRenderings(formatKeywordLabels("work/acme-r-d", slashed, true))).toEqual([
      "Work/Acme/R&D",
    ]);
  });
});
