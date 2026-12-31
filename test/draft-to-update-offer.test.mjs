import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { offerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";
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
    tasks: ["check links"],
    items: [
      skill("check-links", "github.com/example/web", "skills/check-links"),
      skill("review-forms", "github.com/example/web", "skills/review-forms"),
    ],
  };
  const entry = {
    id: "a".repeat(64),
    origin: "saved",
    storedAt: "2026-01-01T00:00:00.000Z",
    name: belt.name,
    version: belt.version,
    text: JSON.stringify(belt, null, 2).replaceAll("\n", "\r\n"),
  };
  const original = structuredClone(entry);
  const snapshot = await readLibrarySearchSnapshot({
    list: async () => ({ entries: [entry], unreadable: [] }),
  });
  assert.deepEqual(snapshot.unreadable, []);
  const discovery = await searchBelts({
    needs,
    local: async () => snapshot.candidates,
    publicBelts: async () => [],
  });
  assert.equal(discovery.next, "offer-partial");
  assert.equal(discovery.matches[0].candidate.entry.id, entry.id);
  assert.deepEqual(discovery.matches[0].matched, ["check links"]);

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
    localBelts: [{ id: entry.id, belt }],
    searchResults: combined,
  });
  assert.equal(completion.startBeltId, entry.id);
  const currentOffer = () =>
    offerBeltUpdate(
      entry,
      belt,
      completion.added().map(({ item }) => item),
    );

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
  assert.deepEqual(currentOffer()?.gained, ["a11y-audit"]);
  assert.deepEqual(completion.missing(), ["check mobile layout"]);

  assert.equal(completion.remove(first.draftItem.ref), true);
  assert.deepEqual(completion.missing(), [
    "audit accessibility",
    "check mobile layout",
  ]);
  assert.equal(currentOffer(), null);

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

  assert.deepEqual(completion.missing(), []);
  const offer = currentOffer();
  assert.ok(offer);
  assert.equal(offer.entry.id, completion.startBeltId);
  assert.deepEqual(offer.entry, original);
  assert.deepEqual(offer.gained, ["accessibility-and-mobile", "mobile-first"]);
  assert.deepEqual(offer.items, [
    ...JSON.parse(original.text).items,
    replacement.draftItem.item,
    mobile.draftItem.item,
  ]);
  assert.deepEqual(calls, ["added", "waiting", "added", "added"]);
});
