import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import {
  explainHitWordContext,
  explainQueryWordContext,
} from "../packages/core/src/query-detail-word-context.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const makeEntry = (id, overrides = {}) => ({
  id,
  name: id,
  kind: marked("skill"),
  sources: marked(["synthetic"]),
  private: false,
  mayBeSaved: true,
  ...overrides,
});

test("shows a trailing window with leading ellipsis for a match near the end", () => {
  const padding = "routine background maintenance steps ".repeat(8);
  const description = `${padding}and finally verify retention checksums`;
  const entries = [
    makeEntry("end-match", {
      name: "Archive Checker",
      description,
    }),
  ];

  const result = searchIndex(entries, { text: "retention" });
  const detail = explainQueryWordContext(result, entries);
  const hit = detail.hits[0];

  assert.equal(detail.excerptCount, 1);
  assert.equal(detail.missingEntryCount, 0);
  assert.equal(hit.status, "excerpt");
  assert.equal(hit.line, result.hits[0].line);
  assert.ok(hit.excerpt !== undefined);
  assert.ok(hit.excerpt.startsWith("…"));
  assert.ok(!hit.excerpt.endsWith("…"));
  assert.match(hit.excerpt, /retention/);
  assert.equal(hit.text, hit.excerpt);
});

test("splits separated terms into separate windows and marks omissions", () => {
  const start = "general overview of local setup ".repeat(7);
  const middle = "unrelated intermediate catalog notes ".repeat(8);
  const tail = "closing notes about manual cleanup ".repeat(4);
  const description = `${start}quarantine phase starts here ${middle}rollback target applies here ${tail}`;
  const entries = [
    makeEntry("separated", {
      name: "Release Helper",
      description,
    }),
  ];

  const result = searchIndex(entries, { text: "quarantine rollback" });
  const detail = explainHitWordContext(result.hits[0], entries[0], {
    contextChars: 20,
    maxWindows: 3,
    maxLength: 220,
  });

  assert.equal(detail.status, "excerpt");
  assert.ok(detail.excerpt !== undefined);
  assert.ok(detail.windows !== undefined);
  assert.equal(detail.windows.length, 2);
  assert.match(detail.excerpt, /^….*quarantine.* … .*rollback.*…$/);
});

test("combines overlapping windows for repeated words without duplicating text", () => {
  const padding = "introductory summary line ".repeat(8);
  const description = `${padding}audit first then audit second and audit third ${padding}`;
  const entries = [
    makeEntry("repeated-close", {
      name: "Review Helper",
      description,
    }),
  ];

  const result = searchIndex(entries, { text: "audit" });
  const detail = explainHitWordContext(result.hits[0], entries[0], {
    contextChars: 24,
  });

  assert.equal(detail.status, "excerpt");
  assert.ok(detail.windows !== undefined);
  assert.equal(detail.windows.length, 1);
  assert.ok(detail.excerpt !== undefined);
  assert.match(detail.excerpt, /audit first then audit second and audit third/);
  assert.ok(detail.excerpt.startsWith("…"));
  assert.ok(detail.excerpt.endsWith("…"));
});

test("keeps repeated nearby matches within the excerpt length budget", () => {
  const description = `${"routine background details ".repeat(10)}${"audit ".repeat(2000)}end`;
  const entries = [makeEntry("repeated-long", { description })];
  const result = searchIndex(entries, { text: "audit" });
  const detail = explainHitWordContext(result.hits[0], entries[0]);

  assert.equal(detail.status, "excerpt");
  assert.ok(detail.excerpt !== undefined);
  assert.ok(detail.excerpt.length <= 220);
  assert.match(detail.excerpt, /audit/);
});

test("locates compatibility characters after whole-field NFKC normalization", () => {
  const prefix = "routine background details ".repeat(10);
  const description = `${prefix}Accept weights in ㎏ and more text here to clip it.`;
  const entries = [makeEntry("compatibility-unit", { description })];
  const result = searchIndex(entries, { text: "kg" });
  const detail = explainHitWordContext(result.hits[0], entries[0]);

  assert.equal(detail.status, "excerpt");
  assert.match(detail.excerpt ?? "", /㎏/);
  assert.equal(detail.unlocatedDescriptionWords, undefined);
});

test("maps decomposed Hangul after whole-field NFKC normalization", () => {
  const prefix = "routine background details ".repeat(10);
  const description = `${prefix}The syllable 가 appears here in a clipped description.`;
  const entries = [makeEntry("decomposed-hangul", { description })];
  const result = searchIndex(entries, { text: "가" });
  const detail = explainHitWordContext(result.hits[0], entries[0]);

  assert.equal(detail.status, "excerpt");
  assert.match(detail.excerpt ?? "", /가/);
  assert.equal(detail.unlocatedDescriptionWords, undefined);
});

test("maps final sigma using whole-field lowercase normalization", () => {
  const prefix = "routine background details ".repeat(10);
  const description = `${prefix}ΟΔΟΣ is the word here in a clipped description.`;
  const entries = [makeEntry("final-sigma", { description })];
  const result = searchIndex(entries, { text: "οδος" });
  const detail = explainHitWordContext(result.hits[0], entries[0]);

  assert.equal(detail.status, "excerpt");
  assert.match(detail.excerpt ?? "", /ΟΔΟΣ/);
  assert.equal(detail.unlocatedDescriptionWords, undefined);
});

test("respects maxWindows for repeated words spread far apart", () => {
  const gap = "filler text between sections ".repeat(10);
  const description = `${gap}beacon one ${gap}beacon two ${gap}beacon three ${gap}beacon four`;
  const entries = [
    makeEntry("repeated-far", {
      name: "Signal Helper",
      description,
    }),
  ];

  const result = searchIndex(entries, { text: "beacon" });
  const detail = explainHitWordContext(result.hits[0], entries[0], {
    contextChars: 12,
    maxWindows: 2,
    maxLength: 220,
  });

  assert.equal(detail.status, "excerpt");
  assert.ok(detail.windows !== undefined);
  assert.equal(detail.windows.length, 2);
  assert.ok(detail.excerpt !== undefined);
  assert.match(detail.excerpt, /beacon one/);
  assert.match(detail.excerpt, /beacon two/);
  assert.ok(detail.excerpt.endsWith("…"));
});

test("keeps description words whose excerpt windows were dropped in the explanation", () => {
  const gap = "unrelated catalog background information ".repeat(12);
  const description = `${gap}alpha ${gap}beta ${gap}gamma ${gap}delta`;
  const entries = [
    makeEntry("dropped-word", {
      name: "Compact Helper",
      description,
    }),
  ];

  const result = searchIndex(entries, { text: "alpha beta gamma delta" });
  const detail = explainHitWordContext(result.hits[0], entries[0], {
    contextChars: 8,
    maxWindows: 3,
  });

  assert.equal(detail.status, "excerpt");
  assert.match(detail.excerpt ?? "", /alpha/);
  assert.match(detail.excerpt ?? "", /beta/);
  assert.match(detail.excerpt ?? "", /gamma/);
  assert.doesNotMatch(detail.excerpt ?? "", /delta/);
  assert.match(detail.text ?? "", /clipped description: description\(delta\)/);
});

test("does not count a token fragment in a kept window as located evidence", () => {
  const description = `${"routine background details ".repeat(8)}zzzzaudit-logsomethinglong~~~~~~~~~ alpha ${"filler words here to pad the middle section ".repeat(10)}audit end`;
  const entries = [makeEntry("fragment-is-not-evidence", { description })];
  const result = searchIndex(entries, { text: "alpha audit" });
  const detail = explainHitWordContext(result.hits[0], entries[0], {
    maxWindows: 1,
  });

  assert.equal(detail.status, "excerpt");
  assert.match(detail.excerpt ?? "", /audit-logsomethinglong/);
  assert.match(detail.text ?? "", /clipped description: description\(audit\)/);
});

test("handles combining characters without drifting offsets or splitting marks", () => {
  const prefix =
    "Overview with decomposed cafe\u0301 and resume\u0301 entries ".repeat(5);
  const description = `${prefix}for reviewing nai\u0308ve notes at cafe\u0301 later`;
  const entries = [
    makeEntry("combining", {
      name: "Unicode Reader",
      description,
    }),
  ];

  const result = searchIndex(entries, { text: "naïve" });
  const detail = explainHitWordContext(result.hits[0], entries[0], {
    contextChars: 18,
  });

  assert.equal(detail.status, "excerpt");
  assert.ok(detail.excerpt !== undefined);
  assert.match(detail.excerpt, /nai\u0308ve/);
  assert.ok(!detail.excerpt.startsWith("\u0308"));
  assert.ok(!detail.excerpt.startsWith("…\u0308"));
});

test("keeps existing field explanation when match is only in the task field", () => {
  const longDescription = "general overview text ".repeat(12);
  const entries = [
    makeEntry("task-only", {
      name: "Compact Utility",
      description: longDescription,
      tasks: marked([{ verb: "verify", object: "checksums" }]),
    }),
  ];

  const result = searchIndex(entries, { text: "checksums" });
  const detail = explainQueryWordContext(result, entries);
  const hit = detail.hits[0];

  assert.equal(detail.excerptCount, 0);
  assert.equal(hit.status, "explanation");
  assert.equal(hit.excerpt, undefined);
  assert.ok(hit.explanation !== undefined);
  assert.match(hit.text ?? "", /omitted field: task\(checksums\)/);
});

test("keeps field explanation without inventing a quote when description evidence is missing", () => {
  const entries = [
    makeEntry("unlocated", {
      name: "Synthetic Tool",
      description: "short summary without target word",
    }),
  ];
  const fabricatedHit = {
    id: "unlocated",
    line: "Synthetic Tool [skill] - short summary…",
    matched: [{ field: "description", word: "ghost" }],
  };

  const detail = explainHitWordContext(fabricatedHit, entries[0]);

  assert.equal(detail.status, "explanation");
  assert.equal(detail.excerpt, undefined);
  assert.deepEqual(detail.unlocatedDescriptionWords, ["ghost"]);
  assert.match(detail.text ?? "", /omitted field: description\(ghost\)/);
});

test("reports missing snapshot entry honestly without throwing or inventing a quote", () => {
  const entries = [
    makeEntry("present", {
      name: "Present Tool",
      description: "present summary",
    }),
  ];
  const result = {
    hits: [
      {
        id: "absent",
        line: "Absent Tool [skill] - summary…",
        matched: [{ field: "description", word: "retention" }],
      },
      ...searchIndex(entries, { text: "present" }).hits,
    ],
    total: 2,
    hidden: { total: 0, best: [] },
  };

  const detail = explainQueryWordContext(result, entries);

  assert.equal(detail.missingEntryCount, 1);
  assert.equal(detail.excerptCount, 0);
  assert.equal(detail.hits[0].status, "missing-entry");
  assert.equal(detail.hits[0].excerpt, undefined);
  assert.equal(detail.hits[0].text, "entry missing from snapshot");
  assert.equal(detail.hits[1].status, "visible");
});

test("preserves original short lines, ordering, pagination, and input immutability", () => {
  const pad = "common introductory text ".repeat(9);
  const entries = [
    makeEntry("alpha", {
      name: "Alpha Tool",
      description: `${pad}needle alpha`,
      category: marked("security"),
    }),
    makeEntry("beta", {
      name: "Beta Tool",
      description: `${pad}needle beta`,
      category: marked("security"),
    }),
    makeEntry("gamma", {
      name: "Gamma Tool",
      description: `${pad}needle gamma`,
      category: marked("operations"),
    }),
  ];

  const result = searchIndex(entries, {
    text: "needle",
    filters: { category: "security" },
    limit: 1,
    offset: 0,
  });
  const snapshotBefore = structuredClone(result);
  const detail = explainQueryWordContext(result, entries);

  assert.deepEqual(result, snapshotBefore);
  assert.equal(detail.total, result.total);
  assert.equal(detail.nextOffset, result.nextOffset);
  assert.deepEqual(detail.hidden, result.hidden);
  assert.equal(detail.hits.length, 1);
  assert.equal(detail.hits[0].id, result.hits[0].id);
  assert.equal(detail.hits[0].line, result.hits[0].line);
  assert.equal(detail.hits[0].status, "excerpt");
  assert.match(detail.hits[0].excerpt ?? "", /needle alpha/);
});
