import assert from "node:assert/strict";
import test from "node:test";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { startPartialBeltCompletion } from "../packages/core/src/partial-belt-completion.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";

const skill = (name, repo, path, commit) => ({
  kind: "skill",
  name,
  repo,
  path,
  commit,
});

const listing = (source, name, repo, path) => ({
  source,
  name,
  listingUrl: `https://example.com/${source}/${name}`,
  repo,
  path,
  scores: [],
});

const page = (source, results) =>
  combineSearchResults({
    found: [{ source, results, more: false }],
    skipped: [],
  });

test("retry a waiting draft addition after a later page replaces its candidate pool", async () => {
  const needs = ["check links", "audit accessibility", "check mobile layout"];
  const startingBelt = {
    format_version: 1,
    name: "web-check",
    version: "1.0.0",
    items: [
      skill(
        "check-links",
        "github.com/example/web",
        "skills/check-links",
        "a".repeat(40),
      ),
    ],
  };
  const startingBeltBefore = structuredClone(startingBelt);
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

  const firstPage = page("skills.sh", [
    listing(
      "skills.sh",
      "a11y-audit",
      "github.com/example/a11y-old",
      "skills/a11y-audit",
    ),
  ]);
  const oldHit = firstPage.results[0];
  const laterPage = page("skillsmp", [
    listing(
      "skillsmp",
      "mobile-check",
      "github.com/example/mobile",
      "skills/mobile-check",
    ),
    listing(
      "skillsmp",
      "a11y-audit-plus",
      "github.com/example/a11y-new",
      "skills/a11y-audit-plus",
    ),
  ]);
  const mobileHit = laterPage.results.find(
    (hit) => hit.name === "mobile-check",
  );
  const replacementHit = laterPage.results.find(
    (hit) => hit.name === "a11y-audit-plus",
  );
  assert.ok(mobileHit);
  assert.ok(replacementHit);

  const completion = startPartialBeltCompletion({
    needs,
    discovery,
    localBelts: new Map([["saved:web-check", startingBelt]]),
    searchResults: firstPage,
  });
  assert.deepEqual(completion.missing(), [
    "audit accessibility",
    "check mobile layout",
  ]);

  const loadCalls = [];
  const load =
    (id, status = "loaded") =>
    async () => {
      loadCalls.push(id);
      return status === "waiting"
        ? { status, message: "approval pending" }
        : { status };
    };
  const oldCandidate = {
    ref: { kind: "skill", id: oldHit.id },
    item: skill(
      "a11y-audit",
      "github.com/example/a11y-old",
      "skills/a11y-audit",
      "1".repeat(40),
    ),
    foundOn: "skills.sh",
  };
  assert.deepEqual(
    await completion.addSelected({
      need: "audit accessibility",
      resultId: oldHit.id,
      draftItem: oldCandidate,
      load: load(oldHit.id, "waiting"),
    }),
    { status: "waiting", message: "approval pending" },
  );
  assert.deepEqual(completion.added(), []);
  assert.deepEqual(completion.missing(), [
    "audit accessibility",
    "check mobile layout",
  ]);

  const mobileCandidate = {
    ref: { kind: "skill", id: mobileHit.id },
    item: skill(
      "mobile-check",
      "github.com/example/mobile",
      "skills/mobile-check",
      "2".repeat(40),
    ),
    foundOn: "skillsmp",
  };
  assert.deepEqual(
    await completion.addSelected({
      need: "check mobile layout",
      resultId: mobileHit.id,
      searchResults: laterPage,
      draftItem: mobileCandidate,
      load: load(mobileHit.id),
    }),
    { status: "added" },
  );
  assert.deepEqual(
    completion.candidates().results.map((hit) => hit.id),
    laterPage.results.map((hit) => hit.id),
  );

  await assert.rejects(
    completion.addSelected({
      need: "audit accessibility",
      resultId: oldHit.id,
      draftItem: oldCandidate,
      load: load(oldHit.id),
    }),
    RangeError,
  );
  assert.equal(loadCalls.filter((id) => id === oldHit.id).length, 1);

  const replacementCandidate = {
    ref: { kind: "skill", id: replacementHit.id },
    item: skill(
      "a11y-audit-plus",
      "github.com/example/a11y-new",
      "skills/a11y-audit-plus",
      "3".repeat(40),
    ),
    foundOn: "skillsmp",
  };
  assert.deepEqual(
    await completion.addSelected({
      need: "audit accessibility",
      resultId: replacementHit.id,
      draftItem: replacementCandidate,
      load: load(replacementHit.id),
    }),
    { status: "added" },
  );

  assert.deepEqual(completion.missing(), []);
  assert.deepEqual(completion.added(), [
    { ref: mobileCandidate.ref, item: mobileCandidate.item },
    { ref: replacementCandidate.ref, item: replacementCandidate.item },
  ]);
  const saveQuestion = buildSaveQuestion({
    candidates: completion.added(),
    events: [],
    job: "check a website",
    takenNames: [],
  });
  assert.deepEqual(
    saveQuestion.items.map(({ ref, item }) => ({ ref, commit: item.commit })),
    [
      { ref: mobileCandidate.ref, commit: "2".repeat(40) },
      { ref: replacementCandidate.ref, commit: "3".repeat(40) },
    ],
  );
  assert.deepEqual(loadCalls, [oldHit.id, mobileHit.id, replacementHit.id]);
  assert.deepEqual(startingBelt, startingBeltBefore);
});
