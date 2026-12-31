import assert from "node:assert/strict";
import test from "node:test";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { startPartialBeltCompletion } from "../packages/core/src/partial-belt-completion.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";

const makeSkill = (repo, path, name, foundOn) => ({
  kind: "skill",
  name,
  repo,
  path,
  commit: "a".repeat(40),
  found_on: [...foundOn],
});

const makeListing = (source, name, repo, path) => ({
  source,
  name,
  listingUrl: `https://example.test/${source}/${name}`,
  repo,
  path,
  scores: [],
});

const draftItem = (hit, name) => ({
  ref: { kind: "skill", id: hit.id },
  item: makeSkill(hit.origin.repo, hit.origin.path, name, hit.foundOn),
  foundOn: hit.foundOn.join(", "),
});

test("recovers a timed-out source while completing a partial belt across searches", async () => {
  const needs = ["check links", "audit accessibility", "check mobile layout"];
  const originalBelt = {
    format_version: 1,
    name: "site-basics",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "link-checker",
        repo: "example/site-tools",
        path: "skills/link-checker",
        commit: "c".repeat(40),
      },
    ],
  };
  const originalSnapshot = structuredClone(originalBelt);
  const discovery = await searchBelts({
    needs,
    local: async () => [
      {
        source: "saved",
        entry: {
          id: "saved:site-basics",
          kind: { value: "belt", basis: "manifest" },
          name: "site-basics",
          description: "Site basics",
          useCases: { value: ["check links"], basis: "manifest" },
          origin: {
            repo: "github.com/example/belts",
            path: "belts/site-basics.yaml",
          },
          sources: [{ name: "local", url: "https://example.test/belt" }],
        },
      },
    ],
    publicBelts: async () => [],
  });

  const firstRound = combineSearchResults({
    found: [
      {
        source: "fixture-available",
        results: [
          makeListing(
            "fixture-available",
            "a11y-audit",
            "github.com/example/a11y",
            "skills/a11y-audit",
          ),
        ],
        more: false,
      },
    ],
    skipped: [
      {
        source: "fixture-timeout",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  });
  const completion = startPartialBeltCompletion({
    needs,
    discovery,
    localBelts: new Map([["saved:site-basics", originalBelt]]),
    searchResults: firstRound,
  });

  assert.equal(completion.startBeltId, "saved:site-basics");
  assert.deepEqual(completion.offer?.missing, [
    "audit accessibility",
    "check mobile layout",
  ]);
  assert.deepEqual(completion.missing(), [
    "audit accessibility",
    "check mobile layout",
  ]);

  const firstHit = firstRound.results[0];
  assert.ok(firstHit);
  const firstItem = draftItem(firstHit, "a11y-audit");
  assert.deepEqual(
    await completion.addSelected({
      need: "audit accessibility",
      resultId: firstHit.id,
      draftItem: firstItem,
      load: async () => ({ status: "loaded" }),
    }),
    { status: "added" },
  );
  assert.deepEqual(completion.missing(), ["check mobile layout"]);
  assert.equal(completion.added().length, 1);

  // The timed-out source returns alongside the first source. Its duplicate
  // listing merges with the accepted skill; its other result covers the last
  // missing need.
  const recoveredRound = combineSearchResults({
    found: [
      {
        source: "fixture-available",
        results: [
          makeListing(
            "fixture-available",
            "a11y-audit",
            "github.com/example/a11y",
            "skills/a11y-audit",
          ),
        ],
        more: false,
      },
      {
        source: "fixture-timeout",
        results: [
          makeListing(
            "fixture-timeout",
            "a11y-audit",
            "github.com/example/a11y",
            "skills/a11y-audit",
          ),
          makeListing(
            "fixture-timeout",
            "mobile-check",
            "github.com/example/mobile",
            "skills/mobile-check",
          ),
        ],
        more: false,
      },
    ],
    skipped: [],
  });
  assert.equal(recoveredRound.results.length, 2);
  const recoveredDuplicate = recoveredRound.results.find(
    (hit) => hit.name === "a11y-audit",
  );
  const finalHit = recoveredRound.results.find(
    (hit) => hit.name === "mobile-check",
  );
  assert.ok(recoveredDuplicate);
  assert.ok(finalHit);
  assert.deepEqual(recoveredDuplicate.foundOn, [
    "fixture-available",
    "fixture-timeout",
  ]);
  assert.deepEqual(completion.missing(), ["check mobile layout"]);

  const duplicateItem = draftItem(recoveredDuplicate, "a11y-audit");
  assert.deepEqual(
    await completion.addSelected({
      need: "audit accessibility",
      resultId: recoveredDuplicate.id,
      draftItem: duplicateItem,
      load: async () => {
        assert.fail("an already loaded duplicate must not load again");
      },
      searchResults: recoveredRound,
    }),
    { status: "already-there" },
  );
  assert.deepEqual(completion.missing(), ["check mobile layout"]);
  assert.equal(completion.added().length, 1);

  const finalItem = draftItem(finalHit, "mobile-check");
  assert.deepEqual(
    await completion.addSelected({
      need: "check mobile layout",
      resultId: finalHit.id,
      draftItem: finalItem,
      load: async () => ({ status: "refused", message: "declined" }),
    }),
    { status: "refused", message: "declined" },
  );
  assert.deepEqual(completion.missing(), ["check mobile layout"]);
  assert.equal(completion.added().length, 1);

  await assert.rejects(
    completion.addSelected({
      need: "check mobile layout",
      resultId: finalHit.id,
      draftItem: finalItem,
      load: async () => {
        throw new Error("synthetic load failure");
      },
    }),
    /synthetic load failure/,
  );
  assert.deepEqual(completion.missing(), ["check mobile layout"]);
  assert.equal(completion.added().length, 1);

  assert.deepEqual(
    await completion.addSelected({
      need: "check mobile layout",
      resultId: finalHit.id,
      draftItem: finalItem,
      load: async () => ({ status: "loaded" }),
    }),
    { status: "added" },
  );
  assert.deepEqual(completion.missing(), []);
  assert.deepEqual(
    completion.added().map(({ ref }) => ref),
    [firstItem.ref, finalItem.ref],
  );

  const saveQuestion = buildSaveQuestion({
    candidates: completion.added(),
    events: [],
    job: "check a site",
    takenNames: [],
  });
  assert.equal(saveQuestion.items.length, 2);
  assert.deepEqual(
    saveQuestion.items.map(({ ref }) => ref),
    [firstItem.ref, finalItem.ref],
  );
  assert.equal(completion.startBeltId, "saved:site-basics");
  assert.deepEqual(originalBelt, originalSnapshot);
});
