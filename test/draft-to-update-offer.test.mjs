import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { offerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { startPartialBeltCompletion } from "../packages/core/src/partial-belt-completion.ts";

const skill = (name, repo, path, commit = "a".repeat(40)) => ({
  kind: "skill",
  name,
  repo,
  path,
  commit,
});

const listing = (name, repo, path) => ({
  source: "skills.sh",
  name,
  listingUrl: `https://example.com/${name}`,
  repo,
  path,
  scores: [],
});

test("partial belt additions produce an update offer from loaded draft items", async () => {
  const needs = ["check links", "audit accessibility", "check mobile layout"];
  const belt = {
    format_version: 1,
    name: "web-check",
    version: "1.2.0",
    description: "Check a website.",
    items: [
      skill("check-links", "github.com/example/web", "skills/check-links"),
      skill("review-forms", "github.com/example/web", "skills/review-forms"),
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
          description: "Check links and forms.",
          useCases: { value: ["check links"], basis: "manifest" },
          origin: {
            repo: "github.com/example/belts",
            path: "belts/web-check.yaml",
          },
          sources: [],
        },
      },
    ],
    publicBelts: async () => [],
  });
  assert.equal(discovery.next, "offer-partial");
  assert.equal(discovery.matches[0].candidate.entry.id, "saved:web-check");

  const combined = combineSearchResults({
    found: [
      {
        source: "skills.sh",
        results: [
          listing("a11y-audit", "github.com/example/a11y", "skills/a11y-audit"),
          listing(
            "mobile-first",
            "github.com/example/mobile",
            "skills/mobile-first",
          ),
          listing(
            "mobile-review",
            "github.com/example/mobile-review",
            "skills/mobile-review",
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
    localBelts: [{ id: "saved:web-check", belt }],
    searchResults: combined,
  });
  assert.equal(completion.startBeltId, "saved:web-check");

  const hit = (name) => combined.results.find((result) => result.name === name);
  const selected = (name, itemName, repo, path) => {
    const result = hit(name);
    assert.ok(result);
    return {
      resultId: result.id,
      draftItem: {
        ref: { kind: "skill", id: result.id },
        item: { ...skill(itemName, repo, path), found_on: [...result.foundOn] },
        foundOn: result.foundOn.join(", "),
      },
    };
  };
  const calls = [];
  const load = (status) => async () => {
    calls.push(status);
    return status === "added"
      ? { status: "loaded" }
      : { status, message: status };
  };

  const first = selected(
    "a11y-audit",
    "a11y-audit",
    "github.com/example/a11y",
    "skills/a11y-audit",
  );
  assert.deepEqual(
    await completion.addSelected({
      need: "audit accessibility",
      ...first,
      load: load("added"),
    }),
    { status: "added" },
  );
  const waiting = selected(
    "mobile-first",
    "mobile-first",
    "github.com/example/mobile",
    "skills/mobile-first",
  );
  assert.deepEqual(
    await completion.addSelected({
      need: "check mobile layout",
      ...waiting,
      load: load("waiting"),
    }),
    { status: "waiting", message: "waiting" },
  );
  const entry = {
    id: "saved-web-check",
    origin: "saved",
    storedAt: "2026-01-01T00:00:00.000Z",
    name: belt.name,
    version: belt.version,
    text: JSON.stringify(belt),
  };
  assert.deepEqual(
    offerBeltUpdate(
      entry,
      belt,
      completion.added().map(({ item }) => item),
    )?.gained,
    ["a11y-audit"],
  );
  assert.deepEqual(completion.missing(), ["check mobile layout"]);

  assert.equal(completion.remove(first.draftItem.ref), true);
  assert.deepEqual(completion.missing(), [
    "audit accessibility",
    "check mobile layout",
  ]);
  const replacement = selected(
    "mobile-review",
    "accessibility-and-mobile",
    "github.com/example/mobile-review",
    "skills/mobile-review",
  );
  assert.deepEqual(
    await completion.addSelected({
      need: "audit accessibility",
      ...replacement,
      load: load("added"),
    }),
    { status: "added" },
  );
  const mobile = selected(
    "mobile-first",
    "mobile-first",
    "github.com/example/mobile",
    "skills/mobile-first",
  );
  assert.deepEqual(
    await completion.addSelected({
      need: "check mobile layout",
      ...mobile,
      load: load("added"),
    }),
    { status: "added" },
  );

  const offer = offerBeltUpdate(
    entry,
    belt,
    completion.added().map(({ item }) => item),
  );
  assert.ok(offer);
  assert.deepEqual(offer.gained, ["accessibility-and-mobile", "mobile-first"]);
  assert.deepEqual(
    offer.items.map((item) => item.name),
    ["check-links", "review-forms", "accessibility-and-mobile", "mobile-first"],
  );
  assert.equal(
    new Set(offer.items.map((item) => `${item.repo}/${item.path}`)).size,
    4,
  );
  assert.equal(offerBeltUpdate(entry, belt, []), null);
  assert.deepEqual(calls, ["added", "waiting", "added", "added"]);
});
