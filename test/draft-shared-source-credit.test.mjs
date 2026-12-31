import assert from "node:assert/strict";
import test from "node:test";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { startPartialBeltCompletion } from "../packages/core/src/partial-belt-completion.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";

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

test("credits a three-source merged choice as one partial-belt addition", async () => {
  const needs = ["check links", "audit accessibility"];
  const startingBelt = {
    format_version: 1,
    name: "web-check",
    version: "1.0.0",
    items: [
      skill("github.com/example/web", "skills/check-links", "check-links"),
    ],
  };
  const startingBeltCopy = structuredClone(startingBelt);
  const discovery = await searchBelts({
    needs,
    local: async () => [
      {
        source: "saved",
        entry: {
          id: "saved:web-check",
          kind: { value: "belt", basis: "manifest" },
          name: "web-check",
          description: "A small website check belt",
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

  const searchResults = combineSearchResults({
    found: [
      {
        source: "skills.sh",
        results: [
          listing(
            "skills.sh",
            "site-audit",
            "github.com/org-a/tools",
            "skills/site-audit",
          ),
        ],
        more: false,
      },
      {
        source: "skillsmp",
        results: [
          listing(
            "skillsmp",
            "site-audit",
            "github.com/org-a/tools",
            "skills/site-audit",
          ),
          listing(
            "skillsmp",
            "site-audit",
            "github.com/org-b/tools",
            "skills/other-site-audit",
          ),
        ],
        more: false,
      },
      {
        source: "agentskill.sh",
        results: [
          listing(
            "agentskill.sh",
            "site-audit",
            "github.com/org-a/tools",
            "skills/site-audit",
          ),
        ],
        more: false,
      },
    ],
    skipped: [],
  });

  const merged = searchResults.results.find(
    (result) => result.origin?.repo === "github.com/org-a/tools",
  );
  const alternative = searchResults.results.find(
    (result) => result.origin?.repo === "github.com/org-b/tools",
  );
  assert.ok(merged);
  assert.ok(alternative);
  assert.equal(merged.name, alternative.name);
  assert.deepEqual(merged.foundOn, ["agentskill.sh", "skills.sh", "skillsmp"]);
  assert.deepEqual(merged.origin, {
    repo: "github.com/org-a/tools",
    path: "skills/site-audit",
  });
  assert.deepEqual(alternative.origin, {
    repo: "github.com/org-b/tools",
    path: "skills/other-site-audit",
  });

  const completion = startPartialBeltCompletion({
    needs,
    discovery,
    localBelts: new Map([["saved:web-check", startingBelt]]),
    searchResults,
  });
  assert.deepEqual(completion.offer?.missing, ["audit accessibility"]);
  assert.deepEqual(completion.missing(), ["audit accessibility"]);

  let loaded = [];
  const mergedItem = {
    ref: { kind: "skill", id: merged.id },
    item: skill("github.com/org-a/tools", "skills/site-audit", "site-audit", [
      ...merged.foundOn,
    ]),
    foundOn: merged.foundOn.join(", "),
  };
  assert.deepEqual(
    await completion.addSelected({
      need: "audit accessibility",
      resultId: merged.id,
      draftItem: mergedItem,
      load: async () => {
        loaded.push(merged.id);
        return { status: "loaded" };
      },
    }),
    { status: "added" },
  );
  assert.deepEqual(loaded, [merged.id]);
  assert.deepEqual(completion.missing(), []);
  assert.deepEqual(completion.added(), [
    { ref: mergedItem.ref, item: mergedItem.item },
  ]);

  const firstQuestion = buildSaveQuestion({
    candidates: completion.added(),
    events: [],
    job: "audit a website",
    takenNames: [],
  });
  assert.deepEqual(
    firstQuestion.items.map(({ ref }) => ref),
    [mergedItem.ref],
  );
  assert.equal(firstQuestion.items.length, 1);
  assert.equal(firstQuestion.items[0].item.repo, merged.origin.repo);
  assert.equal(firstQuestion.items[0].item.path, merged.origin.path);
  assert.deepEqual(firstQuestion.items[0].item.found_on, merged.foundOn);
  assert.ok(
    firstQuestion.items.every(({ item }) => item.name !== "check-links"),
  );

  assert.equal(completion.remove(mergedItem.ref), true);
  assert.deepEqual(completion.missing(), ["audit accessibility"]);
  const alternativeItem = {
    ref: { kind: "skill", id: alternative.id },
    item: skill(
      alternative.origin.repo,
      alternative.origin.path,
      alternative.name,
      [...alternative.foundOn],
    ),
    foundOn: alternative.foundOn.join(", "),
  };
  assert.deepEqual(
    await completion.addSelected({
      need: "audit accessibility",
      resultId: alternative.id,
      draftItem: alternativeItem,
      load: async () => ({ status: "loaded" }),
    }),
    { status: "added" },
  );
  assert.deepEqual(completion.missing(), []);

  const finalQuestion = buildSaveQuestion({
    candidates: completion.added(),
    events: [],
    job: "audit a website",
    takenNames: [],
  });
  assert.deepEqual(
    finalQuestion.items.map(({ ref }) => ref),
    [alternativeItem.ref],
  );
  assert.equal(finalQuestion.items.length, 1);
  assert.equal(finalQuestion.items[0].item.repo, alternative.origin.repo);
  assert.equal(finalQuestion.items[0].item.path, alternative.origin.path);
  assert.ok(
    finalQuestion.items.every(
      ({ item }) =>
        item.name !== "check-links" && item.path !== merged.origin.path,
    ),
  );
  assert.deepEqual(startingBelt, startingBeltCopy);
});
