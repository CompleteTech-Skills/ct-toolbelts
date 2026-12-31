import test from "node:test";
import assert from "node:assert/strict";
import {
  renderNodes,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { findRetained } from "../packages/picker/src/retained-items.ts";
import { createRetainedProgressController } from "../packages/picker/src/retained-progress-refresh.ts";
import { matchRetainedSearchRows } from "../packages/picker/src/retained-search-badges.ts";
import { searchWithProgress } from "../packages/picker/src/search-progress-selection.ts";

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

function makeRow(overrides = {}) {
  return {
    id: "res-1",
    kind: "skill",
    name: "Lint helper",
    provider: "example",
    sources: ["skills.sh"],
    trust: "Trust not known",
    scores: [{ source: "skills.sh", label: "match", value: 8 }],
    ...overrides,
  };
}

function makeObservation(overrides = {}) {
  return {
    id: '["skill","Lint helper"]',
    kind: "skill",
    name: "Lint helper",
    tokens: 900,
    loaded: false,
    inContext: true,
    ...overrides,
  };
}

function countOccurrences(text, needle) {
  return text.split(needle).length - 1;
}

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

test("marks a matching result arriving late and does not repeat unchanged retained announcements", async () => {
  const fast = deferred();
  const late = deferred();
  const extra = deferred();
  const updates = [];

  const retained = makeObservation({
    id: '["skill","Lint helper"]',
    kind: "skill",
    name: "Lint helper",
    tokens: 900,
  });

  const controller = createRetainedProgressController({
    text: "lint",
    input: "lint",
    timeLimitMs: 1000,
    selectedIds: ["res-unrelated", "res-retained"],
    observations: [retained],
    resultToUsageIds: new Map([["res-retained", retained.id]]),
    newSession: { supported: true },
    rowFromResult: (item, source) => makeRow({ ...item, sources: [source] }),
    sources: [
      { source: "fast", search: () => fast.promise },
      { source: "late", search: () => late.promise },
      { source: "extra", search: () => extra.promise },
    ],
    onUpdate: (snapshot) => updates.push(snapshot),
  });

  const running = controller.start();

  // First source returns only an unrelated result.
  fast.resolve({
    ok: true,
    results: [makeRow({ id: "res-unrelated", name: "Format helper" })],
  });
  await flush();

  const afterFast = updates.at(-1);
  assert.equal(afterFast.matched.length, 0);
  assert.equal(afterFast.retainedItems.length, 0);
  assert.equal(afterFast.retainedAnnouncement, null);
  assert.deepEqual(afterFast.pendingSources, ["late", "extra"]);
  assert.deepEqual(afterFast.selectedIds, ["res-unrelated", "res-retained"]);

  const fastHtml = renderNodes(afterFast.view.body);
  assert.doesNotMatch(fastHtml, /result-retained-/);
  assert.doesNotMatch(fastHtml, /Start a new session/);
  assert.doesNotMatch(fastHtml, /Still in the conversation/);
  assert.match(fastHtml, /id="result-item-0"[^>]*checked/);

  // Second source delivers the matching retained result late.
  late.resolve({
    ok: true,
    results: [makeRow({ id: "res-retained", name: "Lint helper" })],
  });
  await flush();

  const afterLate = updates.at(-1);
  assert.deepEqual(
    afterLate.matched.map((badge) => badge.resultId),
    ["res-retained"],
  );
  assert.deepEqual(afterLate.selectedIds, ["res-unrelated", "res-retained"]);
  assert.deepEqual(afterLate.pendingSources, ["extra"]);
  assert.match(
    afterLate.retainedAnnouncement ?? "",
    /Still in the conversation: skill Lint helper\./,
  );
  assert.match(
    afterLate.view.announcement ?? "",
    /Still in the conversation: skill Lint helper\./,
  );

  const lateHtml = renderNodes(afterLate.view.body);
  assert.match(lateHtml, /id="result-retained-1"/);
  function descriptionIds(html) {
    const checkbox = html.match(/<input\b[^>]*\bid="result-item-1"[^>]*>/)?.[0];
    assert.ok(checkbox);
    return (
      checkbox
        .match(/aria-describedby="([^"]+)"/)?.[1]
        .trim()
        .split(/\s+/) ?? []
    );
  }
  const descriptions = descriptionIds(lateHtml);
  const badgeId = "result-retained-1";
  assert.equal(descriptions.filter((id) => id === badgeId).length, 1);
  assert.equal(countOccurrences(lateHtml, 'value="new-session"'), 1);
  assert.equal(countOccurrences(lateHtml, "Start a new session"), 1);
  assert.match(lateHtml, /id="result-item-0"[^>]*checked/);
  assert.match(lateHtml, /id="result-item-1"[^>]*checked/);

  // Third source adds another unrelated result; retained list must NOT repeat.
  extra.resolve({
    ok: true,
    results: [makeRow({ id: "res-other", name: "Check links" })],
  });
  const finalSnapshot = await running;

  assert.equal(finalSnapshot.matched.length, 1);
  assert.equal(finalSnapshot.retainedAnnouncement, null);
  assert.doesNotMatch(
    finalSnapshot.view.announcement ?? "",
    /Still in the conversation/,
  );
  assert.doesNotMatch(finalSnapshot.view.announcement ?? "", /Lint helper/);
  assert.deepEqual(finalSnapshot.selectedIds, [
    "res-unrelated",
    "res-retained",
  ]);
  const finalHtml = renderNodes(finalSnapshot.view.body);
  assert.match(finalHtml, /id="result-retained-1"/);
  assert.equal(countOccurrences(finalHtml, 'value="new-session"'), 1);

  const reloaded = controller.updateObservations([
    { ...retained, loaded: true },
  ]);
  assert.deepEqual(
    descriptions.filter((id) => id !== badgeId),
    descriptionIds(renderNodes(reloaded.view.body)),
  );
});

test("does not mark an unrelated same-name result, mismatched kind, or belt row", async () => {
  const retainedSkill = makeObservation({
    id: '["skill","Lint helper"]',
    kind: "skill",
    name: "Lint helper",
    tokens: 600,
  });

  const controller = createRetainedProgressController({
    text: "lint",
    input: "lint",
    timeLimitMs: 1000,
    observations: [retainedSkill],
    resultToUsageIds: new Map([
      ["res-retained", retainedSkill.id],
      ["res-tool-mismatch", retainedSkill.id],
      ["res-belt", retainedSkill.id],
    ]),
    newSession: { supported: true },
    rowFromResult: (item, source) => makeRow({ ...item, sources: [source] }),
    sources: [
      {
        source: "catalog",
        search: async () => ({
          ok: true,
          results: [
            makeRow({ id: "res-retained", kind: "skill", name: "Lint helper" }),
            makeRow({
              id: "res-same-name",
              kind: "skill",
              name: "Lint helper",
              provider: "other-org",
            }),
            makeRow({
              id: "res-tool-mismatch",
              kind: "tool",
              name: "Lint helper",
            }),
            makeRow({ id: "res-belt", kind: "belt", name: "Lint helper" }),
          ],
        }),
      },
    ],
  });

  const snapshot = await controller.start();
  assert.deepEqual(
    snapshot.matched.map((badge) => badge.resultId),
    ["res-retained"],
  );

  const html = renderNodes(snapshot.view.body);
  assert.match(html, /id="result-retained-0"/);
  assert.doesNotMatch(html, /id="result-retained-1"/);
  assert.doesNotMatch(html, /id="result-retained-2"/);
  assert.doesNotMatch(html, /id="result-retained-3"/);
  assert.match(html, /other-org/);
  assert.equal(countOccurrences(html, 'value="new-session"'), 1);
});

test("clears badge and session offer immediately when the last retained item reloads before a timeout", async () => {
  const fast = deferred();
  const slow = deferred();
  const hanging = deferred();
  const timers = fakeTimers();
  const updates = [];

  const retained = makeObservation({
    id: '["skill","Lint helper"]',
    kind: "skill",
    name: "Lint helper",
    tokens: 1200,
    loaded: false,
    inContext: true,
  });

  const controller = createRetainedProgressController({
    text: "lint",
    input: "lint",
    timeLimitMs: 5000,
    startTimer: timers.startTimer,
    selectedIds: ["res-retained"],
    observations: [retained],
    resultToUsageIds: new Map([["res-retained", retained.id]]),
    newSession: { supported: true },
    rowFromResult: (item, source) => makeRow({ ...item, sources: [source] }),
    sources: [
      { source: "fast", search: () => fast.promise },
      { source: "slow", search: () => slow.promise },
      { source: "hanging", search: () => hanging.promise },
    ],
    onUpdate: (snapshot) => updates.push(snapshot),
  });

  const running = controller.start();

  fast.resolve({
    ok: true,
    results: [makeRow({ id: "res-retained", name: "Lint helper" })],
  });
  await flush();

  const beforeReload = updates.at(-1);
  assert.equal(beforeReload.matched.length, 1);
  assert.deepEqual(beforeReload.pendingSources, ["slow", "hanging"]);
  assert.match(renderNodes(beforeReload.view.body), /id="result-retained-0"/);
  assert.match(renderNodes(beforeReload.view.body), /Start a new session/);

  // Reload the retained item while both slow and hanging are still pending.
  const afterReload = controller.updateObservations([
    { ...retained, loaded: true, inContext: true },
  ]);

  assert.equal(afterReload.matched.length, 0);
  assert.equal(afterReload.retainedItems.length, 0);
  assert.deepEqual(afterReload.pendingSources, ["slow", "hanging"]);
  assert.deepEqual(afterReload.selectedIds, ["res-retained"]);
  assert.equal(
    afterReload.retainedAnnouncement,
    "No unloaded items remain in context.",
  );
  assert.match(
    afterReload.view.announcement ?? "",
    /No unloaded items remain in context\./,
  );

  const reloadedHtml = renderNodes(afterReload.view.body);
  assert.doesNotMatch(reloadedHtml, /result-retained-/);
  assert.doesNotMatch(reloadedHtml, /Still in the conversation/);
  assert.doesNotMatch(reloadedHtml, /Start a new session/);
  assert.match(reloadedHtml, /id="result-item-0"[^>]*checked/);

  // Now the slow source resolves and the hanging source times out.
  slow.resolve({
    ok: true,
    results: [makeRow({ id: "res-extra", name: "Extra helper" })],
  });
  await flush();
  timers.fire();
  const finalSnapshot = await running;

  assert.equal(finalSnapshot.matched.length, 0);
  assert.equal(finalSnapshot.retainedAnnouncement, null);
  assert.doesNotMatch(
    finalSnapshot.view.announcement ?? "",
    /No unloaded items remain in context/,
  );
  assert.deepEqual(
    finalSnapshot.skipped.map((entry) => entry.source),
    ["hanging"],
  );
  assert.deepEqual(finalSnapshot.selectedIds, ["res-retained"]);
  assert.doesNotMatch(
    renderNodes(finalSnapshot.view.body),
    /Start a new session/,
  );
});

test("updates offer to guidance when starting a new session becomes unsupported without resetting selections", async () => {
  const fast = deferred();
  const late = deferred();
  const updates = [];

  const retained = makeObservation({
    id: '["tool","lint-server","check"]',
    kind: "tool",
    name: "check",
    tokens: 500,
  });

  const controller = createRetainedProgressController({
    text: "check",
    input: "check",
    timeLimitMs: 1000,
    selectedIds: ["res-check"],
    observations: [retained],
    resultToUsageIds: new Map([["res-check", retained.id]]),
    newSession: { supported: true },
    rowFromResult: (item, source) => makeRow({ ...item, sources: [source] }),
    sources: [
      { source: "fast", search: () => fast.promise },
      { source: "late", search: () => late.promise },
    ],
    onUpdate: (snapshot) => updates.push(snapshot),
  });

  const running = controller.start();

  fast.resolve({
    ok: true,
    results: [makeRow({ id: "res-check", kind: "tool", name: "check" })],
  });
  await flush();

  const initialHtml = renderNodes(updates.at(-1).view.body);
  assert.equal(countOccurrences(initialHtml, 'value="new-session"'), 1);

  const unsupportedReason = "Host does not support starting a new session.";
  const afterUnsupported = controller.updateNewSession({
    supported: false,
    reason: unsupportedReason,
  });

  assert.equal(afterUnsupported.matched.length, 1);
  assert.deepEqual(afterUnsupported.selectedIds, ["res-check"]);
  assert.deepEqual(afterUnsupported.pendingSources, ["late"]);
  assert.match(
    afterUnsupported.retainedAnnouncement ?? "",
    /Host does not support starting a new session\./,
  );
  assert.match(
    afterUnsupported.retainedAnnouncement ?? "",
    /Start a new session in your agent\./,
  );

  const unsupportedHtml = renderNodes(afterUnsupported.view.body);
  assert.equal(countOccurrences(unsupportedHtml, 'value="new-session"'), 0);
  assert.match(unsupportedHtml, /Host does not support starting a new session/);
  assert.match(unsupportedHtml, /Start a new session in your agent\./);
  assert.match(unsupportedHtml, /id="result-retained-0"/);
  assert.match(unsupportedHtml, /id="result-item-0"[^>]*checked/);

  // Another unrelated source arriving does not repeat the unchanged list or guidance.
  late.resolve({
    ok: true,
    results: [makeRow({ id: "res-other", kind: "tool", name: "format" })],
  });
  const finalSnapshot = await running;

  assert.equal(finalSnapshot.retainedAnnouncement, null);
  assert.doesNotMatch(
    finalSnapshot.view.announcement ?? "",
    /Host does not support starting a new session/,
  );
  assert.deepEqual(finalSnapshot.selectedIds, ["res-check"]);
});

test("re-announces when a second retained item arrives and keeps independent selection changes", async () => {
  const first = deferred();
  const second = deferred();
  const third = deferred();
  const updates = [];

  const skillAlpha = makeObservation({
    id: '["skill","alpha"]',
    kind: "skill",
    name: "alpha",
    tokens: 800,
  });
  const toolBeta = makeObservation({
    id: '["tool","srv","beta"]',
    kind: "tool",
    name: "beta",
    tokens: 400,
  });

  const controller = createRetainedProgressController({
    text: "alpha",
    input: "alpha",
    timeLimitMs: 1000,
    selectedIds: ["res-alpha"],
    observations: [skillAlpha, toolBeta],
    resultToUsageIds: new Map([
      ["res-alpha", skillAlpha.id],
      ["res-beta", toolBeta.id],
    ]),
    newSession: { supported: true },
    rowFromResult: (item, source) => makeRow({ ...item, sources: [source] }),
    sources: [
      { source: "first", search: () => first.promise },
      { source: "second", search: () => second.promise },
      { source: "third", search: () => third.promise },
    ],
    onUpdate: (snapshot) => updates.push(snapshot),
  });

  const running = controller.start();

  first.resolve({
    ok: true,
    results: [makeRow({ id: "res-alpha", kind: "skill", name: "alpha" })],
  });
  await flush();
  assert.match(
    updates.at(-1).retainedAnnouncement ?? "",
    /Still in the conversation: skill alpha\./,
  );

  // User changes checkbox selection independently while search is still running.
  const afterSelect = controller.setSelectedIds(["res-alpha", "res-beta"]);
  assert.deepEqual(afterSelect.selectedIds, ["res-alpha", "res-beta"]);
  assert.equal(afterSelect.retainedAnnouncement, null);

  second.resolve({
    ok: true,
    results: [makeRow({ id: "res-beta", kind: "tool", name: "beta" })],
  });
  await flush();
  const afterSecond = updates.at(-1);
  assert.deepEqual(afterSecond.selectedIds, ["res-alpha", "res-beta"]);
  assert.match(
    afterSecond.retainedAnnouncement ?? "",
    /Still in the conversation: skill alpha, tool beta\./,
  );

  third.resolve({
    ok: true,
    results: [makeRow({ id: "res-gamma", kind: "skill", name: "gamma" })],
  });
  const finalSnapshot = await running;
  assert.equal(finalSnapshot.retainedAnnouncement, null);
  assert.deepEqual(finalSnapshot.selectedIds, ["res-alpha", "res-beta"]);
});

test("rejects conflicting retained sources and never starts a session", () => {
  assert.throws(
    () =>
      createRetainedProgressController({
        text: "lint",
        input: "lint",
        timeLimitMs: 1000,
        observations: [makeObservation()],
        retainedSnapshot: { staying: [] },
        resultToUsageIds: new Map(),
        newSession: { supported: true },
        rowFromResult: (item, source) =>
          makeRow({ ...item, sources: [source] }),
        sources: [],
      }),
    TypeError,
  );

  const controller = createRetainedProgressController({
    text: "lint",
    input: "lint",
    timeLimitMs: 1000,
    resultToUsageIds: new Map(),
    newSession: { supported: true },
    rowFromResult: (item, source) => makeRow({ ...item, sources: [source] }),
    sources: [],
  });
  assert.equal("startNewSession" in controller, false);
});

function searchOptions(overrides = {}) {
  return {
    text: "lint",
    input: "lint",
    timeLimitMs: 1000,
    observations: [makeObservation()],
    resultToUsageIds: { "res-1": makeObservation().id },
    newSession: { supported: true },
    rowFromResult: (row) => row,
    sources: [
      {
        source: "catalog",
        search: async () => ({ ok: true, results: [makeRow()] }),
      },
    ],
    ...overrides,
  };
}

test("record mappings match the badge helper for non-enumerable own and inherited IDs", async () => {
  const item = makeObservation({ id: "a" });
  const rows = [makeRow({ id: "ra" }), makeRow({ id: "inherited" })];
  const mapping = Object.create({ inherited: "a" });
  Object.defineProperty(mapping, "ra", { value: "a", writable: true });
  const retainedSnapshot = { staying: findRetained([item]) };
  const expected = matchRetainedSearchRows(rows, retainedSnapshot, mapping);
  assert.deepEqual(
    expected.map(({ resultId }) => resultId),
    ["ra"],
  );

  const controller = createRetainedProgressController(
    searchOptions({
      observations: [item],
      resultToUsageIds: mapping,
      sources: [
        {
          source: "catalog",
          search: async () => ({ ok: true, results: rows }),
        },
      ],
    }),
  );
  mapping.ra = "changed";
  const snapshot = await controller.start();
  assert.deepEqual(snapshot.matched, expected);
  assert.match(snapshot.retainedAnnouncement, /skill Lint helper/);
  const html = renderNodes(snapshot.view.body);
  assert.match(html, /id="result-retained-0"/);
  assert.doesNotMatch(html, /id="result-retained-1"/);
  assert.match(html, /value="new-session"/);
});

test("losing the last match clears the offer without declaring the whole session clear", async () => {
  const other = makeObservation({ id: "other", name: "Format helper" });
  const controller = createRetainedProgressController(
    searchOptions({ observations: [makeObservation(), other] }),
  );
  const initial = await controller.start();
  assert.equal(initial.matched.length, 1);
  assert.match(renderNodes(initial.view.body), /value="new-session"/);

  const noMatch = controller.updateObservations([
    makeObservation({ loaded: true }),
    other,
  ]);
  assert.deepEqual(noMatch.matched, []);
  assert.deepEqual(noMatch.retainedItems, []);
  assert.doesNotMatch(
    renderNodes(noMatch.view.body),
    /result-retained-|value="new-session"/,
  );
  assert.equal(
    noMatch.retainedAnnouncement,
    "No current results match unloaded items still in context.",
  );
  assert.ok(noMatch.view.announcement.includes(noMatch.retainedAnnouncement));
  assert.doesNotMatch(noMatch.view.announcement, /No unloaded items remain/);
  assert.equal(
    controller.updateObservations([other]).retainedAnnouncement,
    null,
  );

  const gone = [
    makeObservation({ loaded: true }),
    { ...other, inContext: false },
  ];
  const cleared = controller.updateObservations(gone);
  assert.equal(
    cleared.retainedAnnouncement,
    "No unloaded items remain in context.",
  );
  assert.ok(cleared.view.announcement.includes(cleared.retainedAnnouncement));
  assert.equal(controller.updateObservations(gone).retainedAnnouncement, null);
});

test("missing evidence removes the offer but only a matching observation confirms clearance", async () => {
  for (const omit of [
    (controller) => controller.updateObservations([]),
    (controller) =>
      controller.updateObservations([
        makeObservation({ kind: "tool", loaded: true }),
      ]),
    (controller) =>
      controller.updateObservations([
        makeObservation({ id: "other", inContext: false }),
      ]),
    (controller) => controller.updateRetainedSnapshot({ staying: [] }),
  ]) {
    const controller = createRetainedProgressController(searchOptions());
    assert.equal((await controller.start()).matched.length, 1);
    const missing = omit(controller);
    assert.deepEqual(missing.matched, []);
    assert.doesNotMatch(
      renderNodes(missing.view.body),
      /result-retained-|value="new-session"/,
    );
    assert.match(missing.retainedAnnouncement, /unknown/i);
    assert.ok(missing.view.announcement.includes(missing.retainedAnnouncement));
    assert.doesNotMatch(missing.view.announcement, /No unloaded items remain/);
    assert.equal(omit(controller).retainedAnnouncement, null);
    assert.equal(
      controller.setSelectedIds(["res-1"]).retainedAnnouncement,
      null,
    );

    const reloaded = [makeObservation({ loaded: true })];
    assert.equal(
      controller.updateObservations(reloaded).retainedAnnouncement,
      "No unloaded items remain in context.",
    );
    assert.equal(controller.updateObservations([]).retainedAnnouncement, null);
  }
});

test("clearance waits for evidence about an omitted unmatched tool across updates", async () => {
  const tool = makeObservation({ id: "other", kind: "tool", name: "Format" });
  const controller = createRetainedProgressController(
    searchOptions({ observations: [makeObservation(), tool] }),
  );
  await controller.start();
  assert.equal(
    controller.updateObservations([makeObservation()]).retainedAnnouncement,
    null,
  );
  const partial = controller.updateObservations([
    makeObservation({ loaded: true }),
  ]);
  assert.match(partial.retainedAnnouncement, /unknown/i);
  const gone = controller.updateObservations([
    { ...tool, definitionInContext: false },
  ]);
  assert.equal(
    gone.retainedAnnouncement,
    "No unloaded items remain in context.",
  );
});

for (const olderFirst of [true, false]) {
  test(`only the latest search publishes progress when the ${olderFirst ? "older" : "newer"} search finishes first`, async () => {
    const older = deferred();
    const newer = deferred();
    const searches = [older, newer];
    const updates = [];
    const controller = createRetainedProgressController(
      searchOptions({
        sources: [
          { source: "catalog", search: () => searches.shift().promise },
        ],
        onUpdate: (snapshot) => updates.push(snapshot),
      }),
    );
    const first = controller.start();
    const second = controller.start();

    const finishOlder = async () => {
      const before = controller.snapshot();
      const count = updates.length;
      older.resolve({ ok: true, results: [makeRow()] });
      assert.deepEqual(await first, before);
      assert.equal(updates.length, count);
      assert.deepEqual(controller.snapshot(), before);
    };
    if (olderFirst) await finishOlder();
    newer.resolve({ ok: true, results: [] });
    const final = await second;
    if (!olderFirst) await finishOlder();

    assert.equal(updates.length, 1);
    assert.deepEqual(final.rows, []);
    assert.equal(final.retainedAnnouncement, null);
    assert.deepEqual(controller.snapshot(), final);
    assert.doesNotMatch(
      renderNodes(final.view.body),
      /result-retained-|value="new-session"/,
    );
  });
}

test("a superseded start cannot consume the latest announcement without a listener", async () => {
  const older = deferred();
  const newer = deferred();
  const searches = [older, newer];
  const controller = createRetainedProgressController(
    searchOptions({
      sources: [
        {
          source: "catalog",
          search: async () => ({ ok: true, results: [makeRow()] }),
        },
        { source: "slow", search: () => searches.shift().promise },
      ],
    }),
  );
  const first = controller.start();
  const second = controller.start();
  await flush();
  assert.equal(controller.snapshot().matched.length, 1);
  older.resolve({ ok: true, results: [] });
  const stale = await first;
  newer.resolve({ ok: true, results: [] });
  const current = await second;
  assert.equal(stale.retainedAnnouncement, null);
  assert.deepEqual(stale.pendingSources, ["slow"]);
  assert.match(current.retainedAnnouncement, /skill Lint helper/);
});

test("restarting clears earlier progress and defers selection warnings while sources are pending", async () => {
  const next = deferred();
  const answers = [
    Promise.resolve({ ok: true, results: [makeRow()] }),
    next.promise,
  ];
  const controller = createRetainedProgressController(
    searchOptions({
      sources: [{ source: "catalog", search: () => answers.shift() }],
    }),
  );
  assert.equal((await controller.start()).matched.length, 1);
  const running = controller.start();
  const pending = controller.setSelectedIds(["missing"]);
  next.resolve({ ok: true, results: [] });
  const final = await running;
  assert.deepEqual(pending.pendingSources, ["catalog"]);
  assert.deepEqual(pending.matched, []);
  assert.deepEqual(pending.unresolvedSelectionIds, []);
  assert.deepEqual(final.unresolvedSelectionIds, ["missing"]);
});

test("start delivers the retained announcement exactly once with or without a listener", async () => {
  for (const listen of [true, false]) {
    const updates = [];
    const controller = createRetainedProgressController(
      searchOptions(
        listen ? { onUpdate: (snapshot) => updates.push(snapshot) } : {},
      ),
    );
    const final = await controller.start();
    assert.equal(final.matched.length, 1);
    assert.equal(updates.length, listen ? 1 : 0);
    const delivered = [...updates, final];
    assert.match(
      delivered[0].retainedAnnouncement,
      /Still in the conversation: skill Lint helper\./,
    );
    assert.ok(
      delivered[0].view.announcement.includes(
        delivered[0].retainedAnnouncement,
      ),
    );
    if (listen) {
      assert.equal(final.retainedAnnouncement, null);
      assert.doesNotMatch(final.view.announcement, /Still in the conversation/);
    }
    assert.equal(
      controller.setSelectedIds(["res-1"]).retainedAnnouncement,
      null,
    );
  }
});

test("checks current selections only after every source and page is exhausted", async () => {
  const last = deferred();
  const updates = [];
  const controller = createRetainedProgressController(
    searchOptions({
      sources: [
        {
          source: "first",
          search: async () => ({ ok: true, results: [makeRow()] }),
        },
        { source: "last", search: () => last.promise },
      ],
      onUpdate: (snapshot) => updates.push(snapshot),
    }),
  );
  const running = controller.start();
  await flush();
  const pending = controller.setSelectedIds(["res-1", "missing", "missing"]);
  assert.equal(pending.rows.length, 1);
  assert.deepEqual(pending.pendingSources, ["last"]);
  assert.deepEqual(pending.unresolvedSelectionIds, []);
  assert.doesNotMatch(pending.view.announcement, /no longer available/);

  last.resolve({ ok: true, results: [] });
  const final = await running;
  for (const snapshot of [updates.at(-1), final]) {
    assert.deepEqual(snapshot.selectedIds, ["res-1", "missing"]);
    assert.deepEqual(snapshot.unresolvedSelectionIds, ["missing"]);
    assert.match(
      renderNodes(snapshot.view.body),
      /Selected items no longer available: missing/,
    );
    assert.match(
      snapshot.view.announcement,
      /1 selected item no longer available/,
    );
  }
  const changed = controller.setSelectedIds(["new", "res-1", "another"]);
  assert.deepEqual(changed.unresolvedSelectionIds, ["new", "another"]);
  const cleared = controller.setSelectedIds(["res-1"]);
  assert.deepEqual(cleared.unresolvedSelectionIds, []);
  assert.doesNotMatch(cleared.view.announcement, /no longer available/);
});

test("skipped sources and unfinished pages defer warnings for newly selected IDs", async () => {
  for (const answer of [
    { ok: false, kind: "offline", message: "offline" },
    { ok: true, results: [makeRow()], more: true },
  ]) {
    const last = deferred();
    const controller = createRetainedProgressController(
      searchOptions({
        sources: [
          { source: "partial", search: async () => answer },
          { source: "last", search: () => last.promise },
        ],
      }),
    );
    const running = controller.start();
    await flush();
    const pending = controller.setSelectedIds(["res-1", "missing"]);
    assert.deepEqual(pending.pendingSources, ["last"]);
    assert.deepEqual(pending.unresolvedSelectionIds, []);
    if (answer.ok) {
      assert.equal(pending.matched.length, 1);
      assert.match(pending.retainedAnnouncement, /skill Lint helper/);
    }
    last.resolve({ ok: true, results: [makeRow()] });
    const final = await running;
    assert.deepEqual(final.unresolvedSelectionIds, []);
    assert.doesNotMatch(renderNodes(final.view.body), /no longer available/);
    assert.doesNotMatch(final.view.announcement, /no longer available/);
    if (!answer.ok)
      assert.match(
        final.view.announcement,
        /could not be checked because sources were skipped: partial/,
      );
  }
});

test("rejected retained snapshots leave the previous view and selections usable", async () => {
  const updates = [];
  const controller = createRetainedProgressController(
    searchOptions({ onUpdate: (snapshot) => updates.push(snapshot) }),
  );
  await controller.start();
  const item = makeObservation();
  for (const staying of [
    [{ ...item, tokens: -1 }],
    [{ ...item, tokens: NaN }],
    [{ ...item, tokens: Infinity }],
    [item, { ...item, name: "Duplicate" }],
  ]) {
    const before = controller.snapshot();
    const count = updates.length;
    assert.throws(
      () => controller.updateRetainedSnapshot({ staying }),
      RangeError,
    );
    assert.equal(updates.length, count);
    assert.deepEqual(controller.snapshot(), before);
    const selected = controller.setSelectedIds(["res-1"]);
    assert.equal(selected.retainedAnnouncement, null);
    assert.match(
      renderNodes(selected.view.body),
      /id="result-item-0"[^>]*checked/,
    );
    controller.setSelectedIds([]);
  }
});

test("validates retained snapshots at creation and keeps its own copy on update", async () => {
  const item = makeObservation();
  assert.throws(
    () =>
      createRetainedProgressController(
        searchOptions({
          observations: undefined,
          retainedSnapshot: { staying: [item, item] },
        }),
      ),
    RangeError,
  );

  const controller = createRetainedProgressController(searchOptions());
  await controller.start();
  const replacement = { ...item, tokens: 0 };
  controller.updateRetainedSnapshot({ staying: [replacement] });
  replacement.tokens = -1;
  assert.equal(controller.snapshot().retainedItems[0].tokens, 0);
});

test("same-name tools announce the result that retained its badge, once per usage ID", async () => {
  const a = makeObservation({ id: "a", kind: "tool", name: "lint" });
  const b = { ...a, id: "b" };
  const tool = (id, provider) =>
    makeRow({ id, kind: "tool", name: "lint", provider });
  const controller = createRetainedProgressController(
    searchOptions({
      observations: [a],
      resultToUsageIds: { first: "a", alias: "a", second: "b" },
      sources: [
        {
          source: "catalog",
          search: async () => ({
            ok: true,
            results: [
              tool("first", "alpha"),
              tool("alias", "alpha"),
              tool("second", "beta"),
            ],
          }),
        },
      ],
    }),
  );
  const initial = await controller.start();
  assert.deepEqual(
    initial.matched.map((badge) => badge.index),
    [0, 1],
  );
  assert.match(initial.view.announcement, /tool lint \(result 1\)/);
  assert.equal(countOccurrences(initial.retainedAnnouncement, "tool lint"), 1);

  const swapped = controller.updateObservations([{ ...a, loaded: true }, b]);
  assert.deepEqual(
    swapped.matched.map((badge) => badge.index),
    [2],
  );
  assert.match(swapped.view.announcement, /tool lint \(result 3\)/);
  assert.doesNotMatch(swapped.view.announcement, /result 1\)/);
  assert.notEqual(initial.view.announcement, swapped.view.announcement);

  const both = controller.updateObservations([a, b]);
  assert.equal(countOccurrences(both.retainedAnnouncement, "tool lint"), 2);
  assert.match(both.retainedAnnouncement, /result 1.*result 3/);
  assert.equal(
    controller.updateObservations([b, a]).retainedAnnouncement,
    null,
  );
});

test("a late namesake changes the spoken label even when the provider is unknown", async () => {
  const updates = [];
  const controller = createRetainedProgressController(
    searchOptions({
      sources: ["res-1", "res-2", "res-3"].map((id) => ({
        source: id,
        search: async () => ({
          ok: true,
          results: [makeRow({ id, provider: null })],
        }),
      })),
      onUpdate: (snapshot) => updates.push(snapshot),
    }),
  );
  await controller.start();
  assert.match(updates[0].retainedAnnouncement, /skill Lint helper\./);
  assert.match(
    updates[1].retainedAnnouncement,
    /skill Lint helper \(result 1\)/,
  );
  assert.equal(updates[2].retainedAnnouncement, null);
});

for (const [label, first, heading, announcement] of [
  [
    "mixed failures",
    { ok: false, kind: "limit-reached", message: "limit" },
    "All sources failed",
    "All sources failed. ",
  ],
  [
    "offline only",
    { ok: false, kind: "offline", message: "offline" },
    "Offline",
    "Offline. ",
  ],
  ["empty success", { ok: true, results: [] }, "Partial results", ""],
]) {
  test(`progress distinguishes ${label} after the last source and preserves unchecked picks`, async () => {
    for (const retained of [true, false]) {
      const updates = [];
      const options = searchOptions({
        selectedIds: ["missing"],
        sources: [
          { source: "first", search: async () => first },
          {
            source: "last",
            search: async () => ({
              ok: false,
              kind: "offline",
              message: "offline",
            }),
          },
        ],
        onUpdate: (snapshot) => updates.push(snapshot),
      });
      const controller = retained
        ? createRetainedProgressController(options)
        : undefined;
      const final = await (controller
        ? controller.start()
        : searchWithProgress(options));
      assert.deepEqual(updates[0].pendingSources, ["last"]);
      assert.match(updates[0].view.announcement, /still searching/);
      assert.doesNotMatch(
        updates[0].view.announcement,
        /All sources failed|Offline\.|could not be checked/,
      );
      for (const snapshot of [updates.at(-1), final]) {
        const html = renderNodes(snapshot.view.body);
        assert.ok(html.includes(`<h2>${heading}</h2>`), label);
        assert.equal(
          html.includes("No results from the sources that responded."),
          first.ok,
        );
        assert.equal(html.includes("Partial results"), first.ok);
        assert.ok(
          snapshot.view.announcement.startsWith(announcement + "0 results, "),
        );
        assert.deepEqual(snapshot.unresolvedSelectionIds, []);
        const skipped = first.ok ? "last" : "first, last";
        assert.ok(
          html.includes(
            "1 selected item could not be checked because these sources were skipped: " +
              skipped,
          ),
        );
        assert.ok(
          snapshot.view.announcement.includes(
            "1 selected item could not be checked because sources were skipped: " +
              skipped,
          ),
        );
      }
      if (controller) {
        const cleared = controller.setSelectedIds([]);
        assert.doesNotMatch(cleared.view.announcement, /could not be checked/);
        assert.doesNotMatch(
          renderNodes(cleared.view.body),
          /could not be checked/,
        );
        assert.match(
          controller.setSelectedIds(["a", "b"]).view.announcement,
          /2 selected items could not be checked/,
        );
      }
    }
  });
}

test("editing a superseded result cannot change the current badge, offer or selection", async () => {
  const older = deferred();
  const searches = [
    older.promise,
    Promise.resolve({ ok: true, results: [makeRow()] }),
  ];
  const controller = createRetainedProgressController(
    searchOptions({
      selectedIds: ["res-1"],
      sources: [{ source: "catalog", search: () => searches.shift() }],
    }),
  );
  const first = controller.start();
  const current = await controller.start();
  older.resolve({ ok: true, results: [] });
  const stale = await first;
  stale.rows[0].id = "formatted";
  stale.rows[0].sources.push("edited");
  stale.rows[0].scores[0].value = 0;
  stale.rows.length = 0;
  const selected = controller.setSelectedIds(["res-1"]);
  assert.deepEqual(selected.unresolvedSelectionIds, []);
  assert.equal(selected.matched[0].resultId, "res-1");
  assert.match(renderNodes(selected.view.body), /value="new-session"/);
  assert.deepEqual(selected.rows, [
    makeRow({ sources: ["skills.sh", "catalog"] }),
  ]);
  assert.deepEqual(current.rows, selected.rows);
});

test("progress snapshots isolate pending and skipped sources, scores and belt matches", async () => {
  for (const retained of [true, false]) {
    const beltMatch = { covers: false, matched: ["lint"], missing: ["test"] };
    const last = deferred();
    const updates = [];
    const options = searchOptions({
      sources: [
        {
          source: "catalog",
          search: async () => ({
            ok: true,
            results: [makeRow({ kind: "belt", beltMatch })],
          }),
        },
        {
          source: "unavailable",
          search: async () => ({
            ok: false,
            kind: "offline",
            message: "offline",
          }),
        },
        { source: "last", search: () => last.promise },
      ],
      onUpdate: (snapshot) => updates.push(snapshot),
    });
    const controller = retained
      ? createRetainedProgressController(options)
      : undefined;
    const running = controller
      ? controller.start()
      : searchWithProgress(options);
    await flush();
    const partial = updates.at(-1);
    partial.pendingSources.length = 0;
    partial.skipped[0].source = "edited";
    partial.rows[0].scores[0].value = 0;
    partial.rows[0].beltMatch.matched.push("other");
    partial.rows[0].beltMatch.missing.length = 0;
    const pending = controller?.snapshot();
    last.resolve({ ok: true, results: [] });
    const final = await running;
    if (pending) {
      assert.deepEqual(pending.pendingSources, ["last"]);
      assert.equal(pending.skipped[0].source, "unavailable");
    }
    for (const snapshot of [updates[0], final]) {
      assert.equal(snapshot.rows[0].scores[0].value, 8);
      assert.deepEqual(snapshot.rows[0].beltMatch, {
        covers: false,
        matched: ["lint"],
        missing: ["test"],
      });
    }
  }
});

test("a listener cannot edit the snapshot returned by a selection change", async () => {
  const controller = createRetainedProgressController(
    searchOptions({
      onUpdate(snapshot) {
        if (snapshot.selectedIds.length) {
          snapshot.rows[0].name = "edited";
          snapshot.selectedIds.length = 0;
          snapshot.view.body.length = 0;
        }
      },
    }),
  );
  await controller.start();
  const selected = controller.setSelectedIds(["res-1"]);
  assert.equal(selected.rows[0].name, "Lint helper");
  assert.deepEqual(selected.selectedIds, ["res-1"]);
  assert.match(
    renderNodes(selected.view.body),
    /id="result-item-0"[^>]*checked/,
  );
  assert.deepEqual(controller.snapshot(), selected);
});

test("an alias can share a name with a different retained result", async () => {
  const controller = createRetainedProgressController(
    searchOptions({
      observations: [
        makeObservation({ id: "a", name: "Check" }),
        makeObservation({ id: "b" }),
      ],
      resultToUsageIds: { check: "a", alias: "a", "res-1": "b" },
      sources: [
        {
          source: "catalog",
          search: async () => ({
            ok: true,
            results: [
              makeRow({ id: "check", name: "Check" }),
              makeRow({ id: "alias" }),
              makeRow(),
            ],
          }),
        },
      ],
    }),
  );
  const snapshot = await controller.start();
  assert.equal(snapshot.matched.length, 3);
  assert.match(
    snapshot.retainedAnnouncement,
    /skill Check, skill Lint helper \(result 3\)/,
  );
});

test("a restart cannot transfer a checked skill to a tool with the same ID", async () => {
  let row = makeRow();
  const controller = createRetainedProgressController(
    searchOptions({
      sources: [
        {
          source: "catalog",
          search: async () => ({ ok: true, results: [row] }),
        },
      ],
    }),
  );
  await controller.start();
  const picked = controller.setSelectedIds([row.id]);
  assert.match(renderNodes(picked.view.body), /value="res-1"[^>]*checked/);

  row = makeRow({ kind: "tool", name: "Deploy" });
  const replacement = await controller.start();
  assert.deepEqual(replacement.matched, []);
  assert.doesNotMatch(
    renderNodes(replacement.view.body),
    /checked|data-selected-id/,
  );
  assert.deepEqual(replacement.selectedIds, [row.id]);
  assert.deepEqual(replacement.unresolvedSelectionIds, [row.id]);
  assert.match(
    replacement.view.announcement,
    /1 selected item no longer available/,
  );

  const edited = controller.setSelectedIds([row.id, "another"]);
  assert.deepEqual(edited.unresolvedSelectionIds, [row.id, "another"]);
  row = makeRow({ name: "Renamed" });
  const restored = await controller.start();
  assert.match(renderNodes(restored.view.body), /value="res-1"[^>]*checked/);
  assert.deepEqual(restored.unresolvedSelectionIds, ["another"]);

  controller.setSelectedIds([]);
  row = makeRow({ kind: "tool" });
  await controller.start();
  const repicked = controller.setSelectedIds([row.id]);
  assert.deepEqual(repicked.unresolvedSelectionIds, []);
  assert.match(renderNodes(repicked.view.body), /value="res-1"[^>]*checked/);
});

test("an initial pick keeps its kind through partial searches with a replacement", async () => {
  let row = makeRow({ id: "other", kind: "tool" });
  let more = false;
  let skip = false;
  const updates = [];
  const controller = createRetainedProgressController(
    searchOptions({
      selectedIds: ["other", "res-1"],
      sources: [
        {
          source: "catalog",
          search: async () => ({ ok: true, results: [row, makeRow()], more }),
        },
        {
          source: "extra",
          search: async () =>
            skip
              ? { ok: false, kind: "offline", message: "offline" }
              : { ok: true, results: [] },
        },
      ],
      onUpdate: (snapshot) => updates.push(snapshot),
    }),
  );
  await controller.start();
  row = makeRow({ id: "other" });
  more = true;
  const paged = await controller.start();
  const pending = updates.at(-2);
  assert.deepEqual(pending.pendingSources, ["extra"]);
  more = false;
  skip = true;
  const skipped = await controller.start();
  for (const snapshot of [pending, paged, skipped]) {
    assert.deepEqual(snapshot.unresolvedSelectionIds, []);
    const html = renderNodes(snapshot.view.body);
    assert.doesNotMatch(
      html,
      /value="other"[^>]*checked|data-selected-id="other"/,
    );
    assert.match(html, /value="res-1"[^>]*checked/);
    assert.match(html, /result-retained-1/);
  }
  assert.match(
    skipped.view.announcement,
    /1 selected item could not be checked/,
  );
  assert.match(
    renderNodes(skipped.view.body),
    /1 selected item could not be checked/,
  );
});

test("a belt cannot resolve a checkbox selection in either progress view", async () => {
  const options = searchOptions({
    selectedIds: ["res-1"],
    rowFromResult: () => makeRow({ kind: "belt" }),
  });
  for (const snapshot of [
    await createRetainedProgressController(options).start(),
    await searchWithProgress(options),
  ]) {
    assert.deepEqual(snapshot.unresolvedSelectionIds, ["res-1"]);
    assert.match(
      renderNodes(snapshot.view.body),
      /Selected items no longer available: res-1/,
    );
  }
});

test("progress snapshots render getter-backed scores in both views", async () => {
  class Score {
    source = "catalog";
    label = "match";
    get value() {
      return 8;
    }
    get max() {
      return 10;
    }
  }
  const options = searchOptions({
    rowFromResult: () => makeRow({ scores: [new Score()] }),
  });
  for (const snapshot of [
    await searchWithProgress(options),
    await createRetainedProgressController(options).start(),
  ]) {
    assert.match(renderNodes(snapshot.view.body), /catalog: match 8 \/ 10/);
    assert.equal(snapshot.rows[0].scores[0].value, 8);
  }
});

test("progress views read getter-backed belt matches", async () => {
  class Match {
    covers = false;
    matched = ["lint"];
    get missing() {
      return ["test"];
    }
  }
  const options = searchOptions({
    rowFromResult: () => makeRow({ kind: "belt", beltMatch: new Match() }),
  });
  for (const snapshot of [
    await searchWithProgress(options),
    await createRetainedProgressController(options).start(),
  ]) {
    assert.match(renderNodes(snapshot.view.body), /Does not cover: test/);
    assert.deepEqual(snapshot.rows[0].beltMatch.missing, ["test"]);
  }
});

test("row methods outside the result contract do not prevent progress updates", async () => {
  const updates = [];
  const options = searchOptions({
    rowFromResult: () =>
      makeRow({
        format() {
          return this.name;
        },
      }),
    onUpdate: (snapshot) => updates.push(snapshot),
  });
  const plain = await searchWithProgress(options);
  const controller = createRetainedProgressController(options);
  const retained = await controller.start();
  const picked = controller.setSelectedIds(["res-1"]);
  assert.equal(updates.length, 3);
  for (const snapshot of [plain, retained, picked, ...updates]) {
    assert.equal(snapshot.rows[0].name, "Lint helper");
    assert.match(renderNodes(snapshot.view.body), /skills.sh: match 8/);
  }
});

for (const kind of ["skill", "tool"]) {
  test(`one name containing ", ${kind} " sounds distinct from two retained results`, async () => {
    const first = makeObservation({ id: "a", name: "Lint", tokens: 200 });
    const second = makeObservation({
      id: "b",
      name: "Format",
      kind,
      tokens: 100,
    });
    const combined = makeObservation({ id: "c", name: `Lint, ${kind} Format` });
    const rows = [first, second, combined].map(({ id, kind, name }) =>
      makeRow({ id, kind, name }),
    );
    const controller = createRetainedProgressController(
      searchOptions({
        observations: [first, second],
        resultToUsageIds: { a: "a", b: "b", c: "c" },
        sources: [
          {
            source: "catalog",
            search: async () => ({ ok: true, results: rows }),
          },
        ],
      }),
    );

    const pair = await controller.start();
    const single = controller.updateObservations([
      { ...first, loaded: true },
      { ...second, loaded: true },
      combined,
    ]);
    assert.deepEqual(
      pair.matched.map(({ index }) => index),
      [0, 1],
    );
    assert.deepEqual(
      single.matched.map(({ index }) => index),
      [2],
    );
    const before = renderUpdate(pair.view).announcement;
    const after = renderUpdate(single.view).announcement;
    assert.notEqual(after, before);
    assert.ok(before.includes(`skill Lint, ${kind} Format.`));
    assert.ok(after.includes(`skill "${combined.name}" (result 3).`));
    assert.equal(
      controller.updateObservations([combined]).retainedAnnouncement,
      null,
    );
  });
}

test("literal names that look like numbered results get distinct announcements on a badge swap", async () => {
  const names = [
    "Lint",
    "Lint",
    "Lint (result 1)",
    "Lint (result 1) (result 3)",
  ];
  const rows = names.map((name, index) => makeRow({ id: String(index), name }));
  const first = makeObservation({ id: "a", name: names[0] });
  const third = makeObservation({ id: "b", name: names[2] });
  const fourth = makeObservation({ id: "c", name: names[3] });
  const controller = createRetainedProgressController(
    searchOptions({
      observations: [first],
      resultToUsageIds: { 0: "a", 2: "b", 3: "c" },
      sources: [
        {
          source: "catalog",
          search: async () => ({ ok: true, results: rows }),
        },
      ],
    }),
  );
  const initial = await controller.start();
  assert.match(initial.retainedAnnouncement, /skill Lint \(result 1\)\./);
  const swapped = controller.updateObservations([
    { ...first, loaded: true },
    third,
  ]);
  assert.equal(swapped.matched[0].index, 2);
  assert.notEqual(swapped.view.announcement, initial.view.announcement);
  assert.match(
    swapped.retainedAnnouncement,
    /skill Lint \(result 1\) \(result 3\)\./,
  );
  const next = controller.updateObservations([
    { ...third, loaded: true },
    fourth,
  ]);
  assert.match(next.retainedAnnouncement, /\(result 3\) \(result 4\)\./);
  assert.equal(
    controller.updateObservations([fourth]).retainedAnnouncement,
    null,
  );
});

test("retained snapshots copy declared item fields before notifying listeners", async () => {
  const updates = [];
  const controller = createRetainedProgressController(
    searchOptions({
      onUpdate: (snapshot) => updates.push(snapshot),
    }),
  );
  await controller.start();
  class Item {
    id = makeObservation().id;
    kind = "skill";
    get name() {
      return "Lint helper";
    }
    tokens = 450;
    format = () => this.name;
  }
  const changed = controller.updateRetainedSnapshot({ staying: [new Item()] });
  for (const snapshot of [changed, updates.at(-1)]) {
    assert.equal(snapshot.retainedItems[0].name, "Lint helper");
    assert.match(snapshot.retainedAnnouncement, /skill Lint helper/);
    assert.match(renderNodes(snapshot.view.body), /450 tokens/);
  }
});

test("a literal result number cannot impersonate a retained alias", async () => {
  const original = makeObservation({ id: "a", name: "Lint" });
  const literal = makeObservation({ id: "b", name: "Lint (result 1)" });
  const controller = createRetainedProgressController(
    searchOptions({
      observations: [original],
      resultToUsageIds: { alias: "a", literal: "b" },
      sources: [
        {
          source: "catalog",
          search: async () => ({
            ok: true,
            results: [
              makeRow({ id: "alias", name: "Check" }),
              makeRow({ id: "literal", name: literal.name }),
            ],
          }),
        },
      ],
    }),
  );
  const initial = await controller.start();
  const swapped = controller.updateRetainedSnapshot({ staying: [literal] });
  assert.notEqual(swapped.view.announcement, initial.view.announcement);
  assert.match(
    swapped.retainedAnnouncement,
    /skill Lint \(result 1\) \(result 2\)\./,
  );
});
