import assert from "node:assert/strict";
import test from "node:test";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { startPartialBeltCompletion } from "../packages/core/src/partial-belt-completion.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";

const makeSkillItem = (repo, path, name) => ({
  kind: "skill",
  name,
  repo,
  path,
  commit: "a".repeat(40),
});

const makeToolItem = (server, name) => ({
  kind: "tool",
  server,
  tools: [{ name, fingerprint: "sha256:" + "b".repeat(64) }],
});

const makeBelt = (name, items) => ({
  format_version: 1,
  name,
  version: "1.0.0",
  items,
});

const makeBeltEntry = (id, name, tasks) => ({
  id,
  kind: { value: "belt", basis: "manifest" },
  name,
  description: `Belt for ${name}`,
  useCases: {
    value: tasks,
    basis: "manifest",
  },
  origin: {
    repo: "github.com/example/belts",
    path: `belts/${name}.yaml`,
  },
  sources: [{ name: "local", url: `https://example.com/${id}` }],
});

const makeListing = (source, name, repo, path) => ({
  source,
  name,
  listingUrl: `https://example.com/${source}/${name}`,
  repo,
  path,
  scores: [],
});

const makeCombined = (results = [], skipped = [], moreSources = []) =>
  combineSearchResults({
    found:
      results.length > 0 || moreSources.length > 0
        ? [
            {
              source: results[0]?.source ?? moreSources[0] ?? "source-a",
              results,
              more: moreSources.length > 0,
            },
          ]
        : [],
    skipped,
  });

const loaded = async () => ({ status: "loaded" });

test("partial belt completion sequence: add, waiting, refused, retry, remove", async () => {
  const needs = ["check links", "audit accessibility", "check mobile layout"];
  const originalBelt = makeBelt("web-check", [
    makeSkillItem("example/web", "skills/check-links", "check-links"),
  ]);
  const originalBeltSnapshot = structuredClone(originalBelt);

  const discovery = await searchBelts({
    needs,
    local: async () => [
      {
        source: "saved",
        entry: makeBeltEntry("saved:web-check", "web-check", ["check links"]),
      },
    ],
    publicBelts: async () => [],
  });
  assert.equal(discovery.next, "offer-partial");

  const searchResults = combineSearchResults({
    found: [
      {
        source: "skills.sh",
        results: [
          makeListing(
            "skills.sh",
            "a11y-audit",
            "github.com/example/a11y",
            "skills/a11y-audit",
          ),
        ],
        more: true,
      },
      {
        source: "skillsmp",
        results: [
          makeListing(
            "skillsmp",
            "a11y-audit",
            "github.com/example/a11y",
            "skills/a11y-audit",
          ),
          makeListing(
            "skillsmp",
            "mobile-check",
            "github.com/example/mobile",
            "skills/mobile-check",
          ),
        ],
        more: false,
      },
    ],
    skipped: [
      {
        source: "offline-source",
        reason: "offline",
        message: "no network",
      },
    ],
  });
  assert.equal(searchResults.results.length, 2);

  const a11yHit = searchResults.results.find((r) => r.name === "a11y-audit");
  const mobileHit = searchResults.results.find(
    (r) => r.name === "mobile-check",
  );
  assert.ok(a11yHit);
  assert.ok(mobileHit);

  const completion = startPartialBeltCompletion({
    needs,
    discovery,
    localBelts: new Map([["saved:web-check", originalBelt]]),
    searchResults,
  });

  // Offer comes from partialBeltOffer and lists missing needs.
  assert.deepEqual(completion.offer, {
    id: "saved:web-check",
    name: "web-check",
    missing: ["audit accessibility", "check mobile layout"],
    text: "The web-check belt is missing: audit accessibility, check mobile layout.",
  });
  assert.equal(completion.startBeltId, "saved:web-check");

  // Search hits alone are never treated as loaded.
  assert.deepEqual(completion.added(), []);
  assert.deepEqual(completion.missing(), [
    "audit accessibility",
    "check mobile layout",
  ]);

  // Add first skill successfully.
  const firstDraftItem = {
    ref: { kind: "skill", id: a11yHit.id },
    item: {
      ...makeSkillItem("example/a11y", "skills/a11y-audit", "a11y-audit"),
      found_on: [...a11yHit.foundOn],
    },
    foundOn: a11yHit.foundOn.join(", "),
  };
  assert.deepEqual(
    await completion.addSelected({
      need: "audit accessibility",
      resultId: a11yHit.id,
      draftItem: firstDraftItem,
      load: loaded,
    }),
    { status: "added" },
  );
  assert.deepEqual(completion.missing(), ["check mobile layout"]);
  assert.equal(completion.added().length, 1);

  // Second item: simulate waiting, then refused, then successful retry.
  const secondDraftItem = {
    ref: { kind: "skill", id: mobileHit.id },
    item: makeSkillItem(
      "example/mobile",
      "skills/mobile-check",
      "mobile-check",
    ),
    foundOn: "skillsmp",
  };
  assert.deepEqual(
    await completion.addSelected({
      need: "check mobile layout",
      resultId: mobileHit.id,
      draftItem: secondDraftItem,
      load: async () => ({ status: "waiting", message: "approval pending" }),
    }),
    { status: "waiting", message: "approval pending" },
  );
  assert.deepEqual(completion.missing(), ["check mobile layout"]);
  assert.equal(completion.added().length, 1);

  assert.deepEqual(
    await completion.addSelected({
      need: "check mobile layout",
      resultId: mobileHit.id,
      draftItem: secondDraftItem,
      load: async () => ({ status: "refused", message: "declined by user" }),
    }),
    { status: "refused", message: "declined by user" },
  );
  assert.deepEqual(completion.missing(), ["check mobile layout"]);
  assert.equal(completion.added().length, 1);

  assert.deepEqual(
    await completion.addSelected({
      need: "check mobile layout",
      resultId: mobileHit.id,
      draftItem: secondDraftItem,
      load: loaded,
    }),
    { status: "added" },
  );
  assert.deepEqual(completion.missing(), []);
  assert.equal(completion.added().length, 2);

  // Remove one addition and verify remaining needs and candidate set.
  assert.equal(completion.remove(firstDraftItem.ref), true);
  assert.deepEqual(completion.missing(), ["audit accessibility"]);
  assert.deepEqual(completion.added(), [
    { ref: secondDraftItem.ref, item: secondDraftItem.item },
  ]);

  // Verify the additions feed directly into buildSaveQuestion.
  const question = buildSaveQuestion({
    candidates: completion.added(),
    events: [],
    job: "check website",
    takenNames: [],
  });
  assert.deepEqual(
    question.items.map((entry) => entry.ref),
    [secondDraftItem.ref],
  );

  // Candidate snapshot preserves merged hits, moreSources, and skipped info.
  const snapshot = completion.candidates();
  assert.deepEqual(snapshot.moreSources, ["skills.sh"]);
  assert.deepEqual(snapshot.skipped, [
    { source: "offline-source", reason: "offline", message: "no network" },
  ]);
  assert.equal(snapshot.results.length, 2);
  snapshot.results[0].foundOn.push("mutated");
  assert.ok(!completion.candidates().results[0].foundOn.includes("mutated"));

  // Original belt is untouched.
  assert.deepEqual(originalBelt, originalBeltSnapshot);
});

test("explicit beltId selects a specific partial match from array localBelts", async () => {
  const needs = ["lint", "test", "deploy"];
  const discovery = await searchBelts({
    needs,
    local: async () => [
      {
        source: "saved",
        entry: makeBeltEntry("b1", "alpha", ["lint"]),
      },
      {
        source: "imported",
        entry: makeBeltEntry("b2", "beta", ["lint", "test"]),
      },
    ],
    publicBelts: async () => [],
  });

  const completion = startPartialBeltCompletion({
    needs,
    discovery,
    beltId: "b2",
    localBelts: [
      { id: "b1", belt: makeBelt("alpha", []) },
      { id: "b2", belt: makeBelt("beta", []) },
    ],
    searchResults: makeCombined(),
  });

  assert.equal(completion.startBeltId, "b2");
  assert.deepEqual(completion.offer?.missing, ["deploy"]);
  assert.equal(completion.offer?.name, "beta");
});

test("builds from scratch when discovery has no partial offer or only a full match", async () => {
  const needs = ["lint", "test"];
  const none = await searchBelts({
    needs,
    local: async () => [],
    publicBelts: async () => [],
  });
  assert.equal(none.next, "single-items");

  const fromScratch = startPartialBeltCompletion({
    needs,
    discovery: none,
    searchResults: makeCombined(),
  });
  assert.equal(fromScratch.offer, null);
  assert.equal(fromScratch.startBeltId, null);
  assert.deepEqual(fromScratch.missing(), ["lint", "test"]);

  const full = await searchBelts({
    needs,
    local: async () => [
      { source: "saved", entry: makeBeltEntry("full", "full", needs) },
    ],
    publicBelts: async () => [],
  });
  assert.equal(full.next, "offer-belt");

  const noPartial = startPartialBeltCompletion({
    needs,
    discovery: full,
    searchResults: makeCombined(),
  });
  assert.equal(noPartial.offer, null);
  assert.equal(noPartial.startBeltId, null);
  assert.deepEqual(noPartial.missing(), ["lint", "test"]);
});

test("rejects missing local belt, invalid beltId, duplicate belt ids, and invalid selections without side effects", async () => {
  const needs = ["lint", "test"];
  const discovery = await searchBelts({
    needs,
    local: async () => [
      { source: "saved", entry: makeBeltEntry("b1", "alpha", ["lint"]) },
      {
        source: "saved",
        entry: makeBeltEntry("full", "full", ["lint", "test"]),
      },
    ],
    publicBelts: async () => [],
  });

  // Missing local belt definition for explicit partial match id.
  assert.throws(
    () =>
      startPartialBeltCompletion({
        needs,
        discovery,
        beltId: "b1",
        localBelts: new Map(),
        searchResults: makeCombined(),
      }),
    RangeError,
  );

  // Unknown explicit beltId.
  assert.throws(
    () =>
      startPartialBeltCompletion({
        needs,
        discovery,
        beltId: "missing",
        localBelts: new Map([["b1", makeBelt("alpha", [])]]),
        searchResults: makeCombined(),
      }),
    RangeError,
  );

  // Explicit beltId pointing to a covering match instead of a partial match.
  assert.throws(
    () =>
      startPartialBeltCompletion({
        needs,
        discovery,
        beltId: "full",
        localBelts: new Map([["full", makeBelt("full", [])]]),
        searchResults: makeCombined(),
      }),
    RangeError,
  );

  // Duplicate local belt ids.
  assert.throws(
    () =>
      startPartialBeltCompletion({
        needs,
        discovery,
        beltId: "b1",
        localBelts: [
          { id: "b1", belt: makeBelt("alpha", []) },
          { id: "b1", belt: makeBelt("alpha-copy", []) },
        ],
        searchResults: makeCombined(),
      }),
    RangeError,
  );

  const searchResults = makeCombined([
    makeListing("skills.sh", "tester", "github.com/o/r", "skills/tester"),
  ]);
  const hit = searchResults.results[0];
  const completion = startPartialBeltCompletion({
    needs,
    discovery,
    beltId: "b1",
    localBelts: new Map([["b1", makeBelt("alpha", [])]]),
    searchResults,
  });

  let loadCalls = 0;
  const load = async () => {
    loadCalls += 1;
    return { status: "loaded" };
  };
  const draftItem = {
    ref: { kind: "skill", id: hit.id },
    item: makeSkillItem("o/r", "skills/tester", "tester"),
    foundOn: "skills.sh",
  };

  await assert.rejects(
    completion.addSelected({
      need: "unknown",
      resultId: hit.id,
      draftItem,
      load,
    }),
    RangeError,
  );
  await assert.rejects(
    completion.addSelected({
      need: "test",
      resultId: "not-in-results",
      draftItem,
      load,
    }),
    RangeError,
  );
  await assert.rejects(
    completion.addSelected({
      need: "test",
      resultId: hit.id,
      draftItem: { ...draftItem, need: "lint" },
      load,
    }),
    RangeError,
  );
  assert.equal(loadCalls, 0);
  assert.deepEqual(completion.added(), []);
  assert.deepEqual(completion.missing(), ["test"]);
});

test("supports follow-up search results, thrown load failure, and concurrent dedupe", async () => {
  const needs = ["lint", "test"];
  const discovery = await searchBelts({
    needs,
    local: async () => [
      { source: "saved", entry: makeBeltEntry("b1", "alpha", ["lint"]) },
    ],
    publicBelts: async () => [],
  });

  const completion = startPartialBeltCompletion({
    needs,
    discovery,
    localBelts: new Map([["b1", makeBelt("alpha", [])]]),
    searchResults: makeCombined(),
  });

  const followUp = makeCombined([
    makeListing("skills.sh", "runner", "github.com/o/r", "skills/runner"),
  ]);
  const hit = followUp.results[0];
  const toolDraft = {
    ref: { kind: "tool", id: "srv/run" },
    item: makeToolItem("srv", "run"),
    foundOn: "skills.sh",
  };

  const boom = new Error("load exploded");
  await assert.rejects(
    completion.addSelected({
      need: "test",
      resultId: hit.id,
      draftItem: toolDraft,
      searchResults: followUp,
      load: async () => {
        throw boom;
      },
    }),
    (error) => error === boom,
  );
  assert.deepEqual(completion.added(), []);
  assert.deepEqual(completion.missing(), ["test"]);
  assert.equal(completion.candidates().results.length, 1);

  let calls = 0;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const slowLoad = async () => {
    calls += 1;
    await gate;
    return { status: "loaded" };
  };
  const first = completion.addSelected({
    need: "test",
    resultId: hit.id,
    draftItem: toolDraft,
    load: slowLoad,
  });
  const second = completion.addSelected({
    need: "test",
    resultId: hit.id,
    draftItem: toolDraft,
    load: slowLoad,
  });
  release();
  assert.deepEqual(await Promise.all([first, second]), [
    { status: "added" },
    { status: "added" },
  ]);
  assert.equal(calls, 1);
  assert.deepEqual(completion.missing(), []);
  assert.equal(completion.added().length, 1);
});
