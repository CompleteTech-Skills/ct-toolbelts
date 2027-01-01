import assert from "node:assert/strict";
import test from "node:test";
import { buildCombinedBeltShortlist } from "../packages/core/src/combined-belt-shortlist.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import { discoverBelts } from "../packages/core/src/offline-belt-discovery.ts";

const timestamp = "2026-12-30T12:00:00.000Z";
const savedId = "a".repeat(64);
const singleLimit = 3;
const review = { verb: "review", object: "code" };
const run = { verb: "run", object: "tests" };

function entry(kind, name, fields) {
  return {
    id: `${kind}:${name}`,
    name,
    kind: { value: kind, origin: "stated" },
    sources: { value: ["local"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    ...fields,
  };
}

const saved = entry("belt", "zeta-kit", {
  id: savedId,
  private: true,
  mayBeSaved: false,
  sources: { value: ["saved"], origin: "stated" },
  tasks: { value: [review, run], origin: "stated" },
});
const starter = entry("belt", "starter-kit", {
  sources: { value: ["public-belt-list"], origin: "stated" },
  tasks: { value: [review], origin: "stated" },
});

const library = {
  async list() {
    const belt = {
      format_version: 1,
      name: saved.name,
      version: "1.0.0",
      tasks: ["review code", "run tests"],
      items: [
        {
          kind: "skill",
          name: "checker",
          repo: "github.com/example-org/sample-skills",
          path: "skills/checker",
          commit: "1".repeat(40),
        },
      ],
    };
    return {
      entries: [
        {
          id: savedId,
          name: belt.name,
          version: belt.version,
          origin: "saved",
          storedAt: timestamp,
          text: JSON.stringify(belt),
        },
      ],
      unreadable: [],
    };
  },
};

const publicIndex = {
  async get(options) {
    assert.ok(!options?.refresh, "only the cached list should be read");
    return {
      entries: [starter],
      from: "saved",
      fetchedAt: timestamp,
      skipped: 0,
    };
  },
};

// Both discovery rows also appear in local search. The other belts should
// consume pages without adding any candidates to either shortlist.
const belts = [
  saved,
  starter,
  ...Array.from({ length: 11 }, (_, i) =>
    entry("belt", `kit-${i}`, { tasks: { value: [review], origin: "stated" } }),
  ),
];
const singles = [
  entry("skill", "spare", { useCases: { value: ["code"], origin: "stated" } }),
  entry("tool", "diff", {
    tasks: { value: [{ verb: "review", object: "changes" }], origin: "stated" },
  }),
  entry("skill", "code-guide"),
  entry("tool", "inspector", {
    useCases: { value: ["review code"], origin: "stated" },
  }),
];
const localIndex = { all: () => [...singles, ...belts] };

async function comparePages(needs, index = localIndex) {
  const readers = { needs, library, publicIndex };
  const discovery = await discoverBelts(readers);
  assert.equal(discovery.publicUnavailable, false);
  assert.deepEqual(discovery.publicData, {
    status: "saved",
    fetchedAt: timestamp,
    skipped: 0,
    entryCount: 1,
  });
  assert.deepEqual(discovery.unreadable, []);

  const options = { ...readers, localIndex: index, singleLimit };
  const small = await buildCombinedBeltShortlist({
    ...options,
    query: { limit: 2 },
  });
  const large = await buildCombinedBeltShortlist({
    ...options,
    query: { limit: 50 },
  });
  assert.equal(large.singlePages, 1);
  assert.deepEqual(small, { ...large, singlePages: small.singlePages });
  assert.equal(small.next, discovery.next);
  assert.equal(small.publicUnavailable, discovery.publicUnavailable);
  assert.deepEqual(small.publicData, discovery.publicData);
  assert.equal(small.localPages, discovery.localPages);
  assert.deepEqual(small.unreadable, discovery.unreadable);
  assert.deepEqual(
    small.belts.map(({ source, entry, covers, matched, missing }) => ({
      candidate: { source, entry },
      covers,
      matched,
      missing,
    })),
    discovery.matches,
  );
  return small;
}

function assertSingles(result) {
  // The third single ends page eight. A fourth match remains on page nine.
  assert.equal(result.singlePages, 8);
  assert.deepEqual(
    result.singles.map(({ id, kind }) => [id, kind]),
    [
      ["tool:inspector", "tool"],
      ["skill:code-guide", "skill"],
      ["tool:diff", "tool"],
    ],
  );
}

test("six belt-only pages precede the first single and saved beats a tied starter", async () => {
  const query = startLocalQuery(localIndex, { text: "review code", limit: 2 });
  let page = query.result;
  for (let i = 0; i < 6; i++) {
    assert.equal(page.hits.length, 2);
    for (const hit of page.hits) {
      assert.equal(query.details(hit.id).kind.value, "belt");
    }
    page = query.nextPage(page);
  }
  assert.equal(page.total, 17);
  assert.equal(query.details(page.hits[0].id).kind.value, "belt");
  assert.equal(page.hits[1].id, "tool:inspector");

  const result = await comparePages(["review code"]);
  assertSingles(result);
  const rankedSingles = query
    .readPage({ limit: 50 })
    .hits.filter(({ id }) => query.details(id).kind.value !== "belt");
  assert.equal(rankedSingles.length, 4);
  assert.deepEqual(
    result.singles.map(({ id, matched }) => ({ id, matched })),
    rankedSingles
      .slice(0, singleLimit)
      .map(({ id, matched }) => ({ id, matched })),
  );
  assert.equal(result.next, "offer-belt");
  assert.deepEqual(
    result.belts.map(({ id, source, covers }) => [id, source, covers]),
    [
      [savedId, "saved", true],
      [starter.id, "public", true],
    ],
  );
});

test("singles keep their order when the last covering belt becomes partial", async () => {
  const needs = ["review code", "run tests"];
  const full = await comparePages(needs);
  assertSingles(full);
  assert.equal(full.next, "offer-belt");
  assert.deepEqual(
    full.belts.map(({ id, covers }) => [id, covers]),
    [
      [savedId, true],
      [starter.id, false],
    ],
  );

  const partial = await comparePages([...needs, "publish notes"]);
  assertSingles(partial);
  assert.equal(partial.next, "offer-partial");
  assert.deepEqual(
    partial.belts.map(({ id, covers, matched, missing }) => [
      id,
      covers,
      matched,
      missing,
    ]),
    [
      [savedId, false, needs, ["publish notes"]],
      [starter.id, false, ["review code"], ["run tests", "publish notes"]],
    ],
  );
});

test("word hits alone leave only singles when no belt matches the whole need", async () => {
  const result = await comparePages(["review code quality"]);
  assert.equal(result.next, "single-items");
  assert.deepEqual(result.belts, []);
  assertSingles(result);
});

test("a belt-only index exhausts the short final page without inventing singles", async () => {
  const result = await comparePages(["review code"], { all: () => belts });
  assert.equal(result.singlePages, 7);
  assert.deepEqual(result.singles, []);
  assert.equal(result.next, "offer-belt");
  assert.deepEqual(
    result.belts.map(({ id }) => id),
    [savedId, starter.id],
  );
});
