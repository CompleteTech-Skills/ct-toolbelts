import assert from "node:assert/strict";
import test from "node:test";
import { applySourceUpdate } from "../packages/connectors/src/source-list.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";
import {
  createCachedSourceSearches,
  toSourcePolicy,
} from "../packages/core/src/source-cache-policy.ts";

function memoryFile() {
  let text;
  return {
    read: async () => text,
    replace: async (next) => {
      text = next;
    },
    snapshot: () => (text === undefined ? undefined : JSON.parse(text)),
  };
}

function entry(overrides = {}) {
  return {
    id: "skills.sh",
    name: "skills.sh",
    connector: "skills.sh",
    baseUrl: "https://skills.sh",
    enabled: true,
    saveResults: true,
    ...overrides,
  };
}

function state(sources, revision = 1, waiting = []) {
  return {
    list: { format: 1, revision, sources },
    waiting,
  };
}

function fixtureConnector(source, calls) {
  return {
    source,
    async search(input) {
      calls[source].push(input.text);
      return {
        ok: true,
        results: [
          {
            source,
            name: `${source}:${input.text}`,
            listingUrl: `https://example.test/${source}/${encodeURIComponent(input.text)}`,
            scores: [],
          },
        ],
        more: false,
        dropped: 0,
      };
    },
  };
}

test("toSourcePolicy maps saveResults and dailyLimit without inventing quotas", () => {
  assert.deepEqual(
    toSourcePolicy(entry({ saveResults: false, dailyLimit: 50 }), 60_000),
    { saveToDisk: false, keepMs: 60_000, dailyLimit: 50 },
  );
  const unlimited = toSourcePolicy(entry({ saveResults: true }), 1_000);
  assert.deepEqual(unlimited, { saveToDisk: true, keepMs: 1_000 });
  assert.equal("dailyLimit" in unlimited, false);

  assert.throws(() => toSourcePolicy(entry(), -1), RangeError);
  assert.throws(() => toSourcePolicy(entry(), Number.NaN), RangeError);
  assert.throws(() => toSourcePolicy(entry({ dailyLimit: 0 }), 10), RangeError);
  assert.throws(
    () => toSourcePolicy(entry({ dailyLimit: 1.5 }), 10),
    RangeError,
  );
});

test("excludes disabled entries, unaccepted additions, and unmatched connectors", async () => {
  const file = memoryFile();
  const cache = createSearchCache({ file, now: () => 1_000 });
  const calls = {
    "skills.sh": [],
    lobehub: [],
    "skills-directory": [],
    "agentskill.sh": [],
  };
  const current = state(
    [
      entry({ id: "skills.sh", connector: "skills.sh", enabled: true }),
      entry({
        id: "lobehub",
        name: "LobeHub",
        connector: "lobehub",
        baseUrl: "https://market.lobehub.com",
        enabled: false,
      }),
    ],
    1,
    [
      entry({
        id: "skills-directory",
        name: "Skills Directory",
        connector: "skills-directory",
        baseUrl: "https://www.skillsdirectory.com",
        enabled: true,
      }),
    ],
  );
  const connectors = [
    fixtureConnector("skills.sh", calls),
    fixtureConnector("lobehub", calls),
    fixtureConnector("skills-directory", calls),
    fixtureConnector("agentskill.sh", calls),
  ];

  const sources = createCachedSourceSearches({
    state: current,
    connectors,
    cache,
    keepMs: 60_000,
  });
  assert.deepEqual(
    sources.map((s) => s.source),
    ["skills.sh"],
  );

  const result = await searchAllSources(
    sources,
    { text: "lint" },
    { timeLimitMs: 1_000 },
  );
  assert.deepEqual(
    result.found.map((f) => f.source),
    ["skills.sh"],
  );
  assert.deepEqual(calls["skills.sh"], ["lint"]);
  assert.deepEqual(calls.lobehub, []);
  assert.deepEqual(calls["skills-directory"], []);
  assert.deepEqual(calls["agentskill.sh"], []);
});

test("rejects duplicate source ids, duplicate connectors, and invalid keepMs", () => {
  const cache = createSearchCache({ file: memoryFile(), now: () => 0 });
  const calls = { "skills.sh": [] };
  const connector = fixtureConnector("skills.sh", calls);

  assert.throws(
    () =>
      createCachedSourceSearches({
        state: state([entry(), entry()]),
        connectors: [connector],
        cache,
        keepMs: 100,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      createCachedSourceSearches({
        state: state([entry()]),
        connectors: [connector, connector],
        cache,
        keepMs: 100,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      createCachedSourceSearches({
        state: state([entry()]),
        connectors: [connector],
        cache,
        keepMs: Number.POSITIVE_INFINITY,
      }),
    RangeError,
  );
});

test("applies per-site limits and storage rules, identifies exhausted sources, and respects tightened rebuilds", async () => {
  let now = Date.UTC(2026, 11, 30, 10, 0, 0);
  const file = memoryFile();
  const cache = createSearchCache({ file, now: () => now });
  const calls = {
    skillsmp: [],
    "skills.sh": [],
    "skills-directory": [],
  };
  const connectors = [
    fixtureConnector("skillsmp", calls),
    fixtureConnector("skills.sh", calls),
    fixtureConnector("skills-directory", calls),
  ];

  const initial = state(
    [
      entry({
        id: "skillsmp",
        name: "SkillsMP",
        connector: "skillsmp",
        baseUrl: "https://skillsmp.com",
        saveResults: true,
        dailyLimit: 2,
      }),
      entry({
        id: "skills.sh",
        name: "skills.sh",
        connector: "skills.sh",
        baseUrl: "https://skills.sh",
        saveResults: false,
      }),
    ],
    1,
  );

  const sources = createCachedSourceSearches({
    state: initial,
    connectors,
    cache,
    keepMs: 60_000,
  });
  assert.deepEqual(
    sources.map((s) => s.source),
    ["skillsmp", "skills.sh"],
  );

  // First search hits both connectors and persists only skillsmp's result.
  const first = await searchAllSources(
    sources,
    { text: "alpha" },
    { timeLimitMs: 1_000 },
  );
  assert.deepEqual(
    first.found.map((f) => f.source),
    ["skillsmp", "skills.sh"],
  );
  assert.deepEqual(calls.skillsmp, ["alpha"]);
  assert.deepEqual(calls["skills.sh"], ["alpha"]);
  assert.equal(Object.keys(file.snapshot().results).length, 1);

  // Repeat within keepMs uses cached results without calling either connector.
  now += 10_000;
  const repeat = await searchAllSources(
    sources,
    { text: "alpha" },
    { timeLimitMs: 1_000 },
  );
  assert.deepEqual(
    repeat.found.map((f) => f.source),
    ["skillsmp", "skills.sh"],
  );
  assert.equal(calls.skillsmp.length, 1);
  assert.equal(calls["skills.sh"].length, 1);

  // Second distinct query consumes skillsmp's remaining daily quota.
  const second = await searchAllSources(
    sources,
    { text: "beta" },
    { timeLimitMs: 1_000 },
  );
  assert.deepEqual(
    second.found.map((f) => f.source),
    ["skillsmp", "skills.sh"],
  );
  assert.equal(Object.keys(file.snapshot().results).length, 2);

  // Third distinct query exhausts skillsmp while skills.sh continues (no quota invented).
  const third = await searchAllSources(
    sources,
    { text: "gamma" },
    { timeLimitMs: 1_000 },
  );
  assert.deepEqual(
    third.found.map((f) => f.source),
    ["skills.sh"],
  );
  assert.deepEqual(
    third.skipped.map(({ source, reason }) => [source, reason]),
    [["skillsmp", "limit-reached"]],
  );
  assert.equal(typeof third.skipped[0].retryAt, "number");
  assert.equal(calls.skillsmp.length, 2);
  assert.equal(calls["skills.sh"].length, 3);

  // Update revision: tighten skillsmp storage to false and queue unaccepted skills-directory.
  const updated = applySourceUpdate(initial, {
    format: 1,
    revision: 2,
    sources: [
      entry({
        id: "skillsmp",
        name: "SkillsMP",
        connector: "skillsmp",
        baseUrl: "https://skillsmp.com",
        saveResults: false,
        dailyLimit: 2,
      }),
      entry({
        id: "skills.sh",
        name: "skills.sh",
        connector: "skills.sh",
        baseUrl: "https://skills.sh",
        saveResults: false,
      }),
      entry({
        id: "skills-directory",
        name: "Skills Directory",
        connector: "skills-directory",
        baseUrl: "https://www.skillsdirectory.com",
        saveResults: false,
      }),
    ],
  }).state;

  const rebuilt = createCachedSourceSearches({
    state: updated,
    connectors,
    cache,
    keepMs: 60_000,
  });
  assert.deepEqual(
    rebuilt.map((s) => s.source),
    ["skillsmp", "skills.sh"],
  );

  // Repeating "alpha" after tightening removes its disk entry without refetching.
  const afterTighten = await searchAllSources(
    rebuilt,
    { text: "alpha" },
    { timeLimitMs: 1_000 },
  );
  assert.deepEqual(
    afterTighten.found.map((f) => f.source),
    ["skillsmp", "skills.sh"],
  );
  assert.equal(calls.skillsmp.length, 2);
  assert.equal(calls["skills.sh"].length, 3);
  assert.equal(Object.keys(file.snapshot().results).length, 1);

  // Advancing past UTC midnight resets skillsmp's daily count; new results stay off disk.
  now = Date.UTC(2026, 11, 31, 0, 1, 0);
  const nextDay = await searchAllSources(
    rebuilt,
    { text: "delta" },
    { timeLimitMs: 1_000 },
  );
  assert.deepEqual(
    nextDay.found.map((f) => f.source),
    ["skillsmp", "skills.sh"],
  );
  assert.equal(calls.skillsmp.length, 3);
  assert.equal(calls["skills.sh"].length, 4);
  assert.equal(calls["skills-directory"].length, 0);
  assert.deepEqual(file.snapshot().results, {});
});

test("rebuilding after a pending address change applies tightened rules and ignores disabled sources", async () => {
  const now = Date.UTC(2026, 11, 30, 12, 0, 0);
  const file = memoryFile();
  const cache = createSearchCache({ file, now: () => now });
  const calls = { skillsmp: [], "skills.sh": [] };
  const connectors = [
    fixtureConnector("skillsmp", calls),
    fixtureConnector("skills.sh", calls),
  ];

  const initial = state([
    entry({
      id: "skillsmp",
      name: "SkillsMP",
      connector: "skillsmp",
      baseUrl: "https://skillsmp.com",
      saveResults: true,
      dailyLimit: 5,
    }),
    entry({
      id: "skills.sh",
      name: "skills.sh",
      connector: "skills.sh",
      baseUrl: "https://skills.sh",
      enabled: true,
      saveResults: false,
    }),
  ]);

  const initialSources = createCachedSourceSearches({
    state: initial,
    connectors,
    cache,
    keepMs: 60_000,
  });
  await searchAllSources(
    initialSources,
    { text: "one" },
    { timeLimitMs: 1_000 },
  );
  assert.equal(Object.keys(file.snapshot().results).length, 1);

  // Move skillsmp address with tightened saveResults and dailyLimit: 1, disable skills.sh.
  const moved = applySourceUpdate(initial, {
    format: 1,
    revision: 2,
    sources: [
      entry({
        id: "skillsmp",
        name: "SkillsMP",
        connector: "skillsmp",
        baseUrl: "https://new-skillsmp.example",
        saveResults: false,
        dailyLimit: 1,
      }),
      entry({
        id: "skills.sh",
        name: "skills.sh",
        connector: "skills.sh",
        baseUrl: "https://skills.sh",
        enabled: false,
        saveResults: false,
      }),
    ],
  }).state;

  const rebuilt = createCachedSourceSearches({
    state: moved,
    connectors,
    cache,
    keepMs: 60_000,
  });
  assert.deepEqual(
    rebuilt.map((s) => s.source),
    ["skillsmp"],
  );

  // Tightened dailyLimit (1) blocks a second query; skillsmp is already at 1.
  const blocked = await searchAllSources(
    rebuilt,
    { text: "two" },
    { timeLimitMs: 1_000 },
  );
  assert.deepEqual(blocked.found, []);
  assert.deepEqual(
    blocked.skipped.map(({ source, reason }) => [source, reason]),
    [["skillsmp", "limit-reached"]],
  );
  assert.deepEqual(calls.skillsmp, ["one"]);
  assert.deepEqual(calls["skills.sh"], ["one"]);

  // Repeating "one" serves the cached hit and removes its disk entry under saveResults: false.
  const repeated = await searchAllSources(
    rebuilt,
    { text: "one" },
    { timeLimitMs: 1_000 },
  );
  assert.deepEqual(
    repeated.found.map((f) => f.source),
    ["skillsmp"],
  );
  assert.deepEqual(calls.skillsmp, ["one"]);
  assert.deepEqual(file.snapshot().results, {});
});
