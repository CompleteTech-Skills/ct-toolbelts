import assert from "node:assert/strict";
import test from "node:test";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { startPartialBeltCompletion } from "../packages/core/src/partial-belt-completion.ts";

const makeBeltEntry = (id, name, tasks) => ({
  id,
  kind: { value: "belt", basis: "manifest" },
  name,
  description: `Belt for ${name}`,
  useCases: { value: tasks, basis: "manifest" },
  origin: { repo: "github.com/example/belts", path: `belts/${name}.yaml` },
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

const makeToolDraft = (id, server, name, need) => ({
  ref: { kind: "tool", id },
  need,
  item: {
    kind: "tool",
    server,
    tools: [{ name, fingerprint: `sha256:${"a".repeat(64)}` }],
  },
  foundOn: "skills.sh, skillsmp",
});

test("partial belt retries independent needs through waiting and refusal outcomes", async () => {
  const needs = [
    "check links",
    "audit accessibility",
    "check mobile layout",
    "test forms",
  ];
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
  assert.deepEqual(discovery.matches[0].missing, [
    "audit accessibility",
    "check mobile layout",
    "test forms",
  ]);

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
          makeListing(
            "skills.sh",
            "mobile-check",
            "github.com/example/mobile",
            "skills/mobile-check",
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
            "forms-test",
            "github.com/example/forms",
            "skills/forms-test",
          ),
        ],
        more: false,
      },
    ],
    skipped: [
      {
        source: "offline-source",
        reason: "offline",
        message: "synthetic offline result",
      },
    ],
  });
  assert.equal(searchResults.results.length, 3);

  const completion = startPartialBeltCompletion({
    needs,
    discovery,
    localBelts: new Map([
      [
        "saved:web-check",
        {
          format_version: 1,
          name: "web-check",
          version: "1.0.0",
          items: [],
        },
      ],
    ]),
    searchResults,
  });
  const originalOffer = structuredClone(completion.offer);
  const hits = new Map(searchResults.results.map((hit) => [hit.name, hit]));
  const drafts = {
    a11y: makeToolDraft("srv/a11y", "srv", "a11y", "audit accessibility"),
    mobile: makeToolDraft("srv/mobile", "srv", "mobile", "check mobile layout"),
    forms: makeToolDraft("srv/forms", "srv", "forms", "test forms"),
  };
  const calls = [];
  const loadWith = (status, message) => async () => {
    calls.push(status);
    return status === "loaded" ? { status } : { status, message };
  };
  const assertState = (missing, added) => {
    assert.deepEqual(completion.missing(), missing);
    assert.deepEqual(completion.offer, originalOffer);
    assert.deepEqual(
      completion.added(),
      added.map(({ ref, item }) => ({ ref, item })),
    );
  };

  assert.deepEqual(originalOffer.missing, [
    "audit accessibility",
    "check mobile layout",
    "test forms",
  ]);
  assertState(originalOffer.missing, []);

  assert.deepEqual(
    await completion.addSelected({
      need: "audit accessibility",
      resultId: hits.get("a11y-audit").id,
      draftItem: drafts.a11y,
      load: loadWith("loaded"),
    }),
    { status: "added" },
  );
  assertState(["check mobile layout", "test forms"], [drafts.a11y]);

  assert.deepEqual(
    await completion.addSelected({
      need: "check mobile layout",
      resultId: hits.get("mobile-check").id,
      draftItem: drafts.mobile,
      load: loadWith("waiting", "approval pending"),
    }),
    { status: "waiting", message: "approval pending" },
  );
  assertState(["check mobile layout", "test forms"], [drafts.a11y]);

  assert.deepEqual(
    await completion.addSelected({
      need: "test forms",
      resultId: hits.get("forms-test").id,
      draftItem: drafts.forms,
      load: loadWith("refused", "load refused"),
    }),
    { status: "refused", message: "load refused" },
  );
  assertState(["check mobile layout", "test forms"], [drafts.a11y]);

  // Explicit later selections complete gaps in reverse order.
  assert.deepEqual(
    await completion.addSelected({
      need: "test forms",
      resultId: hits.get("forms-test").id,
      draftItem: drafts.forms,
      load: loadWith("loaded"),
    }),
    { status: "added" },
  );
  assertState(["check mobile layout"], [drafts.a11y, drafts.forms]);

  assert.deepEqual(
    await completion.addSelected({
      need: "check mobile layout",
      resultId: hits.get("mobile-check").id,
      draftItem: drafts.mobile,
      load: loadWith("loaded"),
    }),
    { status: "added" },
  );
  assertState([], [drafts.a11y, drafts.forms, drafts.mobile]);
  assert.deepEqual(calls, ["loaded", "waiting", "refused", "loaded", "loaded"]);

  assert.equal(completion.remove(drafts.forms.ref), true);
  assertState(["test forms"], [drafts.a11y, drafts.mobile]);
});
