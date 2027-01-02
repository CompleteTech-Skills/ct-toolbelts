import assert from "node:assert/strict";
import test from "node:test";
import { searchBelts } from "../packages/core/src/belt-search.ts";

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

function resultSummary(result) {
  return {
    top: result.matches[0]
      ? {
          source: result.matches[0].candidate.source,
          id: result.matches[0].candidate.entry.id,
          covers: result.matches[0].covers,
          matched: result.matches[0].matched,
          missing: result.matches[0].missing,
        }
      : null,
    next: result.next,
  };
}

test("refining and relaxing needs changes offers without changing the library", async () => {
  const saved = {
    source: "saved",
    entry: makeEntry("belt:saved", "Saved Belt", [["review", "pull requests"]]),
  };
  const imported = {
    source: "imported",
    entry: makeEntry("belt:imported", "Imported Belt", [
      ["review", "pull requests"],
      ["run", "tests"],
    ]),
  };
  const publicEntry = makeEntry("belt:public", "Public Belt", [
    ["review", "pull requests"],
    ["run", "tests"],
    ["check", "accessibility"],
  ]);
  const localLibrary = [saved, imported];
  const publicLibrary = [publicEntry];
  const localBefore = structuredClone(localLibrary);
  const publicBefore = structuredClone(publicLibrary);
  const local = async () => localLibrary;
  const publicBelts = async () => publicLibrary;

  const initial = await searchBelts({
    needs: ["review pull requests"],
    local,
    publicBelts,
  });
  assert.deepEqual(
    initial.matches.map((match) => match.candidate.entry.id),
    ["belt:saved", "belt:imported", "belt:public"],
  );
  assert.deepEqual(
    initial.matches.map(({ covers, missing }) => ({ covers, missing })),
    [
      { covers: true, missing: [] },
      { covers: true, missing: [] },
      { covers: true, missing: [] },
    ],
  );
  assert.deepEqual(resultSummary(initial), {
    top: {
      source: "saved",
      id: "belt:saved",
      covers: true,
      matched: ["review pull requests"],
      missing: [],
    },
    next: "offer-belt",
  });

  const twoNeeds = await searchBelts({
    needs: ["review pull requests", "run tests"],
    local,
    publicBelts,
  });
  assert.deepEqual(
    twoNeeds.matches.map((match) => match.candidate.entry.id),
    ["belt:imported", "belt:public", "belt:saved"],
  );
  assert.deepEqual(resultSummary(twoNeeds), {
    top: {
      source: "imported",
      id: "belt:imported",
      covers: true,
      matched: ["review pull requests", "run tests"],
      missing: [],
    },
    next: "offer-belt",
  });
  assert.deepEqual(twoNeeds.matches[2].missing, ["run tests"]);

  const threeNeeds = await searchBelts({
    needs: ["review pull requests", "run tests", "check accessibility"],
    local,
    publicBelts,
  });
  assert.deepEqual(
    threeNeeds.matches.map((match) => match.candidate.entry.id),
    ["belt:public", "belt:saved", "belt:imported"],
  );
  assert.deepEqual(resultSummary(threeNeeds), {
    top: {
      source: "public",
      id: "belt:public",
      covers: true,
      matched: ["review pull requests", "run tests", "check accessibility"],
      missing: [],
    },
    next: "offer-belt",
  });
  assert.deepEqual(
    threeNeeds.matches.map(({ covers, missing }) => ({ covers, missing })),
    [
      { covers: true, missing: [] },
      { covers: false, missing: ["run tests", "check accessibility"] },
      { covers: false, missing: ["check accessibility"] },
    ],
  );

  const fourNeeds = await searchBelts({
    needs: [
      "review pull requests",
      "run tests",
      "check accessibility",
      "write documentation",
    ],
    local,
    publicBelts,
  });
  assert.deepEqual(resultSummary(fourNeeds), {
    top: {
      source: "saved",
      id: "belt:saved",
      covers: false,
      matched: ["review pull requests"],
      missing: ["run tests", "check accessibility", "write documentation"],
    },
    next: "offer-partial",
  });
  assert.ok(fourNeeds.matches.every((match) => !match.covers));
  assert.deepEqual(
    fourNeeds.matches.map(({ missing }) => missing),
    [
      ["run tests", "check accessibility", "write documentation"],
      ["check accessibility", "write documentation"],
      ["write documentation"],
    ],
  );
  assert.match(fourNeeds.message, /write documentation/);

  const withoutPublic = await searchBelts({
    needs: ["review pull requests", "run tests", "check accessibility"],
    local,
    publicBelts: async () => {
      throw new Error("public source unavailable");
    },
  });
  assert.equal(withoutPublic.publicUnavailable, true);
  assert.deepEqual(resultSummary(withoutPublic), {
    top: {
      source: "saved",
      id: "belt:saved",
      covers: false,
      matched: ["review pull requests"],
      missing: ["run tests", "check accessibility"],
    },
    next: "offer-partial",
  });
  assert.match(withoutPublic.message, /public belts are unavailable/i);

  const relaxed = await searchBelts({
    needs: ["review pull requests"],
    local,
    publicBelts,
  });
  assert.equal(relaxed.publicUnavailable, false);
  assert.deepEqual(resultSummary(relaxed), resultSummary(initial));
  assert.deepEqual(relaxed.matches, initial.matches);
  assert.deepEqual(localLibrary, localBefore);
  assert.deepEqual(publicLibrary, publicBefore);
});
