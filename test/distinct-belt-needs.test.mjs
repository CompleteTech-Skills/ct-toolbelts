import assert from "node:assert/strict";
import test from "node:test";
import { searchBelts } from "../packages/core/src/belt-search.ts";

function entry(id, name, tasks) {
  return {
    id,
    name,
    kind: { value: "belt", origin: "stated" },
    tasks: { value: tasks, origin: "stated" },
    sources: { value: ["https://example.test/belt"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function task(verb, object) {
  return { verb, object };
}

test("searchBelts counts exact repeated needs once and preserves source priority", async () => {
  const needs = [
    "review pull requests",
    "run tests",
    "summarize reports",
    "review pull requests",
    "review pull requests",
  ];
  const local = [
    {
      source: "saved",
      entry: entry("belt:review", "Review Belt", [
        task("review", "pull requests"),
      ]),
    },
    {
      source: "saved",
      entry: entry("belt:complete-local", "Complete Local", [
        task("run", "tests"),
        task("summarize", "reports"),
      ]),
    },
    {
      source: "imported",
      entry: entry("belt:complete-imported", "Complete Imported", [
        task("run", "tests"),
        task("summarize", "reports"),
      ]),
    },
  ];
  const publicCover = entry("belt:public", "Public Complete", [
    task("review", "pull requests"),
    task("run", "tests"),
    task("summarize", "reports"),
  ]);

  const result = await searchBelts({
    needs,
    local: async () => local,
    publicBelts: async () => [publicCover],
  });

  assert.equal(result.next, "offer-belt");
  assert.equal(result.message, "Found 1 matching belt covering the job.");
  assert.deepEqual(
    result.matches.map((match) => match.candidate.entry.id),
    [
      "belt:public",
      "belt:complete-local",
      "belt:review",
      "belt:complete-imported",
    ],
  );
  assert.deepEqual(result.matches[0].matched, [
    "review pull requests",
    "run tests",
    "summarize reports",
  ]);
  assert.deepEqual(result.matches[0].missing, []);
  assert.deepEqual(result.matches[1].matched, [
    "run tests",
    "summarize reports",
  ]);
  assert.deepEqual(result.matches[1].missing, ["review pull requests"]);
  assert.deepEqual(result.matches[2].matched, ["review pull requests"]);
  assert.deepEqual(result.matches[2].missing, [
    "run tests",
    "summarize reports",
  ]);
  assert.equal(result.matches[3].candidate.source, "imported");
});

test("partial explanation lists each distinct need once in input order", async () => {
  const result = await searchBelts({
    needs: [
      "review pull requests",
      "run tests",
      "review pull requests",
      "Review pull requests",
    ],
    local: async () => [
      {
        source: "saved",
        entry: entry("belt:partial", "Review Belt", [
          task("review", "pull requests"),
        ]),
      },
    ],
    publicBelts: async () => [],
  });

  assert.equal(result.next, "offer-partial");
  assert.deepEqual(result.matches[0].matched, [
    "review pull requests",
    "Review pull requests",
  ]);
  assert.deepEqual(result.matches[0].missing, ["run tests"]);
  assert.equal(
    result.message,
    'No belt covers every need. Top saved-first match "Review Belt" is missing: run tests.',
  );
});

test("falls back to single items when no distinct need matches a belt", async () => {
  const result = await searchBelts({
    needs: ["deploy cluster", "deploy cluster"],
    local: async () => [],
    publicBelts: async () => [
      entry("belt:unrelated", "Image Belt", [task("resize", "images")]),
    ],
  });

  assert.deepEqual(result.matches, []);
  assert.equal(result.next, "single-items");
  assert.equal(
    result.message,
    "No belt fits this job. Single items come next.",
  );
});
