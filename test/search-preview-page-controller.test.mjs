import test from "node:test";
import assert from "node:assert/strict";
import { createSearchPreviewPageController } from "../packages/picker/src/search-preview-page-controller.ts";
import { buildSearchSelection } from "../packages/picker/src/search-result-selection.ts";

function makeListing({
  id,
  name,
  description = "A helpful skill",
  repo = "github.com/example-org/sample-skills",
  source = "skills.sh",
  scores = [{ label: "stars", value: 42 }],
}) {
  return {
    id,
    name,
    foundOn: [source],
    origin: { repo, path: `skills/${id}` },
    listings: [
      {
        source,
        name,
        description,
        scores,
      },
    ],
  };
}

function makeBeltMatch({
  id,
  name,
  description = "A sample belt",
  provider = "example-org",
  sources = ["public-belts"],
}) {
  return {
    candidate: {
      entry: {
        id,
        name,
        description,
        provider: provider === null ? undefined : { value: provider },
        sources: { value: sources },
      },
    },
    covers: true,
    matched: [name],
    missing: [],
  };
}

function makeSnapshot({
  text,
  listings = [],
  belts = [],
  skipped = [],
  respondingSources = 1,
  trustLabels = {},
}) {
  return buildSearchSelection({
    text,
    combined: { results: listings, skipped },
    belts:
      belts.length > 0
        ? { matches: belts, publicUnavailable: false }
        : undefined,
    respondingSources,
    trustLabels,
  });
}

function makeScore(value, level = "good") {
  return {
    score: {
      itemCount: 1,
      tokensUsed: value * 10,
      contextCapacity: 1000,
      percentUsed: value,
      rawScore: value,
      display: String(value),
      level,
    },
    estimate: false,
    personPresent: true,
  };
}

function makeDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("shows empty state initially and empty again when blank query is submitted", async () => {
  const controller = createSearchPreviewPageController({
    search: async () => {
      throw new Error("should not search blank query");
    },
    resolveItems: () => ({ ok: false, message: "unexpected" }),
    previewScore: () => makeScore(10),
  });

  const initialHtml = await controller.page();
  assert.match(
    initialHtml,
    /Enter a search term to find skills, tools and belts\./,
  );
  assert.equal(controller.currentSearchState().state, "empty");
  assert.equal(controller.hasOpenPreview(), false);

  const blankUpdate = await controller.actions.search({
    action: ["search"],
    text: ["   "],
  });
  assert.match(
    blankUpdate.main,
    /Enter a search term to find skills, tools and belts\./,
  );
  assert.equal(controller.currentSearchState().state, "empty");
});

test("shows loading state while search is pending and preserves skipped reasons on partial and offline snapshots", async () => {
  const pending = makeDeferred();
  const controller = createSearchPreviewPageController({
    search: async () => pending.promise,
    resolveItems: () => ({ ok: false, message: "unexpected" }),
    previewScore: () => makeScore(10),
  });

  const searchPromise = controller.actions.search({
    action: ["search"],
    text: ["lint"],
  });

  assert.deepEqual(controller.currentSearchState(), {
    state: "loading",
    text: "lint",
  });
  const loadingHtml = await controller.page();
  assert.match(loadingHtml, /Searching for lint/);

  const skipped = [
    {
      source: "skillsmp",
      reason: "limit-reached",
      retryAt: Date.UTC(2026, 11, 31, 1, 2, 3),
    },
    { source: "registry-b", reason: "sign-in-needed" },
  ];
  pending.resolve(
    makeSnapshot({
      text: "lint",
      listings: [makeListing({ id: "skill-1", name: "Lint helper" })],
      skipped,
      respondingSources: 1,
      trustLabels: { "skill-1": "Trusted by org" },
    }),
  );

  const partial = await searchPromise;
  assert.match(partial.main, /Partial results/);
  assert.match(
    partial.main,
    /skillsmp: Rate limit reached \(retry at 2026-12-31T01:02:03\.000Z\)/,
  );
  assert.match(partial.main, /registry-b: Sign-in needed/);
  assert.match(partial.main, /Trusted by org/);
  assert.match(partial.main, /skills\.sh: stars 42/);

  const offlineUpdate = controller.receiveSnapshot(
    makeSnapshot({
      text: "lint",
      listings: [makeListing({ id: "skill-1", name: "Saved lint helper" })],
      skipped: [{ source: "skills.sh", reason: "offline" }],
      respondingSources: 0,
    }),
  );
  assert.equal(controller.currentSearchState().state, "offline");
  assert.match(offlineUpdate.main, /Offline/);
  assert.match(offlineUpdate.main, /skills\.sh: Offline/);
  assert.match(offlineUpdate.main, /Saved lint helper/);
});

test("renders markup-like names and descriptions as plain text in search and preview", async () => {
  const nastyName = '<script>alert("xss")</script>';
  const nastyDesc = '<img src=x onerror=alert(1)> & "quotes"';
  const snapshot = makeSnapshot({
    text: "safety",
    listings: [
      makeListing({
        id: "skill-xss",
        name: nastyName,
        description: nastyDesc,
      }),
    ],
  });

  const controller = createSearchPreviewPageController({
    search: async () => snapshot,
    resolveItems: () => ({
      ok: true,
      value: {
        name: nastyName,
        description: nastyDesc,
        items: [
          {
            id: "skill-xss",
            kind: "skill",
            name: nastyName,
            description: nastyDesc,
            provider: "example-org",
            trust: "Trust not known",
            tokens: 120,
          },
        ],
      },
    }),
    previewScore: () => makeScore(15),
  });

  const searchUpdate = await controller.actions.search({
    action: ["search"],
    text: ["safety"],
  });
  assert.doesNotMatch(searchUpdate.main, /<script>/);
  assert.doesNotMatch(searchUpdate.main, /<img\b/);
  assert.match(
    searchUpdate.main,
    /&lt;script&gt;alert\(&quot;xss&quot;\)&lt;\/script&gt;/,
  );
  assert.match(
    searchUpdate.main,
    /&lt;img src=x onerror=alert\(1\)&gt; &amp; &quot;quotes&quot;/,
  );

  const previewUpdate = await controller.actions["pick-items"]({
    action: ["pick-items"],
    item: ["skill-xss"],
  });
  assert.doesNotMatch(previewUpdate.main, /<script>/);
  assert.doesNotMatch(previewUpdate.main, /<img\b/);
  assert.match(
    previewUpdate.main,
    /&lt;script&gt;alert\(&quot;xss&quot;\)&lt;\/script&gt;/,
  );
  assert.match(
    previewUpdate.main,
    /&lt;img src=x onerror=alert\(1\)&gt; &amp; &quot;quotes&quot;/,
  );
});

test("a complete belt search retains coverage and shows no missing needs", async () => {
  const controller = createSearchPreviewPageController({
    search: async (text) =>
      makeSnapshot({
        text,
        belts: [makeBeltMatch({ id: "belt-1", name: "Check links" })],
      }),
    resolveItems: () => ({ ok: false, message: "unexpected" }),
    previewScore: () => makeScore(10),
  });

  const update = await controller.actions.search({
    action: ["search"],
    text: ["Check links"],
  });
  const state = controller.currentSearchState();
  assert.equal(state.state, "results");
  assert.deepEqual(state.rows[0].beltMatch, {
    covers: true,
    matched: ["Check links"],
    missing: [],
  });
  assert.match(update.main, /View belt: Check links/);
  assert.doesNotMatch(update.main, /Does not cover:/);
});

test("distinguishes duplicate names by ID, supports belt preview, and preserves individual picks on return", async () => {
  const skipped = [{ source: "skillsmp", reason: "timeout" }];
  const snapshot = makeSnapshot({
    text: "helper",
    listings: [
      makeListing({
        id: "skill-a",
        name: "Helper",
        repo: "github.com/org-one/skills",
        source: "skills.sh",
      }),
      makeListing({
        id: "skill-b",
        name: "Helper",
        repo: "github.com/org-two/skills",
        source: "registry-two",
      }),
    ],
    belts: [makeBeltMatch({ id: "belt-1", name: "Helper belt" })],
    skipped,
  });

  const resolvedTargets = [];
  const controller = createSearchPreviewPageController({
    search: async () => snapshot,
    resolveItems: (target) => {
      resolvedTargets.push(target);
      if (target.kind === "belt") {
        return {
          ok: true,
          value: {
            name: target.row.name,
            items: [
              {
                id: "belt-skill-1",
                kind: "skill",
                name: "Included skill",
                provider: "example-org",
                trust: "Trust not known",
                tokens: 200,
              },
            ],
          },
        };
      }
      return {
        ok: true,
        value: {
          name: "Selected items",
          items: target.rows.map((row) => ({
            id: row.id,
            kind: "skill",
            name: row.name,
            provider: row.provider,
            trust: row.trust,
            tokens: 100,
          })),
        },
      };
    },
    previewScore: (req) =>
      req.target.kind === "belt"
        ? makeScore(45, "warning")
        : makeScore(18, "good"),
  });

  await controller.actions.search({ action: ["search"], text: ["helper"] });

  const pickPreview = await controller.actions["pick-items"]({
    action: ["pick-items"],
    item: ["skill-b"],
  });
  assert.equal(controller.hasOpenPreview(), true);
  assert.equal(resolvedTargets[0].kind, "items");
  assert.deepEqual(resolvedTargets[0].ids, ["skill-b"]);
  assert.match(pickPreview.main, /org-two/);
  assert.doesNotMatch(pickPreview.main, /org-one/);
  assert.match(pickPreview.main, /Good: 18/);

  const returned = await controller.actions["return-to-results"]({
    action: ["return-to-results"],
  });
  assert.equal(controller.hasOpenPreview(), false);
  assert.match(returned.main, /value="skill-b"[^>]* checked/);
  assert.doesNotMatch(returned.main, /value="skill-a"[^>]* checked/);
  assert.match(returned.main, /skillsmp: Timed out/);

  const beltPreview = await controller.actions["view-belt"]({
    action: ["view-belt"],
    belt: ["belt-1"],
  });
  assert.equal(controller.hasOpenPreview(), true);
  assert.equal(resolvedTargets[1].kind, "belt");
  assert.equal(resolvedTargets[1].id, "belt-1");
  assert.match(beltPreview.main, /Warning: 45/);

  const afterBeltReturn = await controller.actions["return-to-results"]({
    action: ["return-to-results"],
  });
  assert.match(afterBeltReturn.main, /value="skill-b"[^>]* checked/);
  assert.doesNotMatch(afterBeltReturn.main, /value="skill-a"[^>]* checked/);
  assert.match(afterBeltReturn.main, /skillsmp: Timed out/);
});

test("updates proposed score in preview, rejects stale or invalid rescore, and refuses load-items", async () => {
  const snapshot = makeSnapshot({
    text: "tools",
    listings: [
      makeListing({ id: "skill-1", name: "First" }),
      makeListing({ id: "skill-2", name: "Second" }),
    ],
  });

  let scoreCalls = 0;
  const controller = createSearchPreviewPageController({
    search: async () => snapshot,
    nextRequestId: () => `req-${++scoreCalls}`,
    resolveItems: (target) => ({
      ok: true,
      value: {
        name: "Two skills",
        items: target.rows.map((row) => ({
          id: row.id,
          kind: "skill",
          name: row.name,
          provider: row.provider,
          trust: row.trust,
          tokens: 150,
        })),
      },
    }),
    previewScore: (req) =>
      req.items.length === 2
        ? makeScore(72, "slow-down")
        : makeScore(24, "good"),
  });

  await controller.actions.search({ action: ["search"], text: ["tools"] });
  const initialPreview = await controller.actions["pick-items"]({
    action: ["pick-items"],
    item: ["skill-1", "skill-2"],
  });
  assert.match(initialPreview.main, /Slow down: 72/);
  assert.match(initialPreview.main, /name="request" value="req-1"/);

  const rescored = await controller.actions["score-items"]({
    action: ["score-items"],
    request: ["req-1"],
    item: ["skill-1"],
  });
  assert.match(rescored.main, /Good: 24/);
  assert.match(rescored.main, /name="request" value="req-2"/);

  const staleRescore = await controller.actions["score-items"]({
    action: ["score-items"],
    request: ["req-1"],
    item: ["skill-1"],
  });
  assert.match(staleRescore.main, /out of date/);
  assert.match(staleRescore.main, /Good: 24/);
  assert.equal(scoreCalls, 2);

  const emptyRescore = await controller.actions["score-items"]({
    action: ["score-items"],
    request: ["req-2"],
  });
  assert.match(emptyRescore.main, /Select at least one available item/);
  assert.equal(scoreCalls, 2);

  const refusedLoad = await controller.actions["load-items"]({
    action: ["load-items"],
    request: ["req-2"],
    item: ["skill-1"],
  });
  assert.match(refusedLoad.main, /Preview only: loading is not performed here/);
  assert.equal(controller.hasOpenPreview(), true);
});

test("handles new result snapshots while a preview is open", async () => {
  const original = makeSnapshot({
    text: "lint",
    listings: [
      makeListing({ id: "skill-1", name: "Lint one" }),
      makeListing({ id: "skill-2", name: "Lint two" }),
    ],
    skipped: [{ source: "skillsmp", reason: "timeout" }],
  });

  const controller = createSearchPreviewPageController({
    search: async () => original,
    resolveItems: (target) => ({
      ok: true,
      value: {
        name: "Lint selection",
        items: target.rows.map((row) => ({
          id: row.id,
          kind: "skill",
          name: row.name,
          provider: row.provider,
          trust: row.trust,
          tokens: 100,
        })),
      },
    }),
    previewScore: () => makeScore(30, "good"),
  });

  await controller.actions.search({ action: ["search"], text: ["lint"] });
  await controller.actions["pick-items"]({
    action: ["pick-items"],
    item: ["skill-1"],
  });
  assert.equal(controller.hasOpenPreview(), true);

  // Identity still present: preview stays open with an update notice.
  const sameIdentity = makeSnapshot({
    text: "lint",
    listings: [
      makeListing({
        id: "skill-1",
        name: "Lint one",
        scores: [{ label: "stars", value: 99 }],
      }),
      makeListing({ id: "skill-2", name: "Lint two" }),
    ],
    skipped: [{ source: "skillsmp", reason: "limit-reached" }],
  });
  const kept = controller.receiveSnapshot(sameIdentity);
  assert.equal(controller.hasOpenPreview(), true);
  assert.match(kept.main, /Results updated while this preview is open/);

  // Identity removed: preview closes and requires another choice.
  const missingIdentity = makeSnapshot({
    text: "lint",
    listings: [makeListing({ id: "skill-2", name: "Lint two" })],
    skipped: [{ source: "skillsmp", reason: "error" }],
  });
  const closed = controller.receiveSnapshot(missingIdentity);
  assert.equal(controller.hasOpenPreview(), false);
  assert.match(closed.main, /Results changed while the preview was open/);
  assert.match(closed.main, /Choose again from the updated results/);
  assert.match(closed.main, /skillsmp: Search failed/);
  assert.doesNotMatch(closed.main, /value="skill-1"/);
  assert.match(closed.main, /value="skill-2"/);
});

test("drops stale preview if a snapshot removes the identity while resolving", async () => {
  const initial = makeSnapshot({
    text: "lint",
    listings: [makeListing({ id: "skill-1", name: "Lint one" })],
  });
  const resolving = makeDeferred();

  const controller = createSearchPreviewPageController({
    search: async () => initial,
    resolveItems: async () => resolving.promise,
    previewScore: () => makeScore(20),
  });

  await controller.actions.search({ action: ["search"], text: ["lint"] });
  const selectPromise = controller.actions["pick-items"]({
    action: ["pick-items"],
    item: ["skill-1"],
  });

  controller.receiveSnapshot(
    makeSnapshot({
      text: "lint",
      listings: [makeListing({ id: "skill-2", name: "Replacement" })],
      skipped: [{ source: "skills.sh", reason: "bad-response" }],
    }),
  );

  resolving.resolve({
    ok: true,
    value: {
      name: "Lint one",
      items: [
        {
          id: "skill-1",
          kind: "skill",
          name: "Lint one",
          provider: "example-org",
          trust: "Trust not known",
          tokens: 100,
        },
      ],
    },
  });

  const result = await selectPromise;
  assert.equal(controller.hasOpenPreview(), false);
  assert.match(result.main, /Results changed while opening the preview/);
  assert.match(result.main, /Replacement/);
  assert.match(result.main, /skills\.sh: Invalid response/);
});

test("ignores an older query finishing after a newer query", async () => {
  const slow = makeDeferred();
  const fast = makeDeferred();
  const signals = [];

  const controller = createSearchPreviewPageController({
    search: async (text, signal) => {
      signals.push({ text, signal });
      return text === "slow" ? slow.promise : fast.promise;
    },
    resolveItems: () => ({ ok: false, message: "unexpected" }),
    previewScore: () => makeScore(10),
  });

  const firstQuery = controller.actions.search({
    action: ["search"],
    text: ["slow"],
  });
  const secondQuery = controller.actions.search({
    action: ["search"],
    text: ["fast"],
  });

  assert.equal(signals[0].signal.aborted, true);
  assert.equal(signals[1].signal.aborted, false);

  fast.resolve(
    makeSnapshot({
      text: "fast",
      listings: [makeListing({ id: "fast-1", name: "Fast result" })],
    }),
  );
  const fastResult = await secondQuery;
  assert.match(fastResult.main, /Fast result/);

  slow.resolve(
    makeSnapshot({
      text: "slow",
      listings: [makeListing({ id: "slow-1", name: "Slow result" })],
    }),
  );
  const slowResult = await firstQuery;
  assert.match(slowResult.main, /Fast result/);
  assert.doesNotMatch(slowResult.main, /Slow result/);
  assert.equal(controller.currentSearchState().text, "fast");
});

test("ignores an older query rejecting after a newer query succeeds", async () => {
  const slow = makeDeferred();
  const fast = makeDeferred();

  const controller = createSearchPreviewPageController({
    search: async (text) => (text === "slow" ? slow.promise : fast.promise),
    resolveItems: () => ({ ok: false, message: "unexpected" }),
    previewScore: () => makeScore(10),
  });

  const firstQuery = controller.actions.search({
    action: ["search"],
    text: ["slow"],
  });
  const secondQuery = controller.actions.search({
    action: ["search"],
    text: ["fast"],
  });

  fast.resolve(
    makeSnapshot({
      text: "fast",
      listings: [makeListing({ id: "fast-1", name: "Fast result" })],
    }),
  );
  await secondQuery;

  slow.reject(new Error("late failure"));
  const late = await firstQuery;
  assert.equal(controller.currentSearchState().state, "results");
  assert.match(late.main, /Fast result/);
  assert.doesNotMatch(late.main, /late failure/);
});

test("refuses invalid selections without calling resolver or scorer", async () => {
  let resolveCalls = 0;
  let scoreCalls = 0;
  const controller = createSearchPreviewPageController({
    search: async () =>
      makeSnapshot({
        text: "lint",
        listings: [makeListing({ id: "skill-1", name: "Lint" })],
        belts: [makeBeltMatch({ id: "belt-1", name: "Lint belt" })],
      }),
    resolveItems: () => {
      resolveCalls += 1;
      return { ok: false, message: "unexpected" };
    },
    previewScore: () => {
      scoreCalls += 1;
      return makeScore(10);
    },
  });

  const beforeSearch = await controller.actions["pick-items"]({
    action: ["pick-items"],
    item: ["skill-1"],
  });
  assert.match(beforeSearch.main, /Run a search before selecting results/);

  await controller.actions.search({ action: ["search"], text: ["lint"] });

  const unknownPick = await controller.actions["pick-items"]({
    action: ["pick-items"],
    item: ["does-not-exist"],
  });
  assert.match(unknownPick.main, /Unknown item/);

  const beltAsItem = await controller.actions["pick-items"]({
    action: ["pick-items"],
    item: ["belt-1"],
  });
  assert.match(beltAsItem.main, /Belts cannot be picked as items/);

  assert.equal(resolveCalls, 0);
  assert.equal(scoreCalls, 0);
  assert.equal(controller.hasOpenPreview(), false);
});
