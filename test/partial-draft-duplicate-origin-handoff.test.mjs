import assert from "node:assert/strict";
import test from "node:test";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { startPartialBeltCompletion } from "../packages/core/src/partial-belt-completion.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";

const makeListing = (source, name, repo, path) => ({
  source,
  name,
  listingUrl: `https://example.com/${source}/${name}`,
  repo,
  path,
  scores: [],
});

const makeSkillItem = (repo, path, name, foundOn) => ({
  kind: "skill",
  name,
  repo,
  path,
  commit: "a".repeat(40),
  found_on: [...foundOn],
});

const refKey = ({ kind, id }) => `${kind}\0${id}`;

function saveRefs(completion) {
  return buildSaveQuestion({
    candidates: completion.added(),
    events: [],
    job: "audit a website",
    takenNames: [],
  })
    .items.map(({ ref }) => ref)
    .sort((a, b) => refKey(a).localeCompare(refKey(b)));
}

test("a refreshed merged listing cannot add the same folder twice or cover another need", async () => {
  const needs = ["audit accessibility", "check mobile layout", "check links"];
  const startingBelt = {
    format_version: 1,
    name: "web-check",
    version: "1.0.0",
    items: [
      makeSkillItem("example/web", "skills/check-links", "check-links", []),
    ],
  };
  const discovery = await searchBelts({
    needs,
    local: async () => [
      {
        source: "saved",
        entry: {
          id: "saved:web-check",
          kind: { value: "belt", basis: "manifest" },
          name: "web-check",
          description: "Synthetic web checks",
          useCases: { value: ["check links"], basis: "manifest" },
          origin: {
            repo: "github.com/example/belts",
            path: "belts/web-check.yaml",
          },
          sources: [{ name: "local", url: "https://example.com/web-check" }],
        },
      },
    ],
    publicBelts: async () => [],
  });
  assert.equal(discovery.next, "offer-partial");
  assert.deepEqual(discovery.matches[0].missing, needs.slice(0, 2));

  const originalOffer = combineSearchResults({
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
        more: false,
      },
      {
        source: "skillsmp",
        results: [
          makeListing(
            "skillsmp",
            "accessibility-review",
            "github.com/example/a11y",
            "skills/a11y-audit",
          ),
        ],
        more: false,
      },
    ],
    skipped: [],
  });
  assert.equal(originalOffer.results.length, 1);
  const firstHit = originalOffer.results[0];
  assert.deepEqual(firstHit.foundOn, ["skills.sh", "skillsmp"]);
  assert.deepEqual(
    firstHit.listings.map(({ name }) => name),
    ["a11y-audit", "accessibility-review"],
  );

  const completion = startPartialBeltCompletion({
    needs,
    discovery,
    localBelts: new Map([["saved:web-check", startingBelt]]),
    searchResults: originalOffer,
  });
  assert.deepEqual(completion.offer.missing, needs.slice(0, 2));
  assert.deepEqual(completion.missing(), needs.slice(0, 2));

  const firstItem = {
    ref: { kind: "skill", id: firstHit.id },
    item: makeSkillItem(
      "example/a11y",
      "skills/a11y-audit",
      "a11y-audit",
      firstHit.foundOn,
    ),
    foundOn: firstHit.foundOn.join(", "),
  };
  assert.deepEqual(
    await completion.addSelected({
      need: needs[0],
      resultId: firstHit.id,
      draftItem: firstItem,
      load: async () => ({ status: "loaded" }),
    }),
    { status: "added" },
  );
  const originalRefs = saveRefs(completion);
  assert.deepEqual(originalRefs, [firstItem.ref]);
  assert.deepEqual(completion.missing(), [needs[1]]);

  const refreshedResults = combineSearchResults({
    found: [
      {
        source: "agentskill.sh",
        results: [
          makeListing(
            "agentskill.sh",
            "a11y-checker",
            "github.com/example/a11y",
            "skills/a11y-audit",
          ),
        ],
        more: true,
      },
    ],
    skipped: [],
  });
  assert.equal(refreshedResults.results.length, 1);
  const refreshedHit = refreshedResults.results[0];
  assert.notEqual(refreshedHit.id, firstHit.id);
  assert.deepEqual(refreshedHit.foundOn, ["agentskill.sh"]);
  assert.deepEqual(
    refreshedHit.listings.map(({ name }) => name),
    ["a11y-checker"],
  );

  const refreshedItem = {
    ref: { kind: "skill", id: refreshedHit.id },
    item: makeSkillItem(
      "example/a11y",
      "skills/a11y-audit",
      "a11y-assurance",
      refreshedHit.foundOn,
    ),
    foundOn: refreshedHit.foundOn.join(", "),
  };
  assert.deepEqual(
    await completion.addSelected({
      need: needs[0],
      resultId: refreshedHit.id,
      draftItem: refreshedItem,
      searchResults: refreshedResults,
      load: async () => ({ status: "loaded" }),
    }),
    { status: "already-there" },
  );
  assert.deepEqual(completion.missing(), [needs[1]]);
  assert.deepEqual(saveRefs(completion), originalRefs);

  const distinctResults = combineSearchResults({
    found: [
      {
        source: "skills-directory",
        results: [
          makeListing(
            "skills-directory",
            "mobile-layout-check",
            "github.com/example/mobile",
            "skills/mobile-layout-check",
          ),
        ],
        more: false,
      },
    ],
    skipped: [],
  });
  const distinctHit = distinctResults.results[0];
  const distinctItem = {
    ref: { kind: "skill", id: distinctHit.id },
    item: makeSkillItem(
      "example/mobile",
      "skills/mobile-layout-check",
      "mobile-layout-check",
      distinctHit.foundOn,
    ),
    foundOn: distinctHit.foundOn.join(", "),
  };
  assert.notEqual(distinctItem.ref.id, firstItem.ref.id);
  assert.deepEqual(
    await completion.addSelected({
      need: needs[1],
      resultId: distinctHit.id,
      draftItem: distinctItem,
      searchResults: distinctResults,
      load: async () => ({ status: "loaded" }),
    }),
    { status: "added" },
  );
  assert.deepEqual(completion.missing(), []);
  assert.deepEqual(
    saveRefs(completion),
    [firstItem.ref, distinctItem.ref].sort((a, b) =>
      refKey(a).localeCompare(refKey(b)),
    ),
  );
  assert.deepEqual(
    saveRefs(completion),
    [firstItem.ref, distinctItem.ref].sort((a, b) =>
      refKey(a).localeCompare(refKey(b)),
    ),
  );
  assert.deepEqual(completion.offer.missing, needs.slice(0, 2));
});
