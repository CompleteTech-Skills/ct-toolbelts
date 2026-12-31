import assert from "node:assert/strict";
import test from "node:test";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { explainBeltSearchRedundantNeeds } from "../packages/core/src/belt-search-redundant-needs.ts";

function makeEntry(overrides = {}) {
  return {
    id: overrides.id ?? "belt:example",
    name: overrides.name ?? "Example belt",
    ...(overrides.version !== undefined ? { version: overrides.version } : {}),
    kind: overrides.kind ?? { value: "belt", origin: "stated" },
    sources: overrides.sources ?? {
      value: ["https://example.test/belt"],
      origin: "stated",
    },
    private: overrides.private ?? false,
    mayBeSaved: overrides.mayBeSaved ?? true,
    ...(overrides.description !== undefined
      ? { description: overrides.description }
      : {}),
    ...(overrides.tasks !== undefined ? { tasks: overrides.tasks } : {}),
    ...(overrides.useCases !== undefined
      ? { useCases: overrides.useCases }
      : {}),
  };
}

function makeCandidate(source, entryOverrides = {}) {
  return { source, entry: makeEntry(entryOverrides) };
}

function flattenMembers(report) {
  return report.groups.flatMap((group) => group.members);
}

test("groups saved and imported belts with a public starter repeating task labels in original rank order", async () => {
  const needs = ["review pull requests", "run tests"];
  const saved = makeCandidate("saved", {
    id: "belt:saved-review",
    name: "Saved Review Belt",
    version: "1.2.0",
    tasks: {
      value: [
        { verb: "review", object: "pull requests" },
        { verb: "run", object: "tests" },
      ],
      origin: "stated",
    },
  });
  const imported = makeCandidate("imported", {
    id: "belt:imported-review",
    name: "Imported Review Belt",
    version: "2.0.0",
    tasks: {
      value: [
        { verb: "review", object: "pull requests" },
        { verb: "run", object: "tests" },
      ],
      origin: "stated",
    },
  });
  const publicStarter = makeEntry({
    id: "belt:starter-review",
    name: "Starter Review Belt",
    tasks: {
      value: [
        { verb: "review", object: "pull requests" },
        { verb: "Review", object: "Pull   Requests" },
        { verb: "run", object: "tests" },
        { verb: "run", object: "tests" },
        { verb: "format", object: "notes" },
      ],
      origin: "stated",
    },
  });

  const result = await searchBelts({
    needs,
    local: async () => [imported, saved],
    publicBelts: async () => [publicStarter],
  });
  const snapshot = structuredClone(result);

  const report = explainBeltSearchRedundantNeeds(result);

  assert.deepEqual(result, snapshot);
  assert.equal(report.hasCompleteMatch, true);
  assert.equal(report.next, "offer-belt");
  assert.equal(report.publicUnavailable, false);
  assert.equal(report.originalMessage, result.message);
  assert.equal(report.originalMatchCount, result.matches.length);
  assert.equal(report.groupedMemberCount, result.matches.length);
  assert.equal(report.groups.length, 1);

  const group = report.groups[0];
  assert.equal(group.covers, true);
  assert.deepEqual(group.matched, ["review pull requests", "run tests"]);
  assert.deepEqual(group.missing, []);
  assert.deepEqual(
    group.members.map((m) => ({
      rank: m.rank,
      id: m.id,
      version: m.version,
      source: m.source,
      advertisedTaskCount: m.advertisedTaskCount,
      distinctTaskCount: m.distinctTaskCount,
    })),
    [
      {
        rank: 1,
        id: "belt:saved-review",
        version: "1.2.0",
        source: "saved",
        advertisedTaskCount: 2,
        distinctTaskCount: 2,
      },
      {
        rank: 2,
        id: "belt:imported-review",
        version: "2.0.0",
        source: "imported",
        advertisedTaskCount: 2,
        distinctTaskCount: 2,
      },
      {
        rank: 3,
        id: "belt:starter-review",
        version: undefined,
        source: "public",
        advertisedTaskCount: 5,
        distinctTaskCount: 3,
      },
    ],
  );

  assert.ok(!("version" in group.members[2]));
  assert.match(report.explanation, /Complete match exists/);
  assert.match(report.explanation, /Saved belt "Saved Review Belt"/);
  assert.match(report.explanation, /advertise more or repeated task labels/);
  assert.match(group.summary, /uncovered: none/);
  assert.match(group.summary, /v1\.2\.0/);
  assert.match(group.summary, /5 advertised tasks, 3 distinct/);

  const groupedIds = flattenMembers(report).map((m) => `${m.source}:${m.id}`);
  const originalIds = result.matches.map(
    (m) => `${m.candidate.source}:${m.candidate.entry.id}`,
  );
  assert.deepEqual(groupedIds, originalIds);
});

test("keeps distinct partial matches covering equal numbers of different needs in separate groups", async () => {
  const needs = ["convert pdf", "summarize report", "send email"];
  const savedAB = makeCandidate("saved", {
    id: "belt:saved-ab",
    name: "Docs Summary",
    version: "1.0.0",
    tasks: {
      value: [
        { verb: "convert", object: "pdf" },
        { verb: "summarize", object: "report" },
      ],
      origin: "stated",
    },
  });
  const importedBC = makeCandidate("imported", {
    id: "belt:imported-bc",
    name: "Summary Mailer",
    tasks: {
      value: [
        { verb: "summarize", object: "report" },
        { verb: "send", object: "email" },
      ],
      origin: "stated",
    },
  });
  const publicAB = makeEntry({
    id: "belt:public-ab",
    name: "Public Docs Summary",
    version: "0.9.1",
    tasks: {
      value: [
        { verb: "convert", object: "pdf" },
        { verb: "convert", object: "pdf" },
        { verb: "summarize", object: "report" },
      ],
      origin: "stated",
    },
  });

  const result = await searchBelts({
    needs,
    local: async () => [importedBC, savedAB],
    publicBelts: async () => [publicAB],
  });

  const report = explainBeltSearchRedundantNeeds(result);

  assert.equal(report.hasCompleteMatch, false);
  assert.equal(report.next, "offer-partial");
  assert.equal(report.originalMatchCount, 3);
  assert.equal(report.groupedMemberCount, 3);
  assert.equal(report.groups.length, 2);

  assert.deepEqual(
    report.groups.map((g) => ({
      covers: g.covers,
      matched: g.matched,
      missing: g.missing,
      memberIds: g.members.map((m) => m.id),
      ranks: g.members.map((m) => m.rank),
    })),
    [
      {
        covers: false,
        matched: ["convert pdf", "summarize report"],
        missing: ["send email"],
        memberIds: ["belt:saved-ab", "belt:public-ab"],
        ranks: [1, 3],
      },
      {
        covers: false,
        matched: ["summarize report", "send email"],
        missing: ["convert pdf"],
        memberIds: ["belt:imported-bc"],
        ranks: [2],
      },
    ],
  );

  // Uncovered need is shown once per group, even when multiple belts share the group.
  const firstUncovered = report.groups[0].summary.match(/uncovered: ([^)]+)/);
  assert.equal(firstUncovered?.[1], "send email");
  const secondUncovered = report.groups[1].summary.match(/uncovered: ([^)]+)/);
  assert.equal(secondUncovered?.[1], "convert pdf");

  assert.match(report.explanation, /No complete match exists/);
  assert.match(report.explanation, /2 distinct coverage groups/);
  assert.equal(flattenMembers(report).length, result.matches.length);
  assert.deepEqual(
    new Set(flattenMembers(report).map((m) => `${m.rank}:${m.source}:${m.id}`)),
    new Set(
      result.matches.map(
        (m, i) => `${i + 1}:${m.candidate.source}:${m.candidate.entry.id}`,
      ),
    ),
  );
});

test("handles an empty personal library with public starter belts and no special rank", async () => {
  const needs = ["check links", "run tests"];
  const starterA = makeEntry({
    id: "belt:starter-a",
    name: "Starter A",
    version: "1.0.0",
    tasks: {
      value: [
        { verb: "check", object: "links" },
        { verb: "run", object: "tests" },
      ],
      origin: "stated",
    },
  });
  const starterB = makeEntry({
    id: "belt:starter-b",
    name: "Starter B",
    tasks: {
      value: [{ verb: "check", object: "links" }],
      origin: "stated",
    },
  });

  const result = await searchBelts({
    needs,
    local: async () => [],
    publicBelts: async () => [starterB, starterA],
  });

  const report = explainBeltSearchRedundantNeeds(result);

  assert.equal(report.hasCompleteMatch, true);
  assert.equal(report.next, "offer-belt");
  assert.equal(report.publicUnavailable, false);
  assert.equal(report.groups.length, 2);
  assert.equal(report.originalMatchCount, 2);
  assert.equal(report.groupedMemberCount, 2);
  assert.deepEqual(
    report.groups.map((g) => g.members.map((m) => `${m.source}:${m.id}`)),
    [["public:belt:starter-a"], ["public:belt:starter-b"]],
  );
  assert.match(report.explanation, /Complete match exists/);
  assert.match(report.explanation, /public/);
  assert.doesNotMatch(report.explanation, /special/i);
  assert.doesNotMatch(report.explanation, /trusted/i);
});

test("preserves fallback behavior when no belts match or public belts are unavailable", async () => {
  const offlineEmpty = await searchBelts({
    needs: ["translate audio"],
    local: async () => [],
    publicBelts: async () => {
      throw new Error("offline");
    },
  });

  const report = explainBeltSearchRedundantNeeds(offlineEmpty);

  assert.equal(report.hasCompleteMatch, false);
  assert.equal(report.next, "single-items");
  assert.equal(report.publicUnavailable, true);
  assert.equal(report.originalMessage, offlineEmpty.message);
  assert.equal(report.originalMatchCount, 0);
  assert.equal(report.groupedMemberCount, 0);
  assert.deepEqual(report.groups, []);
  assert.match(report.explanation, /No complete match exists/);
  assert.match(report.explanation, /single-items/);
  assert.match(report.explanation, /Public belts are unavailable/);
  assert.equal(report.lines.length, 1);
});

test("retains distinct identity when two entries share the same name or id across origins", async () => {
  const needs = ["lint code"];
  const saved = makeCandidate("saved", {
    id: "belt:shared",
    name: "Linter",
    version: "1.1.0",
    tasks: {
      value: [{ verb: "lint", object: "code" }],
      origin: "stated",
    },
  });
  const imported = makeCandidate("imported", {
    id: "belt:shared",
    name: "Linter",
    version: "1.0.0",
    tasks: {
      value: [{ verb: "lint", object: "code" }],
      origin: "stated",
    },
  });
  const pub = makeEntry({
    id: "belt:shared",
    name: "Linter",
    version: "0.9.0",
    tasks: {
      value: [{ verb: "lint", object: "code" }],
      origin: "stated",
    },
  });

  const result = await searchBelts({
    needs,
    local: async () => [imported, saved],
    publicBelts: async () => [pub],
  });

  const report = explainBeltSearchRedundantNeeds(result);

  assert.equal(report.groups.length, 1);
  assert.equal(report.originalMatchCount, 3);
  assert.equal(report.groupedMemberCount, 3);
  assert.deepEqual(
    report.groups[0].members.map((m) => [m.rank, m.source, m.id, m.version]),
    [
      [1, "saved", "belt:shared", "1.1.0"],
      [2, "imported", "belt:shared", "1.0.0"],
      [3, "public", "belt:shared", "0.9.0"],
    ],
  );
});
