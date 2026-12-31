import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { createRetainedProgressController } from "../packages/picker/src/retained-progress-refresh.ts";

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
  assert.match(lateHtml, /aria-describedby="result-retained-1"/);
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
