import assert from "node:assert/strict";
import test from "node:test";
import {
  renderNodes,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { searchWithProgress } from "../packages/picker/src/search-progress-selection.ts";
import { searchSkippedSourceReturn } from "../packages/picker/src/search-skipped-source-return.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fakeTimers() {
  let callback;
  return {
    startTimer(fn) {
      callback = fn;
      return () => {
        callback = undefined;
      };
    },
    fire() {
      callback?.();
    },
  };
}

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function rowFromResult(item, source) {
  return {
    id: item.id,
    kind: "skill",
    name: item.name,
    description: item.description,
    provider: item.provider,
    sources: [source],
    trust: "Trust not known",
    scores: [{ source, label: "match", value: item.score }],
  };
}

function checkedIds(html) {
  return [...html.matchAll(/<input\b[^>]*>/g)]
    .filter(
      ([tag]) =>
        /\btype="checkbox"/.test(tag) &&
        /\bname="item"/.test(tag) &&
        /\bchecked/.test(tag),
    )
    .map(([tag]) => tag.match(/\bvalue="([^"]+)"/)?.[1])
    .filter((id) => id !== undefined);
}

function checkboxIds(html) {
  return [...html.matchAll(/<input\b[^>]*>/g)]
    .filter(
      ([tag]) => /\btype="checkbox"/.test(tag) && /\bname="item"/.test(tag),
    )
    .map(([tag]) => tag.match(/\bvalue="([^"]+)"/)?.[1])
    .filter((id) => id !== undefined);
}

function createControlledRun({
  text,
  sources,
  selectedIds = [],
  startTimer,
  timeLimitMs = 100,
}) {
  const updates = [];
  const foundBySource = new Map();
  const wrappedSources = sources.map((source) => ({
    source: source.source,
    async search(input, signal) {
      const answer = await source.search(input, signal);
      if (answer && answer.ok === true && Array.isArray(answer.results)) {
        foundBySource.set(source.source, {
          source: source.source,
          results: [...answer.results],
          more: answer.more ?? false,
        });
      }
      return answer;
    },
  }));

  const done = searchWithProgress({
    text,
    input: text,
    timeLimitMs,
    sources: wrappedSources,
    selectedIds,
    rowFromResult,
    ...(startTimer === undefined ? {} : { startTimer }),
    onUpdate(snapshot) {
      updates.push(snapshot);
    },
  }).then((final) => ({
    updates,
    final,
    completed: {
      query: text,
      requestedSources: sources.map(({ source }) => source),
      outcome: {
        found: [...foundBySource.values()],
        skipped: final.skipped.map((entry) => ({ ...entry })),
      },
    },
  }));

  return { updates, done };
}

const QUERY = "release audit";

const ORIGINAL_ITEM = {
  id: "skill:orig-release-audit",
  name: "Release audit",
  description: "Checks release notes and tags before publishing.",
  provider: "healthy-org",
  score: 9,
};

const FALLING_ITEM = {
  id: "skill:falling-checklist",
  name: "Checklist helper",
  description: "Runs a pre-release checklist.",
  provider: "falling-org",
  score: 7,
};

const NAMESAKE_ITEM = {
  id: "skill:namesake-release-audit",
  name: "Release audit",
  description: "Different skill sharing the same title.",
  provider: "recovered-org",
  score: 10,
};

test("keeps selection on the original row when a skipped site returns with a namesake first and another site fails", async () => {
  const previousRun = createControlledRun({
    text: QUERY,
    selectedIds: [ORIGINAL_ITEM.id],
    sources: [
      {
        source: "site-healthy",
        search: async () => ({ ok: true, results: [ORIGINAL_ITEM] }),
      },
      {
        source: "site-falling",
        search: async () => ({ ok: true, results: [FALLING_ITEM] }),
      },
      {
        source: "site-skipped",
        search: async () => ({
          ok: false,
          kind: "offline",
          message: "raw offline text should be normalized",
        }),
      },
    ],
  });
  const previous = await previousRun.done;
  assert.deepEqual(
    previous.final.rows.map(({ id }) => id),
    [ORIGINAL_ITEM.id, FALLING_ITEM.id],
  );
  assert.deepEqual(checkedIds(renderNodes(previous.final.view.body)), [
    ORIGINAL_ITEM.id,
  ]);
  assert.deepEqual(previous.final.skipped, [
    {
      source: "site-skipped",
      reason: "offline",
      message: "Source is offline.",
    },
  ]);
  assert.deepEqual(previous.final.unresolvedSelectionIds, []);
  assert.equal(previous.final.exhaustive, false);

  const recoveredGate = deferred();
  const fallingGate = deferred();
  const healthyGate = deferred();
  const replay = createControlledRun({
    text: QUERY,
    selectedIds: [ORIGINAL_ITEM.id],
    sources: [
      { source: "site-healthy", search: () => healthyGate.promise },
      { source: "site-falling", search: () => fallingGate.promise },
      { source: "site-skipped", search: () => recoveredGate.promise },
    ],
  });

  // 1. Recovered site supplies a namesake first.
  recoveredGate.resolve({ ok: true, results: [NAMESAKE_ITEM] });
  await flush();
  assert.equal(replay.updates.length, 1);
  const afterReturn = replay.updates[0];
  assert.deepEqual(
    afterReturn.rows.map(({ id, sources }) => ({ id, sources })),
    [{ id: NAMESAKE_ITEM.id, sources: ["site-skipped"] }],
  );
  assert.deepEqual(afterReturn.pendingSources, [
    "site-healthy",
    "site-falling",
  ]);
  assert.deepEqual(afterReturn.skipped, []);
  assert.deepEqual(afterReturn.selectedIds, [ORIGINAL_ITEM.id]);
  assert.deepEqual(afterReturn.unresolvedSelectionIds, []);
  const afterReturnHtml = renderNodes(afterReturn.view.body);
  assert.deepEqual(checkboxIds(afterReturnHtml), [NAMESAKE_ITEM.id]);
  assert.deepEqual(checkedIds(afterReturnHtml), []);
  assert.doesNotMatch(afterReturnHtml, /no longer available/);
  assert.doesNotMatch(afterReturnHtml, /could not be checked/);

  // 2. Previously healthy site becomes unavailable.
  fallingGate.resolve({
    ok: false,
    kind: "limit-reached",
    message: "raw limit text should be normalized",
    retryAt: 5000,
  });
  await flush();
  assert.equal(replay.updates.length, 2);
  const afterFailure = replay.updates[1];
  assert.deepEqual(
    afterFailure.rows.map(({ id, sources }) => ({ id, sources })),
    [{ id: NAMESAKE_ITEM.id, sources: ["site-skipped"] }],
  );
  assert.deepEqual(afterFailure.pendingSources, ["site-healthy"]);
  assert.deepEqual(afterFailure.skipped, [
    {
      source: "site-falling",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 5000,
    },
  ]);
  assert.deepEqual(afterFailure.selectedIds, [ORIGINAL_ITEM.id]);
  assert.deepEqual(afterFailure.unresolvedSelectionIds, []);
  const afterFailureHtml = renderNodes(afterFailure.view.body);
  assert.deepEqual(checkedIds(afterFailureHtml), []);
  assert.match(afterFailureHtml, /site-falling: Rate limit reached/);
  assert.doesNotMatch(afterFailureHtml, /could not be checked/);

  // 3. Original site finishes late with the selected row.
  healthyGate.resolve({ ok: true, results: [ORIGINAL_ITEM] });
  const current = await replay.done;
  assert.equal(current.final.pendingSources.length, 0);
  assert.equal(current.final.exhaustive, false);
  assert.deepEqual(
    current.final.rows.map(({ id, name, sources }) => ({ id, name, sources })),
    [
      {
        id: NAMESAKE_ITEM.id,
        name: "Release audit",
        sources: ["site-skipped"],
      },
      {
        id: ORIGINAL_ITEM.id,
        name: "Release audit",
        sources: ["site-healthy"],
      },
    ],
  );
  assert.deepEqual(current.final.selectedIds, [ORIGINAL_ITEM.id]);
  assert.deepEqual(current.final.unresolvedSelectionIds, []);
  assert.deepEqual(current.final.skipped, [
    {
      source: "site-falling",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 5000,
    },
  ]);
  const finalHtml = renderNodes(current.final.view.body);
  assert.deepEqual(checkboxIds(finalHtml), [
    NAMESAKE_ITEM.id,
    ORIGINAL_ITEM.id,
  ]);
  assert.deepEqual(checkedIds(finalHtml), [ORIGINAL_ITEM.id]);
  assert.match(finalHtml, /Partial results/);
  assert.match(finalHtml, /site-falling: Rate limit reached/);

  assert.deepEqual(
    searchSkippedSourceReturn(previous.completed, current.completed),
    {
      queryChanged: false,
      contributingMatches: [{ source: "site-skipped", count: 1 }],
      answeredWithoutMatches: [],
      continuingFailures: [],
      removedSources: [],
      newlySkippedSources: [
        {
          source: "site-falling",
          reason: "limit-reached",
          message: "Source rate limit reached.",
          retryAt: 5000,
        },
      ],
    },
  );
});

test("keeps selection unchecked without claiming a recovered match when the skipped site returns an empty response", async () => {
  const previous = await createControlledRun({
    text: QUERY,
    selectedIds: [ORIGINAL_ITEM.id],
    sources: [
      {
        source: "site-healthy",
        search: async () => ({ ok: true, results: [ORIGINAL_ITEM] }),
      },
      {
        source: "site-falling",
        search: async () => ({ ok: true, results: [FALLING_ITEM] }),
      },
      {
        source: "site-skipped",
        search: async () => ({
          ok: false,
          kind: "offline",
          message: "raw offline detail",
        }),
      },
    ],
  }).done;

  const recoveredGate = deferred();
  const fallingGate = deferred();
  const healthyGate = deferred();
  const replay = createControlledRun({
    text: QUERY,
    selectedIds: [ORIGINAL_ITEM.id],
    sources: [
      { source: "site-healthy", search: () => healthyGate.promise },
      { source: "site-falling", search: () => fallingGate.promise },
      { source: "site-skipped", search: () => recoveredGate.promise },
    ],
  });

  // Recovered site responds with a successful empty list.
  recoveredGate.resolve({ ok: true, results: [] });
  await flush();
  assert.equal(replay.updates.length, 1);
  const afterEmpty = replay.updates[0];
  assert.equal(afterEmpty.respondingSources, 1);
  assert.deepEqual(afterEmpty.rows, []);
  assert.deepEqual(afterEmpty.skipped, []);
  assert.deepEqual(afterEmpty.pendingSources, ["site-healthy", "site-falling"]);
  assert.deepEqual(afterEmpty.unresolvedSelectionIds, []);
  assert.deepEqual(checkedIds(renderNodes(afterEmpty.view.body)), []);

  // Second site fails with sign-in needed.
  fallingGate.resolve({
    ok: false,
    kind: "sign-in-needed",
    message: "raw sign-in detail",
  });
  await flush();
  assert.equal(replay.updates.length, 2);
  const afterFailure = replay.updates[1];
  assert.equal(afterFailure.respondingSources, 1);
  assert.deepEqual(afterFailure.rows, []);
  assert.deepEqual(afterFailure.skipped, [
    {
      source: "site-falling",
      reason: "sign-in-needed",
      message: "Source requires sign-in.",
    },
  ]);
  assert.deepEqual(afterFailure.pendingSources, ["site-healthy"]);
  assert.deepEqual(afterFailure.unresolvedSelectionIds, []);

  // Original site finishes late with the selected row.
  healthyGate.resolve({ ok: true, results: [ORIGINAL_ITEM] });
  const current = await replay.done;
  assert.deepEqual(
    current.final.rows.map(({ id, sources }) => ({ id, sources })),
    [{ id: ORIGINAL_ITEM.id, sources: ["site-healthy"] }],
  );
  assert.deepEqual(checkedIds(renderNodes(current.final.view.body)), [
    ORIGINAL_ITEM.id,
  ]);
  assert.deepEqual(current.final.unresolvedSelectionIds, []);
  assert.equal(current.final.exhaustive, false);
  assert.deepEqual(current.final.skipped, [
    {
      source: "site-falling",
      reason: "sign-in-needed",
      message: "Source requires sign-in.",
    },
  ]);

  assert.deepEqual(
    searchSkippedSourceReturn(previous.completed, current.completed),
    {
      queryChanged: false,
      contributingMatches: [],
      answeredWithoutMatches: ["site-skipped"],
      continuingFailures: [],
      removedSources: [],
      newlySkippedSources: [
        {
          source: "site-falling",
          reason: "sign-in-needed",
          message: "Source requires sign-in.",
        },
      ],
    },
  );
});

test("reports continuing offline failure instead of a recovered match when the skipped site stays offline", async () => {
  const previousTimers = fakeTimers();
  const previousRun = createControlledRun({
    text: QUERY,
    selectedIds: [ORIGINAL_ITEM.id],
    startTimer: previousTimers.startTimer,
    sources: [
      {
        source: "site-healthy",
        search: async () => ({ ok: true, results: [ORIGINAL_ITEM] }),
      },
      {
        source: "site-falling",
        search: async () => ({ ok: true, results: [FALLING_ITEM] }),
      },
      {
        source: "site-skipped",
        search: (_, signal) =>
          new Promise((_, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), {
              once: true,
            });
          }),
      },
    ],
  });
  await flush();
  previousTimers.fire();
  const previous = await previousRun.done;
  assert.deepEqual(previous.final.skipped, [
    {
      source: "site-skipped",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);

  const replayTimers = fakeTimers();
  const skippedGate = deferred();
  const healthyGate = deferred();
  const replay = createControlledRun({
    text: QUERY,
    selectedIds: [ORIGINAL_ITEM.id],
    startTimer: replayTimers.startTimer,
    sources: [
      { source: "site-healthy", search: () => healthyGate.promise },
      {
        source: "site-falling",
        search: (_, signal) =>
          new Promise((_, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), {
              once: true,
            });
          }),
      },
      { source: "site-skipped", search: () => skippedGate.promise },
    ],
  });

  // Previously timed-out site answers offline.
  skippedGate.resolve({
    ok: false,
    kind: "offline",
    message: "raw offline detail",
  });
  await flush();
  assert.equal(replay.updates.length, 1);
  const afterOffline = replay.updates[0];
  assert.equal(afterOffline.respondingSources, 0);
  assert.deepEqual(afterOffline.rows, []);
  assert.deepEqual(afterOffline.skipped, [
    {
      source: "site-skipped",
      reason: "offline",
      message: "Source is offline.",
    },
  ]);
  assert.deepEqual(afterOffline.pendingSources, [
    "site-healthy",
    "site-falling",
  ]);
  assert.deepEqual(afterOffline.unresolvedSelectionIds, []);
  assert.deepEqual(checkedIds(renderNodes(afterOffline.view.body)), []);

  // Original site responds before the other site times out.
  healthyGate.resolve({ ok: true, results: [ORIGINAL_ITEM] });
  await flush();
  assert.equal(replay.updates.length, 2);
  const afterHealthy = replay.updates[1];
  assert.deepEqual(
    afterHealthy.rows.map(({ id, sources }) => ({ id, sources })),
    [{ id: ORIGINAL_ITEM.id, sources: ["site-healthy"] }],
  );
  assert.deepEqual(checkedIds(renderNodes(afterHealthy.view.body)), [
    ORIGINAL_ITEM.id,
  ]);
  assert.deepEqual(afterHealthy.pendingSources, ["site-falling"]);
  assert.deepEqual(afterHealthy.unresolvedSelectionIds, []);

  // Previously healthy site times out.
  replayTimers.fire();
  const current = await replay.done;
  assert.deepEqual(
    current.final.rows.map(({ id, sources }) => ({ id, sources })),
    [{ id: ORIGINAL_ITEM.id, sources: ["site-healthy"] }],
  );
  assert.deepEqual(checkedIds(renderNodes(current.final.view.body)), [
    ORIGINAL_ITEM.id,
  ]);
  assert.deepEqual(current.final.unresolvedSelectionIds, []);
  assert.equal(current.final.exhaustive, false);
  assert.deepEqual(current.final.skipped, [
    {
      source: "site-skipped",
      reason: "offline",
      message: "Source is offline.",
    },
    {
      source: "site-falling",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);

  assert.deepEqual(
    searchSkippedSourceReturn(previous.completed, current.completed),
    {
      queryChanged: false,
      contributingMatches: [],
      answeredWithoutMatches: [],
      continuingFailures: [
        {
          source: "site-skipped",
          reason: "offline",
          message: "Source is offline.",
        },
      ],
      removedSources: [],
      newlySkippedSources: [
        {
          source: "site-falling",
          reason: "timeout",
          message: "Source search timed out.",
        },
      ],
    },
  );
});

test("reports unresolved selection IDs only when the replay finishes exhaustively without the selected row", async () => {
  const recoveredGate = deferred();
  const healthyGate = deferred();

  // First: non-exhaustive replay where original site returns empty and another site is skipped.
  const partialReplay = createControlledRun({
    text: QUERY,
    selectedIds: [ORIGINAL_ITEM.id],
    sources: [
      { source: "site-healthy", search: () => healthyGate.promise },
      {
        source: "site-falling",
        search: async () => ({
          ok: false,
          kind: "offline",
          message: "raw offline detail",
        }),
      },
      { source: "site-skipped", search: () => recoveredGate.promise },
    ],
  });
  recoveredGate.resolve({ ok: true, results: [NAMESAKE_ITEM] });
  await flush();
  healthyGate.resolve({ ok: true, results: [] });
  const partialResult = await partialReplay.done;
  assert.equal(partialResult.final.exhaustive, false);
  assert.deepEqual(partialResult.final.unresolvedSelectionIds, []);
  assert.deepEqual(checkedIds(renderNodes(partialResult.final.view.body)), []);
  assert.match(
    renderUpdate(partialResult.final.view).main,
    /1 selected item could not be checked because these sources were skipped: site-falling/,
  );

  // Second: exhaustive replay where every source succeeds without the original item.
  const exhaustiveResult = await createControlledRun({
    text: QUERY,
    selectedIds: [ORIGINAL_ITEM.id],
    sources: [
      {
        source: "site-healthy",
        search: async () => ({ ok: true, results: [] }),
      },
      {
        source: "site-skipped",
        search: async () => ({ ok: true, results: [NAMESAKE_ITEM] }),
      },
    ],
  }).done;
  assert.equal(exhaustiveResult.final.exhaustive, true);
  assert.deepEqual(exhaustiveResult.final.unresolvedSelectionIds, [
    ORIGINAL_ITEM.id,
  ]);
  assert.deepEqual(
    checkedIds(renderNodes(exhaustiveResult.final.view.body)),
    [],
  );
  assert.match(
    renderUpdate(exhaustiveResult.final.view).main,
    /Selected items no longer available: skill:orig-release-audit/,
  );
});
