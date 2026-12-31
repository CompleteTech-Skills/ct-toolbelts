import assert from "node:assert/strict";
import test from "node:test";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { startPartialBeltCompletion } from "../packages/core/src/partial-belt-completion.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";

const skill = (repo, path, name) => ({
  kind: "skill",
  name,
  repo,
  path,
  commit: "a".repeat(40),
});

const beltEntry = {
  id: "saved:starter",
  kind: { value: "belt", basis: "manifest" },
  name: "starter",
  description: "Starter belt",
  useCases: { value: ["check links"], basis: "manifest" },
  origin: { repo: "github.com/example/belts", path: "belts/starter.yaml" },
  sources: [{ name: "local", url: "https://example.com/starter" }],
};

const listing = (name, repo, path) => ({
  source: "skills.sh",
  name,
  listingUrl: `https://example.com/skills/${name}`,
  repo,
  path,
  scores: [],
});

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("a rejected selection can be retried after another selection succeeds", async () => {
  const needs = ["check links", "audit accessibility", "check mobile layout"];
  const originalBelt = {
    format_version: 1,
    name: "starter",
    version: "1.0.0",
    items: [skill("example/links", "skills/check-links", "check-links")],
  };
  const discovery = await searchBelts({
    needs,
    local: async () => [{ source: "saved", entry: beltEntry }],
    publicBelts: async () => [],
  });
  const searchResults = combineSearchResults({
    found: [
      {
        source: "skills.sh",
        results: [
          listing("a11y-audit", "github.com/example/a11y", "skills/a11y-audit"),
          listing(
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
  const completion = startPartialBeltCompletion({
    needs,
    discovery,
    localBelts: new Map([["saved:starter", originalBelt]]),
    searchResults,
  });
  assert.deepEqual(completion.missing(), [
    "audit accessibility",
    "check mobile layout",
  ]);

  const [a11y, mobile] = completion.candidates().results;
  const a11yItem = {
    ref: { kind: "skill", id: a11y.id },
    item: skill("example/a11y", "skills/a11y-audit", "a11y-audit"),
    foundOn: "skills.sh",
  };
  const mobileItem = {
    ref: { kind: "skill", id: mobile.id },
    item: skill("example/mobile", "skills/mobile-check", "mobile-check"),
    foundOn: "skills.sh",
  };

  const heldLoad = deferred();
  const rejectedAttempt = completion.addSelected({
    need: "audit accessibility",
    resultId: a11y.id,
    draftItem: a11yItem,
    load: () => heldLoad.promise,
  });
  assert.deepEqual(completion.added(), []);
  assert.deepEqual(completion.missing(), [
    "audit accessibility",
    "check mobile layout",
  ]);

  assert.deepEqual(
    await completion.addSelected({
      need: "check mobile layout",
      resultId: mobile.id,
      draftItem: mobileItem,
      load: async () => ({ status: "loaded" }),
    }),
    { status: "added" },
  );
  assert.deepEqual(completion.missing(), ["audit accessibility"]);
  assert.deepEqual(completion.added(), [
    { ref: mobileItem.ref, item: mobileItem.item },
  ]);

  heldLoad.reject(new Error("synthetic load failure"));
  await assert.rejects(rejectedAttempt, /synthetic load failure/);
  assert.deepEqual(completion.missing(), ["audit accessibility"]);
  assert.deepEqual(completion.added(), [
    { ref: mobileItem.ref, item: mobileItem.item },
  ]);

  assert.deepEqual(
    await completion.addSelected({
      need: "audit accessibility",
      resultId: a11y.id,
      draftItem: a11yItem,
      load: async () => ({ status: "loaded" }),
    }),
    { status: "added" },
  );
  assert.deepEqual(completion.missing(), []);
  assert.deepEqual(completion.added(), [
    { ref: mobileItem.ref, item: mobileItem.item },
    { ref: a11yItem.ref, item: a11yItem.item },
  ]);

  const question = buildSaveQuestion({
    candidates: completion.added(),
    events: [],
    job: "check website",
    takenNames: [],
  });
  assert.deepEqual(
    question.items.map(({ ref }) => ref),
    [mobileItem.ref, a11yItem.ref],
  );
  assert.equal(question.items.length, 2);
  assert.ok(
    question.items.every((entry) => entry.item.name !== "check-links"),
    "the starting belt item must not be offered as an addition",
  );
  assert.deepEqual(completion.candidates(), searchResults);
});
