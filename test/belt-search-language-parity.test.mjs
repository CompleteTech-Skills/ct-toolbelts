import assert from "node:assert/strict";
import test from "node:test";
import { rankBelts } from "../packages/core/src/belt-search.ts";

function belt(id, name, tasks, source = "public") {
  return {
    source,
    entry: {
      id,
      name,
      kind: { value: "belt", origin: "stated" },
      sources: { value: ["https://example.test/belt"], origin: "stated" },
      private: false,
      mayBeSaved: true,
      tasks: {
        value: tasks.map((object) => ({ verb: "handle", object })),
        origin: "stated",
      },
    },
  };
}

test("matches a task across composed and decomposed spellings", () => {
  const composedNeed = "handle café files";
  const decomposed = "cafe\u0301 files";
  const ranked = rankBelts(
    [composedNeed],
    [belt("belt:cafe", "Cafe", [decomposed])],
  );

  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].covers, true);
  assert.deepEqual(ranked[0].matched, [composedNeed]);
  assert.deepEqual(ranked[0].missing, []);
});

test("keeps marked words distinct from words with the same base letters", () => {
  const plain = belt("belt:plain", "Plain", ["resume files"]);
  const marked = belt("belt:marked", "Marked", ["résumé files"]);
  const ranked = rankBelts(["resume files", "résumé files"], [plain, marked]);

  assert.deepEqual(
    ranked.map((match) => ({
      id: match.candidate.entry.id,
      matched: match.matched,
      missing: match.missing,
    })),
    [
      {
        id: "belt:marked",
        matched: ["résumé files"],
        missing: ["resume files"],
      },
      {
        id: "belt:plain",
        matched: ["resume files"],
        missing: ["résumé files"],
      },
    ],
  );
});

test("preserves need wording and established source and English ordering", () => {
  const exactNeed = "review pull requests";
  const saved = belt("belt:saved", "Zulu", ["review pull requests"], "saved");
  const imported = belt(
    "belt:imported",
    "Alpha",
    ["review pull requests"],
    "imported",
  );
  const publicZ = belt("belt:z-public", "Zulu", ["review pull requests"]);
  const publicA = belt("belt:a-public", "Alpha", ["review pull requests"]);

  const ranked = rankBelts(
    [exactNeed, "run tests"],
    [publicZ, publicA, imported, saved],
  );

  assert.deepEqual(
    ranked.map((match) => match.candidate.entry.id),
    ["belt:saved", "belt:imported", "belt:a-public", "belt:z-public"],
  );
  assert.deepEqual(ranked[0].matched, [exactNeed]);
  assert.deepEqual(ranked[0].missing, ["run tests"]);
});
