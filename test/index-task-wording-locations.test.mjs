import assert from "node:assert/strict";
import test from "node:test";
import { taskText } from "../packages/core/src/index-entry.ts";
import {
  reviewIndexTaskWording,
  reviewIndexTaskWordingWithLocations,
} from "../packages/core/src/index-task-wording-review.ts";

const makeEntry = (id, name, sources, tasks, overrides = {}) => ({
  id,
  name,
  kind: { value: "skill", origin: "stated" },
  sources: { value: sources, origin: "stated" },
  private: false,
  mayBeSaved: true,
  ...(tasks === undefined ? {} : { tasks }),
  ...overrides,
});

function buildSyntheticListings() {
  return [
    makeEntry(
      "dup-id",
      "First copy",
      ["skillsmp", "skills.sh"],
      {
        value: [
          { verb: "look", object: "up files" },
          { verb: "look", object: "up files" },
        ],
        origin: "stated",
      },
      { version: "1.0.0" },
    ),
    makeEntry(
      "absent-tasks",
      "No tasks listed",
      ["skills-directory"],
      undefined,
      { version: "0.2.0" },
    ),
    makeEntry(
      "dup-id",
      "Second copy",
      ["skills.sh", "agentskill.sh"],
      {
        value: [
          { verb: "look", object: "up files" },
          { verb: "lookup", object: "files" },
          { verb: "organize", object: "日本語の資料 — café" },
        ],
        origin: "worked-out",
      },
      {
        kind: { value: "tool", origin: "stated" },
        version: "2.1.0",
      },
    ),
    makeEntry("unicode-entry", "Unicode tasks", ["agentskill.sh"], {
      value: [
        { verb: "organize", object: "日本語の資料 — café" },
        { verb: "check", object: "naïve résumé 📄" },
      ],
      origin: "stated",
    }),
    makeEntry(
      "belt-entry",
      "Duplicate belt",
      ["skills-directory", "skillsmp"],
      {
        value: [
          { verb: "check", object: "naïve résumé 📄" },
          { verb: "look", object: "up  files" },
        ],
        origin: "worked-out",
      },
      {
        kind: { value: "belt", origin: "worked-out" },
        version: "3.0.0-rc.1",
      },
    ),
  ];
}

test("locates every task occurrence across the four sources with exact positions and optional version", () => {
  const listings = buildSyntheticListings();
  const detailed = reviewIndexTaskWordingWithLocations(listings);
  const summary = reviewIndexTaskWording(listings);

  // Preserve reviewIndexTaskWording output exactly (no listingIndex, taskIndex, or version).
  assert.deepEqual(
    summary,
    detailed.map((group) => ({
      phrase: group.phrase,
      splits: group.splits.map((split) => ({
        verb: split.verb,
        object: split.object,
        referenceCount: split.referenceCount,
        examples: split.examples.map(({ id, name, kind, origin, sources }) => ({
          id,
          name,
          kind,
          origin,
          sources,
        })),
      })),
    })),
  );

  // Reconcile every occurrence, position, field, and count directly against the input.
  const expectedByKey = new Map();
  let expectedTotal = 0;
  for (let listingIndex = 0; listingIndex < listings.length; listingIndex++) {
    const entry = listings[listingIndex];
    if (entry.tasks === undefined) continue;
    for (let taskIndex = 0; taskIndex < entry.tasks.value.length; taskIndex++) {
      const task = entry.tasks.value[taskIndex];
      const phrase = taskText(task);
      const key = JSON.stringify([phrase, task.verb, task.object]);
      const list = expectedByKey.get(key) ?? [];
      const expectedExample = {
        id: entry.id,
        name: entry.name,
        kind: entry.kind.value,
        origin: entry.tasks.origin,
        sources: [...entry.sources.value],
        listingIndex,
        taskIndex,
        ...(entry.version === undefined ? {} : { version: entry.version }),
      };
      list.push(expectedExample);
      expectedByKey.set(key, list);
      expectedTotal++;
    }
  }

  let actualTotal = 0;
  const seenKeys = new Set();
  for (const group of detailed) {
    for (const split of group.splits) {
      const key = JSON.stringify([group.phrase, split.verb, split.object]);
      assert.ok(!seenKeys.has(key), `duplicate split key: ${key}`);
      seenKeys.add(key);

      const expectedExamples = expectedByKey.get(key);
      assert.ok(expectedExamples !== undefined, `unexpected split: ${key}`);
      assert.equal(split.referenceCount, expectedExamples.length);
      assert.equal(split.examples.length, expectedExamples.length);
      assert.deepEqual(split.examples, expectedExamples);
      actualTotal += split.referenceCount;
    }
  }

  assert.equal(seenKeys.size, expectedByKey.size);
  assert.equal(actualTotal, expectedTotal);

  // Verify repeated id, repeated task inside one listing, source order, and absent version key.
  const lookUpGroup = detailed.find((g) => g.phrase === "look up files");
  assert.ok(lookUpGroup);
  assert.deepEqual(
    lookUpGroup.splits.map((s) => ({
      verb: s.verb,
      object: s.object,
      positions: s.examples.map((e) => [
        e.listingIndex,
        e.taskIndex,
        e.version,
      ]),
      sources: s.examples.map((e) => e.sources),
    })),
    [
      {
        verb: "look",
        object: "up files",
        positions: [
          [0, 0, "1.0.0"],
          [0, 1, "1.0.0"],
          [2, 0, "2.1.0"],
        ],
        sources: [
          ["skillsmp", "skills.sh"],
          ["skillsmp", "skills.sh"],
          ["skills.sh", "agentskill.sh"],
        ],
      },
    ],
  );

  // Distinct spelling with double space stays its own group.
  assert.ok(detailed.some((g) => g.phrase === "look up  files"));
  // Distinct verb/object split is kept separate.
  const lookupGroup = detailed.find((g) => g.phrase === "lookup files");
  assert.ok(lookupGroup);
  assert.deepEqual(lookupGroup.splits[0].examples[0].listingIndex, 2);
  assert.deepEqual(lookupGroup.splits[0].examples[0].taskIndex, 1);

  // Entry without version omits the version property rather than setting undefined.
  const unicodeGroup = detailed.find(
    (g) => g.phrase === "check naïve résumé 📄",
  );
  assert.ok(unicodeGroup);
  const withoutVersion = unicodeGroup.splits[0].examples[0];
  assert.equal(withoutVersion.listingIndex, 3);
  assert.equal(withoutVersion.taskIndex, 1);
  assert.equal(Object.hasOwn(withoutVersion, "version"), false);
  const withVersion = unicodeGroup.splits[0].examples[1];
  assert.equal(withVersion.listingIndex, 4);
  assert.equal(withVersion.taskIndex, 0);
  assert.equal(withVersion.version, "3.0.0-rc.1");

  // All four current source identifiers appeared in the input and output.
  const seenSources = new Set(
    detailed.flatMap((g) =>
      g.splits.flatMap((s) => s.examples.flatMap((e) => e.sources)),
    ),
  );
  assert.deepEqual([...seenSources].sort(), [
    "agentskill.sh",
    "skills-directory",
    "skills.sh",
    "skillsmp",
  ]);
});

test("returns detached examples whose mutations do not affect the input or repeat calls", () => {
  const listings = buildSyntheticListings();
  const inputBefore = structuredClone(listings);

  const first = reviewIndexTaskWordingWithLocations(listings);
  const firstSnapshot = structuredClone(first);

  // Mutate returned output thoroughly.
  first[0].phrase = "mutated";
  first[0].splits[0].referenceCount = 999;
  first[0].splits[0].examples[0].id = "mutated-id";
  first[0].splits[0].examples[0].sources.push("mutated-source");
  first[0].splits[0].examples.pop();

  assert.deepEqual(listings, inputBefore);
  assert.deepEqual(
    reviewIndexTaskWordingWithLocations(listings),
    firstSnapshot,
  );

  // Mutate input after calling; previously returned snapshot remains intact.
  const second = reviewIndexTaskWordingWithLocations(listings);
  listings[0].sources.value.push("later-source");
  listings[0].tasks.value[0].object = "changed object";
  listings[0].version = "9.9.9";

  assert.deepEqual(second, firstSnapshot);
});

test("returns empty array for empty input or entries without tasks", () => {
  assert.deepEqual(reviewIndexTaskWordingWithLocations([]), []);
  assert.deepEqual(
    reviewIndexTaskWordingWithLocations([
      makeEntry("none", "None", ["skillsmp"], undefined),
    ]),
    [],
  );
});

test("rejects non-array input, sparse arrays, and invalid entries with no side effects", () => {
  assert.throws(
    () => reviewIndexTaskWordingWithLocations("not-an-array"),
    /listings must be an array/,
  );
  assert.throws(
    () => reviewIndexTaskWording("not-an-array"),
    /listings must be an array/,
  );

  const sparse = [
    makeEntry("one", "One", ["skillsmp"], undefined),
    ,
    makeEntry("two", "Two", ["skills.sh"], undefined),
  ];
  assert.throws(
    () => reviewIndexTaskWordingWithLocations(sparse),
    /listings\[1\] is missing/,
  );
  assert.throws(
    () => reviewIndexTaskWording(sparse),
    /listings\[1\] is missing/,
  );

  const invalid = [
    makeEntry("bad", "Bad", ["skills-directory"], {
      value: [{ verb: "LOOK", object: "files" }],
      origin: "stated",
    }),
  ];
  const invalidBefore = structuredClone(invalid);
  assert.throws(() => reviewIndexTaskWordingWithLocations(invalid), /verb/);
  assert.throws(() => reviewIndexTaskWording(invalid), /verb/);
  assert.deepEqual(invalid, invalidBefore);
});
