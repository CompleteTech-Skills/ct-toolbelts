import assert from "node:assert/strict";
import test from "node:test";
import { createSearchPreviewPageController } from "../packages/picker/src/search-preview-page-controller.ts";
import { buildSearchSelection } from "../packages/picker/src/search-result-selection.ts";

function makeBeltMatch({
  id,
  name,
  description = "A sample mixed belt",
  provider = "example-org",
  sources = ["public-belts"],
}) {
  return {
    candidate: {
      entry: {
        id,
        name,
        description,
        provider: { value: provider },
        sources: { value: sources },
      },
    },
    covers: true,
    matched: [name],
    missing: [],
  };
}

function makeSnapshot({ text, belts }) {
  return buildSearchSelection({
    text,
    combined: { results: [], skipped: [] },
    belts: { matches: belts, publicUnavailable: false },
    respondingSources: 1,
    trustLabels: {},
  });
}

function makeScore({
  value,
  level,
  estimate = false,
  personPresent = true,
  usageBasis,
  contextBasis,
  usageEstimate,
  contextEstimate,
  contextCapacity = 1000,
}) {
  return {
    score: {
      itemCount: 1,
      tokensUsed: value === null ? 0 : value * 10,
      contextCapacity,
      percentUsed: value,
      rawScore: value,
      display: value === null ? "unknown" : String(value),
      level,
    },
    estimate,
    personPresent,
    ...(usageBasis === undefined ? {} : { usageBasis }),
    ...(contextBasis === undefined ? {} : { contextBasis }),
    ...(usageEstimate === undefined ? {} : { usageEstimate }),
    ...(contextEstimate === undefined ? {} : { contextEstimate }),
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

function makeMixedBeltItems() {
  return [
    {
      id: "skill-audit",
      kind: "skill",
      name: "Audit checks",
      provider: "example-org",
      trust: "Trust not known",
      tokens: 200,
    },
    {
      id: "tool-format-a",
      kind: "tool",
      name: "format",
      description: "First formatter",
      provider: "org-one",
      trust: "Trust not known",
      tokens: 300,
    },
    {
      id: "tool-format-b",
      kind: "tool",
      name: "format",
      description: "Second formatter",
      provider: "org-two",
      trust: "Trust not known",
      tokens: 450,
    },
  ];
}

test("mixed belt with two tools sharing a name compares previous and revised previews by ID", async () => {
  const snapshot = makeSnapshot({
    text: "audit",
    belts: [makeBeltMatch({ id: "belt-mixed", name: "Audit belt" })],
  });

  const scoreRequests = [];
  let seq = 0;
  const controller = createSearchPreviewPageController({
    search: async () => snapshot,
    nextRequestId: () => `req-${++seq}`,
    resolveItems: () => ({
      ok: true,
      value: {
        name: "Audit belt",
        items: makeMixedBeltItems(),
      },
    }),
    previewScore: (req) => {
      scoreRequests.push(req.items.map((item) => item.id));
      const ids = req.items.map((item) => item.id);
      if (ids.length === 3) {
        return makeScore({ value: 78, level: "strong-warning" });
      }
      if (ids.includes("tool-format-b") && !ids.includes("tool-format-a")) {
        return makeScore({ value: 42, level: "warning" });
      }
      return makeScore({ value: 18, level: "good" });
    },
  });

  await controller.actions.search({ action: ["search"], text: ["audit"] });
  const initial = await controller.actions["view-belt"]({
    action: ["view-belt"],
    belt: ["belt-mixed"],
  });

  assert.equal(controller.hasOpenPreview(), true);
  assert.doesNotMatch(initial.main, /Preview score comparison/);
  assert.doesNotMatch(initial.main, /Previous preview load score/);
  assert.match(initial.main, /Strong warning: 78/);
  assert.match(initial.main, /value="tool-format-a"/);
  assert.match(initial.main, /value="tool-format-b"/);

  const rescored = await controller.actions["score-items"]({
    action: ["score-items"],
    request: ["req-1"],
    item: ["skill-audit", "tool-format-b"],
  });

  assert.deepEqual(scoreRequests, [
    ["skill-audit", "tool-format-a", "tool-format-b"],
    ["skill-audit", "tool-format-b"],
  ]);
  assert.match(rescored.main, /aria-label="Preview score comparison"/);
  assert.match(
    rescored.main,
    /Previous preview load score is 78 \(Strong warning\)\./,
  );
  assert.match(rescored.main, /Revised preview load score is 42 \(Warning\)\./);
  assert.doesNotMatch(rescored.main, /Current load score/);
  assert.match(
    rescored.main,
    /Confirmation changed from click confirmation required to no confirmation required\./,
  );
  assert.match(rescored.main, /Results may suffer with this much loaded\./);
  assert.match(rescored.main, /name="request" value="req-2"/);

  const loadRefused = await controller.actions["load-items"]({
    action: ["load-items"],
    request: ["req-2"],
    item: ["skill-audit", "tool-format-b"],
  });
  assert.match(
    loadRefused.main,
    /Preview only: loading is not performed here\./,
  );
  assert.match(
    loadRefused.main,
    /Previous preview load score is 78 \(Strong warning\)\./,
  );
});

test("shows confirmation requirement changes and preserves estimate labels across rescores", async () => {
  const snapshot = makeSnapshot({
    text: "audit",
    belts: [makeBeltMatch({ id: "belt-est", name: "Estimate belt" })],
  });

  let call = 0;
  let seq = 0;
  const controller = createSearchPreviewPageController({
    search: async () => snapshot,
    nextRequestId: () => `req-${++seq}`,
    resolveItems: () => ({
      ok: true,
      value: {
        name: "Estimate belt",
        items: makeMixedBeltItems(),
      },
    }),
    previewScore: () => {
      call += 1;
      if (call === 1) {
        return makeScore({
          value: 20,
          level: "good",
          estimate: true,
          usageEstimate: true,
          contextBasis: "user-setting",
          personPresent: true,
        });
      }
      if (call === 2) {
        return makeScore({
          value: 76,
          level: "strong-warning",
          estimate: true,
          usageEstimate: true,
          contextBasis: "free-space",
          contextEstimate: false,
          personPresent: true,
        });
      }
      return makeScore({
        value: 76,
        level: "strong-warning",
        estimate: false,
        personPresent: false,
      });
    },
  });

  await controller.actions.search({ action: ["search"], text: ["audit"] });
  await controller.actions["view-belt"]({
    action: ["view-belt"],
    belt: ["belt-est"],
  });

  const toClick = await controller.actions["score-items"]({
    action: ["score-items"],
    request: ["req-1"],
    item: ["skill-audit", "tool-format-a"],
  });
  assert.match(
    toClick.main,
    /Previous preview load score is 20 \(Good\)\.<\/strong> Estimate: item sizes are estimated and context size uses your setting\./,
  );
  assert.match(
    toClick.main,
    /Revised preview load score is 76 \(Strong warning\)\.<\/strong> Estimate: item sizes are estimated\./,
  );
  assert.match(
    toClick.main,
    /Confirmation changed from no confirmation required to click confirmation required\./,
  );
  assert.match(toClick.main, /Confirm with a click before loading\./);

  const toWaiting = await controller.actions["score-items"]({
    action: ["score-items"],
    request: ["req-2"],
    item: ["skill-audit", "tool-format-b"],
  });
  assert.match(
    toWaiting.main,
    /Previous preview load score is 76 \(Strong warning\)\.<\/strong> Estimate: item sizes are estimated\./,
  );
  assert.match(
    toWaiting.main,
    /Revised preview load score is 76 \(Strong warning\)\./,
  );
  assert.match(
    toWaiting.main,
    /Confirmation changed from click confirmation required to waiting for a person to confirm\./,
  );
  assert.match(
    toWaiting.main,
    /Waiting for a person to confirm before loading, or request fewer items\./,
  );
  assert.doesNotMatch(toWaiting.main, /Confirm with a click before loading\./);
});

test("rejects an empty subset without changing the last successful comparison", async () => {
  const snapshot = makeSnapshot({
    text: "audit",
    belts: [makeBeltMatch({ id: "belt-empty", name: "Audit belt" })],
  });

  let scoreCalls = 0;
  let seq = 0;
  const controller = createSearchPreviewPageController({
    search: async () => snapshot,
    nextRequestId: () => `req-${++seq}`,
    resolveItems: () => ({
      ok: true,
      value: {
        name: "Audit belt",
        items: makeMixedBeltItems(),
      },
    }),
    previewScore: () => {
      scoreCalls += 1;
      return scoreCalls === 1
        ? makeScore({ value: 50, level: "slow-down" })
        : makeScore({ value: 25, level: "warning" });
    },
  });

  await controller.actions.search({ action: ["search"], text: ["audit"] });
  await controller.actions["view-belt"]({
    action: ["view-belt"],
    belt: ["belt-empty"],
  });
  await controller.actions["score-items"]({
    action: ["score-items"],
    request: ["req-1"],
    item: ["skill-audit"],
  });

  const emptySubset = await controller.actions["score-items"]({
    action: ["score-items"],
    request: ["req-2"],
  });
  assert.equal(scoreCalls, 2);
  assert.match(emptySubset.main, /Select at least one available item/);
  assert.match(
    emptySubset.main,
    /Previous preview load score is 50 \(Slow down\)\./,
  );
  assert.match(
    emptySubset.main,
    /Revised preview load score is 25 \(Warning\)\./,
  );
  assert.match(emptySubset.main, /name="request" value="req-2"/);
});

test("keeps the last successful score on calculation failure and compares against it on retry", async () => {
  const snapshot = makeSnapshot({
    text: "audit",
    belts: [makeBeltMatch({ id: "belt-retry", name: "Retry belt" })],
  });

  let call = 0;
  let seq = 0;
  const controller = createSearchPreviewPageController({
    search: async () => snapshot,
    nextRequestId: () => `req-${++seq}`,
    resolveItems: () => ({
      ok: true,
      value: {
        name: "Retry belt",
        items: makeMixedBeltItems(),
      },
    }),
    previewScore: () => {
      call += 1;
      if (call === 1) {
        return makeScore({ value: 30, level: "warning" });
      }
      if (call === 2) {
        throw new Error("temporary scoring outage");
      }
      return makeScore({ value: 12, level: "good" });
    },
  });

  await controller.actions.search({ action: ["search"], text: ["audit"] });
  await controller.actions["view-belt"]({
    action: ["view-belt"],
    belt: ["belt-retry"],
  });

  const failed = await controller.actions["score-items"]({
    action: ["score-items"],
    request: ["req-1"],
    item: ["skill-audit", "tool-format-a"],
  });
  assert.match(failed.main, /Could not update load score preview\./);
  assert.match(failed.main, /Warning: 30/);
  assert.doesNotMatch(failed.main, /Preview score comparison/);
  assert.match(failed.main, /name="request" value="req-1"/);

  const retried = await controller.actions["score-items"]({
    action: ["score-items"],
    request: ["req-1"],
    item: ["skill-audit"],
  });
  assert.doesNotMatch(retried.main, /Could not update load score preview\./);
  assert.match(retried.main, /Previous preview load score is 30 \(Warning\)\./);
  assert.match(retried.main, /Revised preview load score is 12 \(Good\)\./);
  assert.match(retried.main, /name="request" value="req-3"/);
});

test("clears comparison on return, ignores a late response, and starts fresh on reopen", async () => {
  const snapshot = makeSnapshot({
    text: "audit",
    belts: [makeBeltMatch({ id: "belt-late", name: "Late belt" })],
  });

  const delayed = makeDeferred();
  let call = 0;
  let seq = 0;
  const controller = createSearchPreviewPageController({
    search: async () => snapshot,
    nextRequestId: () => `req-${++seq}`,
    resolveItems: () => ({
      ok: true,
      value: {
        name: "Late belt",
        items: makeMixedBeltItems(),
      },
    }),
    previewScore: () => {
      call += 1;
      if (call === 1) {
        return makeScore({ value: 28, level: "warning" });
      }
      if (call === 2) {
        return delayed.promise;
      }
      return makeScore({ value: 19, level: "good" });
    },
  });

  await controller.actions.search({ action: ["search"], text: ["audit"] });
  await controller.actions["view-belt"]({
    action: ["view-belt"],
    belt: ["belt-late"],
  });

  const pendingRescore = controller.actions["score-items"]({
    action: ["score-items"],
    request: ["req-1"],
    item: ["skill-audit"],
  });

  const returned = await controller.actions["return-to-results"]({
    action: ["return-to-results"],
  });
  assert.equal(controller.hasOpenPreview(), false);
  assert.doesNotMatch(returned.main, /Preview score comparison/);
  assert.doesNotMatch(returned.main, /Previous preview load score/);

  delayed.resolve(makeScore({ value: 85, level: "strong-warning" }));
  const afterLate = await pendingRescore;
  assert.equal(controller.hasOpenPreview(), false);
  assert.doesNotMatch(afterLate.main, /Preview score comparison/);
  assert.doesNotMatch(afterLate.main, /Strong warning/);
  assert.match(afterLate.main, /Late belt/);

  const reopened = await controller.actions["view-belt"]({
    action: ["view-belt"],
    belt: ["belt-late"],
  });
  assert.equal(controller.hasOpenPreview(), true);
  assert.match(reopened.main, /Good: 19/);
  assert.doesNotMatch(reopened.main, /Preview score comparison/);
  assert.doesNotMatch(reopened.main, /Previous preview load score/);
  assert.doesNotMatch(reopened.main, /Warning: 28/);
});
