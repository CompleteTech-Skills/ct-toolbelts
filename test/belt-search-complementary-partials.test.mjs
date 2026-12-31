import assert from "node:assert/strict";
import test from "node:test";
import { searchBelts } from "../packages/core/src/belt-search.ts";

const needs = ["review pull requests", "run tests", "deploy service"];

function makeEntry(id, name, tasks) {
  return {
    id,
    name,
    kind: { value: "belt", origin: "stated" },
    sources: { value: ["https://example.test/belt"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    tasks: {
      value: tasks.map(([verb, object]) => ({ verb, object })),
      origin: "stated",
    },
  };
}

function candidate(source, id, name, tasks) {
  return { source, entry: makeEntry(id, name, tasks) };
}

const review = ["review", "pull requests"];
const tests = ["run", "tests"];
const deploy = ["deploy", "service"];
const fullTasks = [review, tests, deploy];

function byId(result) {
  return new Map(
    result.matches.map((match) => [match.candidate.entry.id, match]),
  );
}

test("public complete belt wins without combining complementary local partials", async () => {
  const savedReview = candidate("saved", "saved:shared-review", "Shared", [
    review,
  ]);
  const savedTests = candidate("saved", "saved:shared-tests", "Shared", [
    tests,
  ]);
  const importedDeploy = candidate(
    "imported",
    "imported:deploy",
    "Imported Deploy",
    [deploy],
  );
  const publicFull = makeEntry("public:full", "Public Full", fullTasks);

  const result = await searchBelts({
    needs,
    local: async () => [savedReview, savedTests, importedDeploy],
    publicBelts: async () => [publicFull],
  });

  assert.equal(result.next, "offer-belt");
  assert.equal(result.publicUnavailable, false);
  assert.deepEqual(result.matches[0].candidate.entry.id, "public:full");
  assert.equal(result.matches[0].covers, true);
  assert.deepEqual(result.matches[0].matched, needs);
  assert.deepEqual(result.matches[0].missing, []);

  const matches = byId(result);
  assert.deepEqual(matches.get("saved:shared-review").matched, [needs[0]]);
  assert.deepEqual(matches.get("saved:shared-review").missing, needs.slice(1));
  assert.deepEqual(matches.get("saved:shared-tests").matched, [needs[1]]);
  assert.deepEqual(matches.get("saved:shared-tests").missing, [
    needs[0],
    needs[2],
  ]);
  assert.deepEqual(matches.get("imported:deploy").matched, [needs[2]]);
  assert.deepEqual(matches.get("imported:deploy").missing, needs.slice(0, 2));
  assert.equal(result.matches.length, 4);
});

test("unavailable public list keeps each local partial separate and marks unavailability", async () => {
  const saved = candidate("saved", "saved:review", "Shared", [review]);
  const imported = candidate("imported", "imported:tests", "Shared", [tests]);

  const result = await searchBelts({
    needs,
    local: async () => [saved, imported],
    publicBelts: async () => {
      throw new Error("synthetic public list outage");
    },
  });

  assert.equal(result.next, "offer-partial");
  assert.equal(result.publicUnavailable, true);
  assert.deepEqual(
    result.matches.map((match) => match.candidate.entry.id),
    ["saved:review", "imported:tests"],
  );
  assert.deepEqual(result.matches[0].matched, [needs[0]]);
  assert.deepEqual(result.matches[0].missing, needs.slice(1));
  assert.deepEqual(result.matches[1].matched, [needs[1]]);
  assert.deepEqual(result.matches[1].missing, [needs[0], needs[2]]);
  assert.match(result.message, /public belts are unavailable/i);
});

test("saving a full belt makes it the complete local match", async () => {
  const savedFull = candidate("saved", "saved:full", "Newly Saved", fullTasks);
  const imported = candidate("imported", "imported:review", "Review Only", [
    review,
  ]);

  const result = await searchBelts({
    needs,
    local: async () => [imported, savedFull],
    publicBelts: async () => [],
  });

  assert.equal(result.next, "offer-belt");
  assert.equal(result.publicUnavailable, false);
  assert.equal(result.matches[0].candidate.entry.id, "saved:full");
  assert.equal(result.matches[0].covers, true);
  assert.deepEqual(result.matches[0].matched, needs);
  assert.deepEqual(result.matches[0].missing, []);
  assert.deepEqual(result.matches[1].matched, [needs[0]]);
  assert.deepEqual(result.matches[1].missing, needs.slice(1));
});

test("equally relevant repeated-name candidates keep identity and order across input permutations", async () => {
  const first = candidate("saved", "saved:alpha", "Shared", [review]);
  const second = candidate("saved", "saved:beta", "Shared", [tests]);
  const expected = ["saved:alpha", "saved:beta"];

  for (const local of [
    [first, second],
    [second, first],
  ]) {
    const result = await searchBelts({
      needs,
      local: async () => local,
      publicBelts: async () => [],
    });
    assert.deepEqual(
      result.matches.map((match) => match.candidate.entry.id),
      expected,
    );
    assert.deepEqual(
      result.matches.map((match) => match.matched),
      [[needs[0]], [needs[1]]],
    );
    assert.deepEqual(
      result.matches.map((match) => match.missing),
      [
        [needs[1], needs[2]],
        [needs[0], needs[2]],
      ],
    );
    assert.equal(result.next, "offer-partial");
    assert.equal(result.publicUnavailable, false);
  }
});

test("when every candidate misses, search moves to single items", async () => {
  const unrelatedSaved = candidate("saved", "saved:images", "Image Belt", [
    ["resize", "images"],
  ]);
  const unrelatedPublic = makeEntry("public:writing", "Writing Belt", [
    ["edit", "documents"],
  ]);

  const result = await searchBelts({
    needs,
    local: async () => [unrelatedSaved],
    publicBelts: async () => [unrelatedPublic],
  });

  assert.deepEqual(result.matches, []);
  assert.equal(result.next, "single-items");
  assert.equal(result.publicUnavailable, false);
  assert.match(result.message, /no belt fits/i);
});
