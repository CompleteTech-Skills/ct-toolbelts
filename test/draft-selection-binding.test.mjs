import assert from "node:assert/strict";
import test from "node:test";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { startPartialBeltCompletion } from "../packages/core/src/partial-belt-completion.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";

const makeSkillItem = (repo, path, name, extra = {}) => ({
  kind: "skill",
  name,
  repo,
  path,
  commit: "a".repeat(40),
  ...extra,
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
  ...(repo === undefined ? {} : { repo }),
  ...(path === undefined ? {} : { path }),
  scores: [],
});

test("binds skill selections to search results across same-name skills, a merged result, a later page, and a partial belt", async () => {
  const needs = [
    "check links",
    "audit accessibility",
    "check seo",
    "check mobile layout",
  ];
  const startingBelt = makeBelt("web-check", [
    makeSkillItem(
      "github.com/example/web",
      "skills/check-links",
      "check-links",
    ),
  ]);
  const startingBeltCopy = structuredClone(startingBelt);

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

  // Page 1: two same-name skills ("site-audit") from different repos,
  // with org-b merged across two sources ("skills.sh" and "skillsmp").
  const pageOne = combineSearchResults({
    found: [
      {
        source: "skills.sh",
        results: [
          makeListing(
            "skills.sh",
            "site-audit",
            "github.com/org-a/tools",
            "skills/site-audit",
          ),
          makeListing(
            "skills.sh",
            "site-audit",
            "github.com/org-b/tools",
            "skills/site-audit",
          ),
        ],
        more: true,
      },
      {
        source: "skillsmp",
        results: [
          makeListing(
            "skillsmp",
            "site-audit",
            "github.com/org-b/tools",
            "skills/site-audit",
          ),
        ],
        more: false,
      },
    ],
    skipped: [],
  });

  assert.equal(pageOne.results.length, 2);
  const hitA = pageOne.results.find(
    (entry) => entry.origin?.repo === "github.com/org-a/tools",
  );
  const hitB = pageOne.results.find(
    (entry) => entry.origin?.repo === "github.com/org-b/tools",
  );
  assert.ok(hitA);
  assert.ok(hitB);
  assert.deepEqual(hitA.foundOn, ["skills.sh"]);
  assert.deepEqual(hitB.foundOn, ["skills.sh", "skillsmp"]);

  // Page 2: later page result for the remaining need.
  const pageTwo = combineSearchResults({
    found: [
      {
        source: "clawhub",
        results: [
          makeListing(
            "clawhub",
            "mobile-check",
            "github.com/org-c/mobile",
            "skills/mobile-check",
          ),
        ],
        more: false,
      },
    ],
    skipped: [],
  });
  const hitMobile = pageTwo.results[0];
  assert.ok(hitMobile);

  const completion = startPartialBeltCompletion({
    needs,
    discovery,
    localBelts: new Map([["saved:web-check", startingBelt]]),
    searchResults: pageOne,
  });

  assert.deepEqual(completion.offer, {
    id: "saved:web-check",
    name: "web-check",
    missing: ["audit accessibility", "check seo", "check mobile layout"],
    text: "The web-check belt is missing: audit accessibility, check seo, check mobile layout.",
  });

  let loadCalls = 0;
  const load = async () => {
    loadCalls += 1;
    return { status: "loaded" };
  };

  // Mismatched repo (same-name skill from org-b supplied for hitA).
  await assert.rejects(
    completion.addSelected({
      need: "audit accessibility",
      resultId: hitA.id,
      draftItem: {
        ref: { kind: "skill", id: hitA.id },
        item: makeSkillItem(
          "github.com/org-b/tools",
          "skills/site-audit",
          "site-audit",
        ),
        foundOn: "skills.sh",
      },
      load,
    }),
    RangeError,
  );

  // Mismatched folder path.
  await assert.rejects(
    completion.addSelected({
      need: "audit accessibility",
      resultId: hitA.id,
      draftItem: {
        ref: { kind: "skill", id: hitA.id },
        item: makeSkillItem(
          "github.com/org-a/tools",
          "skills/other-audit",
          "site-audit",
        ),
        foundOn: "skills.sh",
      },
      load,
    }),
    RangeError,
  );

  // Structured found_on contains a source not belonging to hitA.
  await assert.rejects(
    completion.addSelected({
      need: "audit accessibility",
      resultId: hitA.id,
      draftItem: {
        ref: { kind: "skill", id: hitA.id },
        item: makeSkillItem(
          "github.com/org-a/tools",
          "skills/site-audit",
          "site-audit",
          { found_on: ["skills.sh", "skillsmp"] },
        ),
        foundOn: "skills.sh",
      },
      load,
    }),
    RangeError,
  );

  // Combined display label includes a source not belonging to hitA.
  await assert.rejects(
    completion.addSelected({
      need: "audit accessibility",
      resultId: hitA.id,
      draftItem: {
        ref: { kind: "skill", id: hitA.id },
        item: makeSkillItem(
          "github.com/org-a/tools",
          "skills/site-audit",
          "site-audit",
        ),
        foundOn: "skills.sh, skillsmp",
      },
      load,
    }),
    RangeError,
  );

  // Invalid selection on a later page must not invoke load or replace candidates.
  await assert.rejects(
    completion.addSelected({
      need: "check mobile layout",
      resultId: hitMobile.id,
      searchResults: pageTwo,
      draftItem: {
        ref: { kind: "skill", id: hitMobile.id },
        item: makeSkillItem(
          "github.com/org-a/tools",
          "skills/mobile-check",
          "mobile-check",
        ),
        foundOn: "clawhub",
      },
      load,
    }),
    RangeError,
  );

  assert.equal(loadCalls, 0);
  assert.deepEqual(completion.added(), []);
  assert.deepEqual(completion.missing(), [
    "audit accessibility",
    "check seo",
    "check mobile layout",
  ]);
  assert.deepEqual(
    completion.candidates().results.map((entry) => entry.id),
    pageOne.results.map((entry) => entry.id),
  );

  // Valid addition of merged result B with full github.com/ spelling
  // and combined display label.
  const draftB = {
    ref: { kind: "skill", id: hitB.id },
    item: makeSkillItem(
      "github.com/org-b/tools",
      "skills/site-audit",
      "site-audit",
      { found_on: [...hitB.foundOn] },
    ),
    foundOn: hitB.foundOn.join(", "),
  };
  assert.deepEqual(
    await completion.addSelected({
      need: "check seo",
      resultId: hitB.id,
      draftItem: draftB,
      load,
    }),
    { status: "added" },
  );

  // Valid addition of result A using short owner/repo spelling (mixed case).
  const draftA = {
    ref: { kind: "skill", id: hitA.id },
    item: makeSkillItem("Org-A/Tools", "skills/site-audit", "site-audit"),
    foundOn: "skills.sh",
  };
  assert.deepEqual(
    await completion.addSelected({
      need: "audit accessibility",
      resultId: hitA.id,
      draftItem: draftA,
      load,
    }),
    { status: "added" },
  );

  // Valid addition from the later page.
  const draftMobile = {
    ref: { kind: "skill", id: hitMobile.id },
    item: makeSkillItem(
      "github.com/org-c/mobile",
      "skills/mobile-check",
      "mobile-check",
      { found_on: ["clawhub"] },
    ),
    foundOn: "clawhub",
  };
  assert.deepEqual(
    await completion.addSelected({
      need: "check mobile layout",
      resultId: hitMobile.id,
      searchResults: pageTwo,
      draftItem: draftMobile,
      load,
    }),
    { status: "added" },
  );

  assert.equal(loadCalls, 3);
  assert.deepEqual(completion.missing(), []);
  assert.equal(completion.added().length, 3);

  // All valid additions stay in one set for saving.
  const questionAll = buildSaveQuestion({
    candidates: completion.added(),
    events: [],
    job: "audit site",
    takenNames: [],
  });
  assert.deepEqual(
    questionAll.items.map((entry) => entry.ref),
    [draftB.ref, draftA.ref, draftMobile.ref],
  );

  // Removing an added item reopens its need and removes it from the save set.
  assert.equal(completion.remove(draftB.ref), true);
  assert.deepEqual(completion.missing(), ["check seo"]);
  const questionAfterRemove = buildSaveQuestion({
    candidates: completion.added(),
    events: [],
    job: "audit site",
    takenNames: [],
  });
  assert.deepEqual(
    questionAfterRemove.items.map((entry) => entry.ref),
    [draftA.ref, draftMobile.ref],
  );

  // Original partial belt is untouched.
  assert.deepEqual(startingBelt, startingBeltCopy);
});

test("preserves incomplete listings without guessing missing origins while still validating known fields and found_on", async () => {
  const needs = ["task-one", "task-two"];
  const discovery = await searchBelts({
    needs,
    local: async () => [],
    publicBelts: async () => [],
  });

  const searchResults = combineSearchResults({
    found: [
      {
        source: "skillsmp",
        results: [
          makeListing("skillsmp", "no-origin", undefined, undefined),
          makeListing(
            "skillsmp",
            "no-path",
            "github.com/org-d/skills",
            undefined,
          ),
        ],
        more: false,
      },
    ],
    skipped: [],
  });

  const noOriginHit = searchResults.results.find(
    (entry) => entry.name === "no-origin",
  );
  const noPathHit = searchResults.results.find(
    (entry) => entry.name === "no-path",
  );
  assert.equal(noOriginHit.origin, null);
  assert.deepEqual(noPathHit.origin, { repo: "github.com/org-d/skills" });

  const completion = startPartialBeltCompletion({
    needs,
    discovery,
    searchResults,
  });

  let loadCalls = 0;
  const load = async () => {
    loadCalls += 1;
    return { status: "loaded" };
  };

  // Foreign found_on is still rejected even when origin is null.
  await assert.rejects(
    completion.addSelected({
      need: "task-one",
      resultId: noOriginHit.id,
      draftItem: {
        ref: { kind: "skill", id: noOriginHit.id },
        item: makeSkillItem(
          "github.com/caller/resolved",
          "skills/no-origin",
          "no-origin",
          { found_on: ["other-source"] },
        ),
        foundOn: "skillsmp",
      },
      load,
    }),
    RangeError,
  );

  // Wrong repo is still rejected when origin.repo is known even if path is absent.
  await assert.rejects(
    completion.addSelected({
      need: "task-two",
      resultId: noPathHit.id,
      draftItem: {
        ref: { kind: "skill", id: noPathHit.id },
        item: makeSkillItem(
          "github.com/other/repo",
          "skills/no-path",
          "no-path",
        ),
        foundOn: "skillsmp",
      },
      load,
    }),
    RangeError,
  );

  assert.equal(loadCalls, 0);
  assert.deepEqual(completion.added(), []);

  // Caller-supplied origin fields are accepted when the listing lacks them.
  assert.deepEqual(
    await completion.addSelected({
      need: "task-one",
      resultId: noOriginHit.id,
      draftItem: {
        ref: { kind: "skill", id: noOriginHit.id },
        item: makeSkillItem(
          "github.com/caller/resolved",
          "skills/no-origin",
          "no-origin",
          { found_on: ["skillsmp"] },
        ),
        foundOn: "skillsmp",
      },
      load,
    }),
    { status: "added" },
  );

  // Caller-supplied path is accepted when origin.repo matches and origin.path is absent.
  assert.deepEqual(
    await completion.addSelected({
      need: "task-two",
      resultId: noPathHit.id,
      draftItem: {
        ref: { kind: "skill", id: noPathHit.id },
        item: makeSkillItem("org-d/skills", "skills/custom-path", "no-path"),
        foundOn: "skillsmp",
      },
      load,
    }),
    { status: "added" },
  );

  assert.equal(loadCalls, 2);
  assert.deepEqual(completion.missing(), []);
  assert.equal(completion.added().length, 2);
});
