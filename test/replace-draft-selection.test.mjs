import assert from "node:assert/strict";
import test from "node:test";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { startPartialBeltCompletion } from "../packages/core/src/partial-belt-completion.ts";

const skill = (repo, path, name, found_on) => ({
  kind: "skill",
  name,
  repo,
  path,
  commit: "a".repeat(40),
  ...(found_on === undefined ? {} : { found_on }),
});

const listing = (source, name, repo, path) => ({
  source,
  name,
  listingUrl: `https://example.com/${source}/${name}`,
  repo,
  path,
  scores: [],
});

const searchResults = (source, results) =>
  combineSearchResults({
    found: [{ source, results, more: false }],
    skipped: [],
  });

test("replace one partial belt addition from a later search without losing the original belt", async () => {
  const needs = ["check links", "audit accessibility", "check mobile layout"];
  const originalBelt = {
    format_version: 1,
    name: "web-check",
    version: "1.0.0",
    items: [
      skill("github.com/example/web", "skills/check-links", "check-links"),
    ],
  };
  const originalSnapshot = structuredClone(originalBelt);
  const discovery = await searchBelts({
    needs,
    local: async () => [
      {
        source: "saved",
        entry: {
          id: "saved:web-check",
          kind: { value: "belt", basis: "manifest" },
          name: "web-check",
          description: "Website checks",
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

  const firstResults = searchResults("skills.sh", [
    listing(
      "skills.sh",
      "a11y-audit",
      "github.com/example/a11y",
      "skills/a11y-audit",
    ),
    listing(
      "skills.sh",
      "mobile-check",
      "github.com/example/mobile",
      "skills/mobile-check",
    ),
  ]);
  const [a11yHit, oldMobileHit] = firstResults.results;
  assert.ok(a11yHit);
  assert.ok(oldMobileHit);
  const completion = startPartialBeltCompletion({
    needs,
    discovery,
    localBelts: new Map([["saved:web-check", originalBelt]]),
    searchResults: firstResults,
  });

  assert.deepEqual(completion.offer, {
    id: "saved:web-check",
    name: "web-check",
    missing: ["audit accessibility", "check mobile layout"],
    text: "The web-check belt is missing: audit accessibility, check mobile layout.",
  });
  assert.deepEqual(completion.missing(), [
    "audit accessibility",
    "check mobile layout",
  ]);
  assert.deepEqual(completion.added(), []);
  assert.deepEqual(
    completion.candidates().results.map((hit) => hit.foundOn),
    [["skills.sh"], ["skills.sh"]],
  );

  const a11y = {
    ref: { kind: "skill", id: a11yHit.id },
    item: skill("github.com/example/a11y", "skills/a11y-audit", "a11y-audit", [
      "skills.sh",
    ]),
    foundOn: "skills.sh",
  };
  assert.deepEqual(
    await completion.addSelected({
      need: "audit accessibility",
      resultId: a11yHit.id,
      draftItem: a11y,
      load: async () => ({ status: "loaded" }),
    }),
    { status: "added" },
  );
  assert.deepEqual(completion.missing(), ["check mobile layout"]);
  assert.deepEqual(completion.added(), [{ ref: a11y.ref, item: a11y.item }]);
  assert.deepEqual(
    completion.candidates().results.map((hit) => hit.foundOn),
    [["skills.sh"], ["skills.sh"]],
  );

  const oldMobile = {
    ref: { kind: "skill", id: oldMobileHit.id },
    item: skill(
      "github.com/example/mobile",
      "skills/mobile-check",
      "mobile-check",
      ["skills.sh"],
    ),
    foundOn: "skills.sh",
  };
  assert.deepEqual(
    await completion.addSelected({
      need: "check mobile layout",
      resultId: oldMobileHit.id,
      draftItem: oldMobile,
      load: async () => ({ status: "loaded" }),
    }),
    { status: "added" },
  );
  assert.deepEqual(completion.missing(), []);
  assert.deepEqual(completion.added(), [
    { ref: a11y.ref, item: a11y.item },
    { ref: oldMobile.ref, item: oldMobile.item },
  ]);
  assert.deepEqual(
    completion.candidates().results.map((hit) => hit.foundOn),
    [["skills.sh"], ["skills.sh"]],
  );

  assert.equal(completion.remove(oldMobile.ref), true);
  assert.deepEqual(completion.missing(), ["check mobile layout"]);
  assert.deepEqual(completion.added(), [{ ref: a11y.ref, item: a11y.item }]);
  assert.deepEqual(
    completion.candidates().results.map((hit) => hit.foundOn),
    [["skills.sh"], ["skills.sh"]],
  );

  const laterResults = searchResults("skillsmp", [
    listing(
      "skillsmp",
      "mobile-check-pro",
      "github.com/example/mobile-pro",
      "skills/mobile-check-pro",
    ),
  ]);
  const replacementHit = laterResults.results[0];
  assert.ok(replacementHit);
  assert.notEqual(replacementHit.id, oldMobileHit.id);
  const replacement = {
    ref: { kind: "skill", id: replacementHit.id },
    item: skill(
      "github.com/example/mobile-pro",
      "skills/mobile-check-pro",
      "mobile-check-pro",
      ["skillsmp"],
    ),
    foundOn: "skillsmp",
  };

  assert.deepEqual(
    await completion.addSelected({
      need: "check mobile layout",
      resultId: replacementHit.id,
      searchResults: laterResults,
      draftItem: replacement,
      load: async () => ({ status: "waiting", message: "approval pending" }),
    }),
    { status: "waiting", message: "approval pending" },
  );
  assert.deepEqual(completion.missing(), ["check mobile layout"]);
  assert.deepEqual(completion.added(), [{ ref: a11y.ref, item: a11y.item }]);
  assert.deepEqual(
    completion.candidates().results.map((hit) => hit.foundOn),
    [["skillsmp"]],
  );

  assert.deepEqual(
    await completion.addSelected({
      need: "check mobile layout",
      resultId: replacementHit.id,
      draftItem: replacement,
      load: async () => ({ status: "loaded" }),
    }),
    { status: "added" },
  );
  assert.deepEqual(completion.missing(), []);
  assert.deepEqual(completion.added(), [
    { ref: a11y.ref, item: a11y.item },
    { ref: replacement.ref, item: replacement.item },
  ]);
  assert.deepEqual(
    completion.candidates().results.map((hit) => hit.foundOn),
    [["skillsmp"]],
  );

  assert.equal(completion.remove(oldMobile.ref), false);
  assert.deepEqual(completion.missing(), []);
  assert.deepEqual(completion.added(), [
    { ref: a11y.ref, item: a11y.item },
    { ref: replacement.ref, item: replacement.item },
  ]);
  assert.deepEqual(
    completion.candidates().results.map((hit) => hit.foundOn),
    [["skillsmp"]],
  );
  assert.deepEqual(originalBelt, originalSnapshot);
});
