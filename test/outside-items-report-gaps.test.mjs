import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  createOutsideItemsReportTracker,
  observeOutsideItemsReport,
} from "../packages/picker/src/outside-items-report-gaps.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const report = (items) => ({ supported: true, items });
const item = (kind, name, tokens) => ({ kind, name, tokens });

test("keeps the last supported estimate historical through a reporting gap", () => {
  const start = createOutsideItemsReportTracker();
  const first = observeOutsideItemsReport(
    start,
    report([item("tool", "shared", 30), item("skill", "shared", null)]),
  );
  const gap = observeOutsideItemsReport(first.tracker, {
    supported: false,
    reason: "agent temporarily unavailable",
  });

  assert.equal(gap.state.kind, "gap");
  assert.equal(gap.state.comparable, false);
  assert.match(gap.message, /reporting unavailable/i);
  assert.match(gap.message, /Last supported report before the gap: 2 items/);
  assert.match(gap.message, /current inventory is unknown/i);
  assert.match(
    renderNodes([gap.section]),
    /Reporting is unavailable: agent temporarily unavailable/,
  );
  assert.doesNotMatch(
    renderNodes([gap.section]),
    /This agent does not report them/,
  );
  assert.equal(gap.tracker.lastSupported, first.tracker.lastSupported);
  assert.equal(gap.tracker.missingReports, 1);

  const html = renderNodes([gap.section]);
  assert.match(
    html,
    /Last supported total before reporting became unavailable/,
  );
  assert.deepEqual(gap.tracker.lastSupported.items, [
    item("tool", "shared", 30),
    item("skill", "shared", null),
  ]);
});

test("snapshots a supported estimate before the caller mutates its report", () => {
  const items = [item("tool", "outside", 10)];
  const observed = observeOutsideItemsReport(
    createOutsideItemsReportTracker(),
    report(items),
  );
  items[0].tokens = 90;
  items.push(item("skill", "added later", 5));

  const gap = observeOutsideItemsReport(observed.tracker, {
    supported: false,
    reason: "timeout",
  });
  assert.deepEqual(gap.state.previousSummary, {
    count: 1,
    knownTokens: 10,
    unknownSizes: 0,
  });
  assert.deepEqual(gap.tracker.lastSupported.items, [
    item("tool", "outside", 10),
  ]);
  assert.ok(Object.isFrozen(gap.tracker.lastSupported.items));
  assert.ok(Object.isFrozen(gap.tracker.lastSupported.items[0]));
  assert.throws(() => {
    gap.tracker.lastSupported.items[0].tokens = 77;
  }, TypeError);

  const returned = observeOutsideItemsReport(
    gap.tracker,
    report([item("tool", "outside", 12)]),
  );
  assert.deepEqual(returned.state.previousSummary, {
    count: 1,
    knownTokens: 10,
    unknownSizes: 0,
  });
  assert.match(returned.message, /\+2 estimated known tokens/);
});

test("compares only supported observations across a gap, preserving partial-size totals", () => {
  const before = observeOutsideItemsReport(
    createOutsideItemsReportTracker(),
    report([
      item("tool", "same", 30),
      item("skill", "same", null),
      item("tool", "same", 10),
    ]),
  );
  const missing = observeOutsideItemsReport(before.tracker, {
    supported: false,
    reason: "timeout",
  });
  const stillMissing = observeOutsideItemsReport(missing.tracker, {
    supported: false,
    reason: "timeout",
  });
  const returned = observeOutsideItemsReport(
    stillMissing.tracker,
    report([item("tool", "same", 45), item("skill", "same", null)]),
  );

  assert.equal(returned.state.kind, "recovered");
  assert.equal(returned.state.comparable, true);
  assert.equal(returned.state.missingReports, 0);
  assert.deepEqual(returned.state.previousSummary, {
    count: 3,
    knownTokens: 40,
    unknownSizes: 1,
  });
  assert.deepEqual(returned.state.currentSummary, {
    count: 2,
    knownTokens: 45,
    unknownSizes: 1,
  });
  assert.match(
    returned.message,
    /Reported total changes: -1 items, \+5 estimated known tokens/,
  );
  assert.match(returned.message, /changes during the gap are unknown/i);
  assert.match(
    returned.message,
    /does not establish that outside items were removed or reloaded/i,
  );
  assert.doesNotMatch(
    returned.message,
    /all outside tools were (removed|reloaded)/i,
  );

  const next = observeOutsideItemsReport(returned.tracker, report([]));
  assert.equal(next.state.kind, "supported");
  assert.match(
    next.message,
    /Reported total changes: -2 items, -45 estimated known tokens, -1 unknown-size items/,
  );
});

test("a first missing report has no fabricated baseline and an empty return is reported as empty", () => {
  const missing = observeOutsideItemsReport(createOutsideItemsReportTracker(), {
    supported: false,
    reason: "not supported",
  });
  assert.equal(missing.state.previousSummary, null);
  assert.match(missing.message, /no previous estimate to show/i);
  assert.doesNotMatch(renderNodes([missing.section]), /Last supported total/);

  const returned = observeOutsideItemsReport(missing.tracker, report([]));
  assert.equal(returned.state.kind, "recovered");
  assert.deepEqual(returned.state.currentSummary, {
    count: 0,
    knownTokens: 0,
    unknownSizes: 0,
  });
  assert.match(returned.message, /Current reported total: 0 items\./);
  assert.match(returned.message, /no earlier supported report is available/i);
  assert.match(returned.message, /changes during the gap are unknown/i);
  assert.match(renderNodes([returned.section]), /None reported/);
});

test("outside-item reporting does not alter Tool Belts score or expose unload controls", () => {
  const loaded = [
    { kind: "skill", tokens: 120, loaded: true },
    { kind: "tool", tokens: 80, loaded: true },
  ];
  const original = structuredClone(loaded);
  const scoreBefore = calculateLoadScore({
    items: loaded,
    totalContext: 20_000,
  });
  let tracker = createOutsideItemsReportTracker();
  for (const observation of [
    report([item("tool", "outside", 500)]),
    { supported: false, reason: "unavailable" },
    report([]),
  ]) {
    const result = observeOutsideItemsReport(tracker, observation);
    const html = renderNodes([result.section]);
    assert.doesNotMatch(html, /<button\b|<form\b|<input\b|<select\b|<a\b/i);
    tracker = result.tracker;
  }
  assert.deepEqual(loaded, original);
  assert.deepEqual(
    calculateLoadScore({ items: loaded, totalContext: 20_000 }),
    scoreBefore,
  );
});
