import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  compareOtherInventories,
  otherInventoryChangesSection,
} from "../packages/picker/src/other-inventory-changes.ts";
import {
  createReportAvailabilityTracker,
  observeOtherItemsReport,
  otherItemsReportAvailabilitySection,
} from "../packages/picker/src/other-items-report-availability.ts";
import {
  loadedItemsWithSizeCoverage,
  otherItemsSizeCoverageSection,
  summarizeOtherItemsSizeCoverage,
} from "../packages/picker/src/other-items-size-coverage.ts";
import { filterOtherItems } from "../packages/picker/src/other-usage-summary.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const warning = Object.freeze({
  score: "18",
  level: "good",
  label: "Good",
  symbol: "✓",
  message: "The load is small.",
  note: "Estimate.",
  confirm: "none",
});

const beltRow = (id, kind, name, tokens) =>
  Object.freeze({ id, kind, name, tokens });

const item = (kind, name, tokens) => Object.freeze({ kind, name, tokens });

const supported = (items) =>
  Object.freeze({ supported: true, items: Object.freeze(items) });

const unsupported = (reason) => Object.freeze({ supported: false, reason });

function makeSnapshot() {
  return Object.freeze({
    loaded: Object.freeze([beltRow("s1", "skill", "loaded-skill", 180)]),
    staying: Object.freeze([beltRow("t1", "tool", "staying-tool", 120)]),
    warning,
  });
}

function scoreFor(snapshot) {
  return calculateLoadScore({
    items: [...snapshot.loaded, ...snapshot.staying].map(
      ({ kind, tokens }) => ({
        kind,
        tokens,
        loaded: true,
      }),
    ),
    totalContext: 10_000,
  });
}

function collectTags(node, found = []) {
  if (typeof node === "string") return found;
  found.push(node.tag.toLowerCase());
  for (const child of node.children) {
    collectTags(child, found);
  }
  return found;
}

function assertNoUnloadControls(node, label) {
  const forbidden = new Set(["button", "form", "input", "select", "a"]);
  const tags = collectTags(node);
  for (const tag of tags) {
    assert.equal(forbidden.has(tag), false, `${label}: unexpected <${tag}>`);
  }
  const html = renderNodes([node]);
  assert.doesNotMatch(
    html,
    /<\/(?:button|form|input|select|a)>|<button\b|<form\b|<input\b|<select\b|<a\b/i,
    `${label}: unexpected interactive HTML`,
  );
  return html;
}

test("blocks inference across a report outage with identical totals and resumes against the new baseline", () => {
  const snapshot = makeSnapshot();
  const scoreBefore = scoreFor(snapshot);
  const loadedBefore = structuredClone(snapshot.loaded);
  const stayingBefore = structuredClone(snapshot.staying);

  // Raw reports include Tool Belts-attributed rows (filtered out by kind+name)
  // plus repeated names across skills and tools with known zero and unknown sizes.
  const beforeReport = supported([
    item("skill", "loaded-skill", 500),
    item("tool", "staying-tool", 300),
    item("skill", "dup", 0),
    item("skill", "dup", 120),
    item("skill", "dup", null),
    item("tool", "dup", 0),
    item("tool", "dup", 80),
    item("tool", "dup", null),
    item("tool", "loaded-skill", 40),
  ]);
  const outageReport = unsupported("agent stopped reporting");
  // Different size distribution (including a null-to-number and number-to-null
  // swap on repeated names), but identical overall and per-kind totals.
  const recoveredReport = supported([
    item("skill", "loaded-skill", 500),
    item("tool", "staying-tool", 300),
    item("skill", "dup", 60),
    item("skill", "dup", 60),
    item("skill", "dup", null),
    item("tool", "dup", 0),
    item("tool", "dup", 100),
    item("tool", "dup", 20),
    item("tool", "loaded-skill", null),
  ]);
  const followUpReport = supported([
    item("skill", "loaded-skill", 500),
    item("tool", "staying-tool", 300),
    item("skill", "dup", 60),
    item("skill", "dup", 60),
    item("skill", "dup", 25),
    item("tool", "dup", 0),
    item("tool", "dup", 20),
    item("tool", "loaded-skill", null),
    item("tool", "extra", 0),
  ]);

  const filteredBefore = filterOtherItems(beforeReport, snapshot);
  const filteredRecovered = filterOtherItems(recoveredReport, snapshot);
  const filteredFollowUp = filterOtherItems(followUpReport, snapshot);

  // Confirm the chosen recovery report would falsely look like a new estimate
  // if anyone compared directly across the outage gap.
  const crossGapWouldInfer = compareOtherInventories(
    filteredBefore,
    filteredRecovered,
  );
  assert.equal(crossGapWouldInfer.comparable, true);
  assert.ok(crossGapWouldInfer.newlyEstimated.length > 0);

  // Step 1: initial supported baseline.
  const t0 = createReportAvailabilityTracker();
  const s1 = observeOtherItemsReport(t0, filteredBefore);
  assert.equal(s1.state.kind, "initial-supported");
  assert.deepEqual(s1.state.currentSummary, {
    count: 7,
    knownTokens: 240,
    unknownSizes: 2,
  });

  const beforeCoverage = summarizeOtherItemsSizeCoverage(
    beforeReport,
    snapshot,
  );
  assert.deepEqual(beforeCoverage, {
    supported: true,
    skills: {
      kind: "skill",
      totalCount: 3,
      knownCount: 2,
      knownTokens: 120,
      unknownCount: 1,
    },
    tools: {
      kind: "tool",
      totalCount: 4,
      knownCount: 3,
      knownTokens: 120,
      unknownCount: 1,
    },
    totalCount: 7,
    knownCount: 5,
    knownTokens: 240,
    unknownCount: 2,
  });

  const beforeCoverageHtml = assertNoUnloadControls(
    otherItemsSizeCoverageSection(beforeReport, snapshot),
    "baseline coverage",
  );
  assert.match(
    beforeCoverageHtml,
    /Partial reporting: about 240 tokens \(estimate\) from 5 entries; 2 entries without size\./,
  );
  assertNoUnloadControls(s1.section, "baseline availability");

  // Step 2: outage starts (leading edge of gap is incomparable).
  const s2 = observeOtherItemsReport(s1.tracker, outageReport);
  assert.equal(s2.state.kind, "gap-started");
  assert.equal(s2.state.consecutiveMissingReports, 1);
  assert.equal(s2.state.currentSummary, null);
  assert.match(s2.message, /reporting gap started/i);
  assert.match(s2.message, /agent stopped reporting/);

  const edgeBeforeGap = compareOtherInventories(filteredBefore, outageReport);
  assert.deepEqual(edgeBeforeGap, {
    comparable: false,
    reason: "agent stopped reporting",
  });
  const edgeBeforeGapHtml = assertNoUnloadControls(
    otherInventoryChangesSection(edgeBeforeGap),
    "outage start comparison",
  );
  assert.match(
    edgeBeforeGapHtml,
    /Comparison unavailable: agent stopped reporting\. No additions or removals are inferred\./,
  );
  assert.doesNotMatch(edgeBeforeGapHtml, /Added:|Removed:|Newly available/);

  const outageCoverage = summarizeOtherItemsSizeCoverage(
    outageReport,
    snapshot,
  );
  assert.deepEqual(outageCoverage, {
    supported: false,
    reason: "agent stopped reporting",
  });
  const outageCoverageHtml = assertNoUnloadControls(
    otherItemsSizeCoverageSection(outageReport, snapshot),
    "outage coverage",
  );
  assert.match(
    outageCoverageHtml,
    /Size coverage unavailable: this agent does not report them \(agent stopped reporting\)\./,
  );
  assertNoUnloadControls(s2.section, "outage availability");

  // Step 3: reporting continues unavailable with the same reason.
  const s3 = observeOtherItemsReport(s2.tracker, outageReport);
  assert.equal(s3.state.kind, "gap-continued");
  assert.equal(s3.state.consecutiveMissingReports, 2);
  assert.match(s3.message, /2 missing reports consecutive/);

  // Step 4: reporting resumes with different distribution but identical totals.
  // Trailing edge of gap is also incomparable.
  const s4 = observeOtherItemsReport(s3.tracker, filteredRecovered);
  assert.equal(s4.state.kind, "recovered");
  assert.equal(s4.state.previousMissingReports, 2);
  assert.equal(s4.state.consecutiveMissingReports, 0);
  assert.deepEqual(s4.state.currentSummary, s1.state.currentSummary);
  assert.match(s4.message, /recovered after 2 missing reports/i);
  assert.match(s4.message, /changes during the gap are unknown/i);
  assert.doesNotMatch(
    s4.message,
    /\b(added|removed|increased|decreased|newly estimated)\b/i,
  );

  const recoveredCoverage = summarizeOtherItemsSizeCoverage(
    recoveredReport,
    snapshot,
  );
  assert.deepEqual(recoveredCoverage, beforeCoverage);

  const edgeAfterGap = compareOtherInventories(outageReport, filteredRecovered);
  assert.deepEqual(edgeAfterGap, {
    comparable: false,
    reason: "agent stopped reporting",
  });
  const edgeAfterGapHtml = assertNoUnloadControls(
    otherInventoryChangesSection(edgeAfterGap),
    "outage recovery comparison",
  );
  assert.match(
    edgeAfterGapHtml,
    /Comparison unavailable: agent stopped reporting\. No additions or removals are inferred\./,
  );
  assert.doesNotMatch(edgeAfterGapHtml, /Added:|Removed:|Newly available/);

  const recoveredAvailHtml = assertNoUnloadControls(
    otherItemsReportAvailabilitySection(filteredRecovered, s4.state),
    "recovery availability",
  );
  assert.match(recoveredAvailHtml, /changes during the gap are unknown/i);
  assert.doesNotMatch(
    recoveredAvailHtml,
    /\b(added|removed|newly estimated)\b/i,
  );
  assertNoUnloadControls(
    otherItemsSizeCoverageSection(recoveredReport, snapshot),
    "recovery coverage",
  );

  // Step 5: subsequent real change resumes comparison against the new baseline.
  const s5 = observeOtherItemsReport(s4.tracker, filteredFollowUp);
  assert.equal(s5.state.kind, "steady-supported");
  assert.deepEqual(s5.state.currentSummary, {
    count: 7,
    knownTokens: 165,
    unknownSizes: 1,
  });

  const resumedChanges = compareOtherInventories(
    filteredRecovered,
    filteredFollowUp,
  );
  assert.deepEqual(resumedChanges, {
    comparable: true,
    added: [item("tool", "extra", 0)],
    removed: [item("tool", "dup", 100)],
    newlyEstimated: [item("skill", "dup", 25)],
  });

  const resumedChangesHtml = assertNoUnloadControls(
    otherInventoryChangesSection(resumedChanges),
    "post-recovery comparison",
  );
  assert.match(resumedChangesHtml, /tool extra: about 0 tokens \(estimate\)/);
  assert.match(resumedChangesHtml, /tool dup: about 100 tokens \(estimate\)/);
  assert.match(resumedChangesHtml, /skill dup: about 25 tokens \(estimate\)/);

  const followUpCoverage = summarizeOtherItemsSizeCoverage(
    followUpReport,
    snapshot,
  );
  assert.deepEqual(followUpCoverage, {
    supported: true,
    skills: {
      kind: "skill",
      totalCount: 3,
      knownCount: 3,
      knownTokens: 145,
      unknownCount: 0,
    },
    tools: {
      kind: "tool",
      totalCount: 4,
      knownCount: 3,
      knownTokens: 20,
      unknownCount: 1,
    },
    totalCount: 7,
    knownCount: 6,
    knownTokens: 165,
    unknownCount: 1,
  });

  // Render the separate sections alongside the loaded items picker view:
  // Tool Belts loaded item keeps its unload button; outside sections have none.
  const view = loadedItemsWithSizeCoverage(snapshot, followUpReport);
  const fullHtml = renderNodes(view.body);
  assert.match(
    fullHtml,
    /name="item" value="s1".*?>Unload loaded-skill<\/button>/,
  );
  assert.doesNotMatch(fullHtml, /Unload dup|Unload extra|Unload staying-tool/);
  assertNoUnloadControls(view.body.at(-1), "view size coverage section");
  assertNoUnloadControls(view.body.at(-2), "view other items section");
  assertNoUnloadControls(s5.section, "follow-up availability section");

  // Tool Belts score and snapshot inputs stay unchanged across every step.
  assert.deepEqual(scoreFor(snapshot), scoreBefore);
  assert.deepEqual(snapshot.loaded, loadedBefore);
  assert.deepEqual(snapshot.staying, stayingBefore);
});

test("rejects invalid token sizes without advancing availability state or changing score", () => {
  const snapshot = makeSnapshot();
  const scoreBefore = scoreFor(snapshot);
  const initial = createReportAvailabilityTracker();
  const valid = observeOtherItemsReport(
    initial,
    filterOtherItems(supported([item("tool", "dup", 0)]), snapshot),
  );

  for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    const badReport = supported([item("tool", "bad", bad)]);
    assert.throws(
      () => observeOtherItemsReport(valid.tracker, badReport),
      RangeError,
    );
    assert.throws(
      () => summarizeOtherItemsSizeCoverage(badReport, snapshot),
      RangeError,
    );
  }

  assert.equal(valid.tracker.consecutiveMissingReports, 0);
  assert.deepEqual(valid.tracker.previous, supported([item("tool", "dup", 0)]));
  assert.deepEqual(scoreFor(snapshot), scoreBefore);
});

test("escapes hostile outage reasons in availability, coverage, and comparison sections", () => {
  const snapshot = makeSnapshot();
  const hostile = `<script>alert("x")</script>&'`;
  const outage = unsupported(hostile);

  const avail = observeOtherItemsReport(
    createReportAvailabilityTracker(),
    outage,
  );
  const covSection = otherItemsSizeCoverageSection(outage, snapshot);
  const cmpSection = otherInventoryChangesSection(
    compareOtherInventories(supported([item("skill", "dup", 0)]), outage),
  );

  for (const section of [avail.section, covSection, cmpSection]) {
    const html = assertNoUnloadControls(section, "hostile reason section");
    assert.doesNotMatch(html, /<script>/);
    assert.match(
      html,
      /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;&amp;&#39;/,
    );
  }
});
