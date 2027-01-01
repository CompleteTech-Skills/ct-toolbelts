import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { loadedItemsView } from "../packages/picker/src/loaded-items.ts";
import {
  filterOtherItemsByIdentity,
  loadedItemsWithIdentityMatchedOtherView,
} from "../packages/picker/src/other-item-identity-matching.ts";
import {
  createReportAvailabilityTracker,
  observeOtherItemsReport,
} from "../packages/picker/src/other-items-report-availability.ts";
import { announceOtherItemsChange } from "../packages/picker/src/other-usage-announcements.ts";
import {
  filterOtherItems,
  loadedItemsWithOtherView,
} from "../packages/picker/src/other-usage-summary.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";

const previewTool = {
  id: "studio::preview",
  kind: "tool",
  name: "preview",
  tokens: 900,
};
const previewSkill = {
  id: "draft/preview",
  kind: "skill",
  name: "preview",
  tokens: 140,
};
const draw = { id: "studio::draw", kind: "tool", name: "draw", tokens: 60 };

function snapshot(...loaded) {
  const score = calculateLoadScore({
    items: loaded.map(({ kind, tokens }) => ({ kind, tokens, loaded: true })),
    totalContext: 10_000,
  });
  return {
    loaded,
    staying: [],
    warning: describeScore(score, { estimate: false, personPresent: true }),
  };
}

function checkOutsideSection(section) {
  const html = renderNodes([section]);
  assert.match(html, /<section><h2>Not loaded by Tool Belts<\/h2>/);
  assert.doesNotMatch(html, /<(?:form|button|input|select|a)\b/i);
  return html;
}

// The tracker needs a filtered list. The announcer filters each report
// against the snapshot from that observation.
function observe(previous, report, current) {
  const before = structuredClone(current);
  const base = loadedItemsView(current);
  const result = observeOtherItemsReport(
    previous?.tracker ?? createReportAvailabilityTracker(),
    filterOtherItems(report, current),
  );
  const announcement = announceOtherItemsChange(
    previous?.report,
    report,
    previous?.snapshot ?? current,
    current,
  );
  const view = loadedItemsWithOtherView(current, report);
  assert.deepEqual(current, before);
  assert.deepEqual(view.body.slice(0, -1), base.body);
  const outside = checkOutsideSection(view.body.at(-1));
  checkOutsideSection(result.section);
  return { ...result, report, snapshot: current, announcement, outside };
}

function reportingGap() {
  const empty = observe(undefined, { supported: true, items: [] }, snapshot());
  const missing = observe(
    empty,
    { supported: false, reason: "timeout" },
    snapshot(),
  );
  const changed = observe(
    missing,
    { supported: false, reason: "inventory paused" },
    snapshot(draw),
  );
  return { empty, missing, changed };
}

test("announces loss and recovery once, using the loaded set at each report", () => {
  const { empty, missing, changed } = reportingGap();
  assert.equal(empty.state.kind, "initial-supported");
  assert.deepEqual(empty.state.currentSummary, {
    count: 0,
    knownTokens: 0,
    unknownSizes: 0,
  });
  assert.match(empty.message, /Inventory reporting is available/);
  assert.match(empty.outside, /None reported/);
  assert.doesNotMatch(empty.outside, /does not report/);
  assert.equal(empty.announcement, null);

  assert.equal(missing.state.kind, "gap-started");
  assert.equal(missing.state.consecutiveMissingReports, 1);
  assert.equal(missing.state.currentSummary, null);
  assert.match(missing.message, /timeout.*1 missing report/);
  assert.match(missing.outside, /This agent does not report them: timeout/);
  assert.doesNotMatch(missing.outside, /None reported/);
  assert.equal(
    missing.announcement,
    "Other item reporting is no longer supported.",
  );

  assert.equal(changed.state.kind, "gap-reason-changed");
  assert.equal(changed.state.previousReason, "timeout");
  assert.equal(changed.state.currentReason, "inventory paused");
  assert.equal(changed.state.consecutiveMissingReports, 2);
  assert.equal(changed.state.currentSummary, null);
  assert.match(
    changed.outside,
    /This agent does not report them: inventory paused/,
  );
  assert.doesNotMatch(changed.outside, /None reported/);
  assert.match(
    changed.message,
    /from "timeout" to "inventory paused".*2 missing reports/,
  );
  assert.equal(changed.announcement, null);

  // Tool Belts has switched from draw to the preview tool during the gap.
  const report = { supported: true, items: [previewTool, previewSkill, draw] };
  const recovered = observe(changed, report, snapshot(previewTool));
  assert.equal(recovered.state.kind, "recovered");
  assert.equal(recovered.state.previousMissingReports, 2);
  assert.equal(recovered.state.consecutiveMissingReports, 0);
  assert.equal(recovered.tracker.consecutiveMissingReports, 0);
  assert.deepEqual(recovered.state.currentSummary, {
    count: 2,
    knownTokens: 200,
    unknownSizes: 0,
  });
  assert.match(recovered.message, /recovered after 2 missing reports/);
  assert.match(recovered.message, /2 items: about 200 tokens \(estimate\)/);
  assert.match(recovered.message, /changes during the gap are unknown/);
  assert.equal(
    recovered.announcement,
    "Other items are now reported: 2 items, about 200 tokens.",
  );
  assert.deepEqual(recovered.tracker.previous.items, [previewSkill, draw]);
  assert.equal(recovered.snapshot.warning.score, "23");
  assert.match(recovered.outside, /2 items: about 200 tokens \(estimate\)/);
  assert.match(
    recovered.outside,
    /<li>skill preview: about 140 tokens \(estimate\)<\/li>/,
  );
  assert.match(
    recovered.outside,
    /<li>tool draw: about 60 tokens \(estimate\)<\/li>/,
  );
  assert.doesNotMatch(recovered.outside, /tool preview|900 tokens/);

  const repeat = observe(
    recovered,
    structuredClone(report),
    snapshot(previewTool),
  );
  assert.equal(repeat.state.kind, "steady-supported");
  assert.deepEqual(repeat.state.currentSummary, recovered.state.currentSummary);
  assert.equal(repeat.announcement, null);

  // The same raw report now has a different outside total.
  const loaded = observe(repeat, report, snapshot(previewTool, draw));
  assert.deepEqual(loaded.tracker.previous.items, [previewSkill]);
  assert.equal(
    loaded.announcement,
    "Other items changed: 2 items to 1 item, and about 200 tokens to about 140 tokens.",
  );
});

test("returning an empty list announces support even when nothing is reported", () => {
  const { changed } = reportingGap();
  const recovered = observe(
    changed,
    { supported: true, items: [] },
    snapshot(draw),
  );
  assert.equal(recovered.state.kind, "recovered");
  assert.equal(
    recovered.announcement,
    "Other items are now reported: none reported.",
  );
  assert.match(recovered.outside, /None reported/);
  assert.doesNotMatch(recovered.outside, /does not report/);
});

test("the identity-aware view keeps a second server's namesake tool on recovery", () => {
  const { changed } = reportingGap();
  const otherTool = { ...previewTool, id: "draft::preview", tokens: 75 };
  const report = { supported: true, items: [previewTool, otherTool] };
  // Loaded tools can have server-qualified display names. Match IDs before
  // handing the short names to the kind-and-name announcement API.
  const current = snapshot({ ...previewTool, name: "studio/preview" });
  const base = loadedItemsView(current);
  const filtered = filterOtherItemsByIdentity(report, current);
  assert.deepEqual(filtered, { supported: true, items: [otherTool] });
  assert.deepEqual(
    filterOtherItemsByIdentity(report, snapshot(previewTool)),
    filtered,
  );
  const recovered = observe(changed, filtered, current);
  assert.equal(recovered.state.kind, "recovered");
  assert.equal(recovered.state.previousMissingReports, 2);
  assert.equal(
    recovered.announcement,
    "Other items are now reported: 1 item, about 75 tokens.",
  );
  assert.deepEqual(recovered.state.currentSummary, {
    count: 1,
    knownTokens: 75,
    unknownSizes: 0,
  });
  const view = loadedItemsWithIdentityMatchedOtherView(current, report);
  assert.deepEqual(view.body.slice(0, -1), base.body);
  assert.match(renderNodes(view.body), /name="item" value="studio::preview"/);
  assert.match(
    renderNodes(view.body),
    /<button\b[^>]*>Unload studio\/preview<\/button>/,
  );
  for (const section of [recovered.section, view.body.at(-1)]) {
    const html = checkOutsideSection(section);
    assert.match(html, /<li>tool preview: about 75 tokens \(estimate\)<\/li>/);
    assert.doesNotMatch(html, /900 tokens/);
  }
});
