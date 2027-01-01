import assert from "node:assert/strict";
import test from "node:test";
import { explainBeltCoverageByOrigin } from "../packages/core/src/belt-coverage-by-origin.ts";
import { searchBelts } from "../packages/core/src/belt-search.ts";

function belt(id, ...phrases) {
  return {
    id,
    name: "Release kit",
    kind: { value: "belt", origin: "stated" },
    sources: { value: ["example"], origin: "stated" },
    useCases: { value: phrases, origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function search(needs, { saved = [], imported = [], published = [] } = {}) {
  return searchBelts({
    needs,
    local: async () => [
      ...imported.map((entry) => ({ entry, source: "imported" })),
      ...saved.map((entry) => ({ entry, source: "saved" })),
    ],
    publicBelts: async () => {
      if (published === null) throw new Error("offline");
      return published;
    },
  });
}

test("complementary matches stay partial and retain the first alternative by rank and origin", async () => {
  const result = await search(
    [
      "build site",
      "send email",
      "run tests",
      "check links",
      "and",
      "run tests",
    ],
    {
      saved: [
        belt("s3", "run test"),
        belt("s2", "run test"),
        belt("s1", "build site"),
      ],
      imported: [
        { ...belt("i", "run tests", "check links"), version: "2.0.0" },
      ],
      published: [belt("p", "send email", "run tests", "check links")],
    },
  );
  const before = structuredClone(result);
  const report = explainBeltCoverageByOrigin(result);

  assert.deepEqual(result, before);
  assert.equal(report.next, "offer-partial");
  assert.equal(report.reason, "split-coverage");
  assert.deepEqual(report.leadingBelt, {
    rank: 1,
    source: "saved",
    id: "s1",
    name: "Release kit",
  });
  assert.deepEqual(report.absentFromMatches, []);
  assert.deepEqual(report.coveredElsewhere, [
    "send email",
    "run tests",
    "check links",
  ]);
  const saved = { rank: 2, source: "saved", id: "s2", name: "Release kit" };
  const imported = {
    rank: 4,
    source: "imported",
    id: "i",
    name: "Release kit",
    version: "2.0.0",
  };
  const published = { rank: 5, source: "public", id: "p", name: "Release kit" };
  assert.deepEqual(report.missing, [
    {
      need: "send email",
      firstAlternative: published,
      byOrigin: { saved: null, imported: null, public: published },
    },
    {
      need: "run tests",
      firstAlternative: saved,
      byOrigin: { saved, imported, public: published },
    },
    {
      need: "check links",
      firstAlternative: imported,
      byOrigin: { saved: null, imported, public: published },
    },
  ]);
  assert.match(report.explanation, /no single.*belt/i);
  assert.match(report.explanation, /individual items/i);
});

test("distinguishes an absent need from coverage elsewhere without joining words across fields", async () => {
  const result = await search(["convert PDF", "build site", "run tests"], {
    saved: [belt("s", "build site")],
    published: [belt("p", "convert images", "extract PDF", "run tests")],
  });
  const report = explainBeltCoverageByOrigin(result);
  assert.equal(report.reason, "uncovered-needs");
  assert.equal(report.publicEvidenceIncomplete, false);
  assert.deepEqual(report.absentFromMatches, ["convert PDF"]);
  assert.deepEqual(report.coveredElsewhere, ["run tests"]);
  assert.deepEqual(report.missing[0], {
    need: "convert PDF",
    firstAlternative: null,
    byOrigin: { saved: null, imported: null, public: null },
  });
  assert.match(report.explanation, /convert PDF/);
  assert.match(report.explanation, /individual items/i);
});

test("an outage leaves public coverage unknown and preserves local evidence", async () => {
  const result = await search(["build site", "send email", "run tests"], {
    saved: [belt("s", "build site")],
    imported: [belt("i", "run tests")],
    published: null,
  });
  const report = explainBeltCoverageByOrigin(result);
  assert.equal(report.publicEvidenceIncomplete, true);
  assert.deepEqual(report.absentFromMatches, ["send email"]);
  assert.deepEqual(report.coveredElsewhere, ["run tests"]);
  assert.deepEqual(
    report.missing.map((row) => row.byOrigin.public),
    ["unknown", "unknown"],
  );
  assert.equal(report.missing[1].firstAlternative.id, "i");
  assert.match(report.explanation, /public.*unavailable/i);
});

test("a stale public snapshot can show a match but leaves public evidence incomplete", async () => {
  const result = await search(["build site", "run tests", "send email"], {
    saved: [belt("s", "build site")],
    published: [belt("p", "run tests")],
  });
  const report = explainBeltCoverageByOrigin({
    ...result,
    publicData: {
      status: "stale",
      fetchedAt: "2026-01-01T00:00:00Z",
      skipped: 0,
      entryCount: 1,
    },
  });
  assert.equal(report.publicEvidenceIncomplete, true);
  assert.equal(report.missing[0].byOrigin.public.id, "p");
  assert.equal(report.missing[1].byOrigin.public, "unknown");
  assert.match(report.explanation, /stale/i);
});

test("empty results lead directly to individual items without inventing a partial match", async () => {
  const report = explainBeltCoverageByOrigin(await search(["build site"]));
  assert.equal(report.next, "single-items");
  assert.equal(report.reason, "no-matches");
  assert.equal(report.leadingBelt, null);
  assert.deepEqual(report.missing, []);
  assert.match(report.explanation, /individual items/i);
});

test("an existing full match takes precedence over partial matches", async () => {
  const result = await search(["build site", "run tests"], {
    saved: [belt("s", "run tests")],
    published: [belt("p", "build site", "run tests")],
  });
  const report = explainBeltCoverageByOrigin(result);
  assert.equal(report.next, "offer-belt");
  assert.equal(report.reason, "full-match");
  assert.equal(report.leadingBelt.id, "p");
  assert.deepEqual(report.missing, []);
  assert.deepEqual(report.absentFromMatches, []);
  assert.deepEqual(report.coveredElsewhere, []);
  assert.doesNotMatch(report.explanation, /individual items/i);
});

test("with an empty personal library, public starters retain their ordinary search rank", async () => {
  const result = await search(["build site", "run tests"], {
    published: [
      { ...belt("starter", "run tests"), sourceTags: ["starter"] },
      belt("other", "build site"),
    ],
  });
  const report = explainBeltCoverageByOrigin(result);
  assert.equal(report.reason, "split-coverage");
  assert.equal(report.leadingBelt.id, "other");
  assert.equal(report.missing[0].firstAlternative.id, "starter");
  assert.match(report.explanation, /run tests/);
});

test("a public outage does not displace a complete saved belt", async () => {
  const report = explainBeltCoverageByOrigin(
    await search(["build site"], {
      saved: [belt("s", "build site")],
      published: null,
    }),
  );
  assert.equal(report.publicEvidenceIncomplete, true);
  assert.equal(report.reason, "full-match");
  assert.equal(report.next, "offer-belt");
  assert.equal(report.leadingBelt.id, "s");
  assert.match(report.explanation, /public.*unavailable/i);
  assert.doesNotMatch(report.explanation, /individual items/i);
});
