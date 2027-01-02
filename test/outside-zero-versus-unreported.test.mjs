import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  compareOtherItemSizeCorrections,
  otherItemSizeCorrectionsSection,
} from "../packages/picker/src/other-item-size-corrections.ts";
import {
  otherItemsKindSummarySection,
  summarizeOtherItemsByKind,
} from "../packages/picker/src/other-items-kind-summary.ts";
import { otherItemsReportNavigationView } from "../packages/picker/src/other-items-report-navigation.ts";
import {
  otherItemsSection,
  summarizeOtherItems,
} from "../packages/picker/src/other-items.ts";
import {
  announceOtherItemsChange,
  appendOtherItemsAnnouncement,
} from "../packages/picker/src/other-usage-announcements.ts";
import { loadedItemsWithOtherView } from "../packages/picker/src/other-usage-summary.ts";
import {
  createOutsideItemsReportTracker,
  observeOutsideItemsReport,
} from "../packages/picker/src/outside-items-report-gaps.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const warning = {
  score: "26",
  level: "warning",
  label: "Warning",
  symbol: "!",
  message: "Results may suffer.",
  note: "Estimate.",
  confirm: "none",
};

const managedRows = [
  { id: "managed-skill", kind: "skill", name: "deck-check", tokens: 120 },
  { id: "managed-tool", kind: "tool", name: "lint-runner", tokens: 80 },
];

const managedLoadItems = [
  { kind: "skill", tokens: 120, loaded: true },
  { kind: "tool", tokens: 80, loaded: true },
];

function makeSnapshot() {
  return {
    loaded: structuredClone(managedRows),
    staying: [],
    warning: structuredClone(warning),
  };
}

function assertNoUnloadActions(html, allowFilterControls = false) {
  assert.doesNotMatch(html, /value="unload"/i);
  assert.doesNotMatch(html, /<button[^>]*>\s*Unload\b/i);
  assert.doesNotMatch(html, /data-action="unload"/i);
  if (!allowFilterControls) {
    assert.doesNotMatch(html, /<button\b|<form\b|<input\b|<select\b|<a\b/i);
  }
}

const initialReport = {
  supported: true,
  items: [
    { kind: "tool", name: "shared-label", tokens: 240 },
    { kind: "skill", name: "shared-label", tokens: null },
    { kind: "tool", name: "alpha-probe", tokens: null },
    { kind: "skill", name: "beta-notes", tokens: null },
  ],
};

const revisedToZeroReport = {
  supported: true,
  items: [
    { kind: "tool", name: "shared-label", tokens: 240 },
    { kind: "skill", name: "shared-label", tokens: 0 },
    { kind: "tool", name: "alpha-probe", tokens: 0 },
    { kind: "skill", name: "beta-notes", tokens: 0 },
  ],
};

const unsupportedGapReport = {
  supported: false,
  reason: "source temporarily unavailable",
};

const reversedReport = {
  supported: true,
  items: [
    { kind: "tool", name: "shared-label", tokens: 240 },
    { kind: "skill", name: "shared-label", tokens: null },
    { kind: "tool", name: "alpha-probe", tokens: null },
    { kind: "skill", name: "beta-notes", tokens: null },
  ],
};

const emptyReport = { supported: true, items: [] };
const zeroOnlyReport = {
  supported: true,
  items: [{ kind: "skill", name: "shared-label", tokens: 0 }],
};

test("revises unknown sizes to explicit zero estimates with unchanged known total across a gap", () => {
  const baselineScore = calculateLoadScore({
    items: managedLoadItems,
    totalContext: 20_000,
  });
  const managedBefore = structuredClone(managedLoadItems);

  assert.deepEqual(summarizeOtherItems(initialReport.items), {
    count: 4,
    knownTokens: 240,
    unknownSizes: 3,
  });
  assert.deepEqual(summarizeOtherItems(revisedToZeroReport.items), {
    count: 4,
    knownTokens: 240,
    unknownSizes: 0,
  });

  const initialHtml = renderNodes([otherItemsSection(initialReport)]);
  assert.match(
    initialHtml,
    /4 items: about 240 tokens \(estimate\), plus 3 items of unknown size/,
  );
  assert.match(initialHtml, /tool shared-label: about 240 tokens \(estimate\)/);
  assert.match(initialHtml, /skill shared-label: Size not known/);
  assert.match(initialHtml, /tool alpha-probe: Size not known/);
  assert.match(initialHtml, /skill beta-notes: Size not known/);
  assert.doesNotMatch(initialHtml, /about 0 tokens/);
  assertNoUnloadActions(initialHtml);

  const zeroHtml = renderNodes([otherItemsSection(revisedToZeroReport)]);
  assert.match(zeroHtml, /4 items: about 240 tokens \(estimate\)/);
  assert.doesNotMatch(zeroHtml, /unknown size/i);
  assert.doesNotMatch(zeroHtml, /Size not known/);
  assert.match(zeroHtml, /tool shared-label: about 240 tokens \(estimate\)/);
  assert.match(zeroHtml, /skill shared-label: about 0 tokens \(estimate\)/);
  assert.match(zeroHtml, /tool alpha-probe: about 0 tokens \(estimate\)/);
  assert.match(zeroHtml, /skill beta-notes: about 0 tokens \(estimate\)/);
  assertNoUnloadActions(zeroHtml);

  const toZero = compareOtherItemSizeCorrections(
    initialReport,
    revisedToZeroReport,
  );
  assert.equal(toZero.status, "corrected");
  assert.equal(toZero.totals.previousKnownTokens, 240);
  assert.equal(toZero.totals.currentKnownTokens, 240);
  assert.equal(toZero.totals.knownTokenDelta, 0);
  assert.equal(toZero.totals.previousUnknownSizes, 3);
  assert.equal(toZero.totals.currentUnknownSizes, 0);
  assert.equal(toZero.totals.unknownSizeDelta, -3);
  assert.deepEqual(
    toZero.corrections.map(
      ({ kind, name, change, previousTokens, currentTokens }) => ({
        kind,
        name,
        change,
        previousTokens,
        currentTokens,
      }),
    ),
    [
      {
        kind: "skill",
        name: "beta-notes",
        change: "newly-known",
        previousTokens: null,
        currentTokens: 0,
      },
      {
        kind: "skill",
        name: "shared-label",
        change: "newly-known",
        previousTokens: null,
        currentTokens: 0,
      },
      {
        kind: "tool",
        name: "alpha-probe",
        change: "newly-known",
        previousTokens: null,
        currentTokens: 0,
      },
    ],
  );
  const toZeroSection = renderNodes([otherItemSizeCorrectionsSection(toZero)]);
  assertNoUnloadActions(toZeroSection);

  // Unsupported gap sits between supported snapshots without fabricating zero sizes.
  const tracker0 = createOutsideItemsReportTracker();
  const obs1 = observeOutsideItemsReport(tracker0, initialReport);
  const obs2 = observeOutsideItemsReport(obs1.tracker, revisedToZeroReport);
  const obsGap = observeOutsideItemsReport(obs2.tracker, unsupportedGapReport);
  const obsAfter = observeOutsideItemsReport(obsGap.tracker, reversedReport);

  assert.equal(obs2.state.kind, "supported");
  assert.match(obs2.message, /Reported total changes: -3 unknown-size items\./);
  assert.doesNotMatch(obs2.message, /estimated known tokens/);
  assertNoUnloadActions(renderNodes([obs2.section]));

  assert.equal(obsGap.state.kind, "gap");
  assert.equal(obsGap.state.comparable, false);
  assert.match(
    obsGap.message,
    /Last supported report before the gap: 4 items: about 240 tokens \(estimate\)\./,
  );
  assert.match(obsGap.message, /current inventory is unknown/i);
  assertNoUnloadActions(renderNodes([obsGap.section]));

  assert.equal(obsAfter.state.kind, "recovered");
  assert.equal(obsAfter.state.comparable, true);
  assert.match(
    obsAfter.message,
    /Reported total changes: \+3 unknown-size items\./,
  );
  assert.match(obsAfter.message, /changes during the gap are unknown/i);
  assertNoUnloadActions(renderNodes([obsAfter.section]));

  assert.equal(
    compareOtherItemSizeCorrections(revisedToZeroReport, unsupportedGapReport)
      .status,
    "became-unsupported",
  );
  assert.equal(
    compareOtherItemSizeCorrections(unsupportedGapReport, reversedReport)
      .status,
    "became-supported",
  );

  // Managed load score is unchanged after every report transition.
  assert.deepEqual(managedLoadItems, managedBefore);
  assert.deepEqual(
    calculateLoadScore({ items: managedLoadItems, totalContext: 20_000 }),
    baselineScore,
  );
});

test("updates per-kind breakdown and accessible announcements through zero revision, gap, and reversal", () => {
  const snapshot = makeSnapshot();
  const scoreBefore = calculateLoadScore({
    items: managedLoadItems,
    totalContext: 20_000,
  });

  const initialKind = summarizeOtherItemsByKind(initialReport, snapshot);
  assert.equal(initialKind.supported, true);
  assert.deepEqual(initialKind.skills, {
    count: 2,
    knownTokens: 0,
    unknownSizes: 2,
  });
  assert.deepEqual(initialKind.tools, {
    count: 2,
    knownTokens: 240,
    unknownSizes: 1,
  });
  const initialKindHtml = renderNodes([
    otherItemsKindSummarySection(initialReport, snapshot),
  ]);
  assert.match(initialKindHtml, /aria-label="Outside usage by kind"/);
  assert.match(
    initialKindHtml,
    /Skills: 2 items: size not known \(2 sizes unavailable\)/,
  );
  assert.match(
    initialKindHtml,
    /Tools: 2 items: about 240 tokens \(estimate\), plus 1 size unavailable/,
  );
  assertNoUnloadActions(initialKindHtml);

  const zeroKind = summarizeOtherItemsByKind(revisedToZeroReport, snapshot);
  assert.equal(zeroKind.supported, true);
  assert.deepEqual(zeroKind.skills, {
    count: 2,
    knownTokens: 0,
    unknownSizes: 0,
  });
  assert.deepEqual(zeroKind.tools, {
    count: 2,
    knownTokens: 240,
    unknownSizes: 0,
  });
  const zeroKindHtml = renderNodes([
    otherItemsKindSummarySection(revisedToZeroReport, snapshot),
  ]);
  assert.match(zeroKindHtml, /Skills: 2 items: about 0 tokens \(estimate\)/);
  assert.match(zeroKindHtml, /Tools: 2 items: about 240 tokens \(estimate\)/);
  assert.doesNotMatch(zeroKindHtml, /size not known|sizes? unavailable/i);
  assertNoUnloadActions(zeroKindHtml);

  const gapKindHtml = renderNodes([
    otherItemsKindSummarySection(unsupportedGapReport, snapshot),
  ]);
  assert.match(
    gapKindHtml,
    /Breakdown unavailable: this agent does not report them: source temporarily unavailable/,
  );
  assertNoUnloadActions(gapKindHtml);

  const reversedKindHtml = renderNodes([
    otherItemsKindSummarySection(reversedReport, snapshot),
  ]);
  assert.match(
    reversedKindHtml,
    /Skills: 2 items: size not known \(2 sizes unavailable\)/,
  );
  assert.match(
    reversedKindHtml,
    /Tools: 2 items: about 240 tokens \(estimate\), plus 1 size unavailable/,
  );
  assert.doesNotMatch(reversedKindHtml, /about 0 tokens/);
  assertNoUnloadActions(reversedKindHtml);

  // Accessible live announcements for each transition.
  assert.equal(
    announceOtherItemsChange(undefined, initialReport, snapshot, snapshot),
    null,
  );
  assert.equal(
    announceOtherItemsChange(
      initialReport,
      revisedToZeroReport,
      snapshot,
      snapshot,
    ),
    "Other items changed: 3 to 0 items of unknown size.",
  );
  assert.equal(
    announceOtherItemsChange(
      revisedToZeroReport,
      unsupportedGapReport,
      snapshot,
      snapshot,
    ),
    "Other item reporting is no longer supported.",
  );
  assert.equal(
    announceOtherItemsChange(
      unsupportedGapReport,
      reversedReport,
      snapshot,
      snapshot,
    ),
    "Other items are now reported: 4 items, about 240 tokens, plus 3 items of unknown size.",
  );
  assert.equal(
    announceOtherItemsChange(
      revisedToZeroReport,
      reversedReport,
      snapshot,
      snapshot,
    ),
    "Other items changed: 0 to 3 items of unknown size.",
  );

  const baseView = {
    title: "Loaded items",
    body: [],
    announcement: "Ready.",
  };
  const announced = appendOtherItemsAnnouncement(
    baseView,
    initialReport,
    revisedToZeroReport,
    snapshot,
    snapshot,
  );
  assert.equal(
    announced.announcement,
    "Ready. Other items changed: 3 to 0 items of unknown size.",
  );

  assert.deepEqual(
    calculateLoadScore({ items: managedLoadItems, totalContext: 20_000 }),
    scoreBefore,
  );
});

test("distinguishes no report, empty report, unsupported report, and measured zero", () => {
  const snapshot = makeSnapshot();

  // No report (undefined) omits the outside section completely.
  const noReportView = loadedItemsWithOtherView(snapshot, undefined);
  const noReportHtml = renderNodes(noReportView.body);
  assert.doesNotMatch(noReportHtml, /Not loaded by Tool Belts/);

  // Empty supported report explicitly says none reported.
  const emptyView = loadedItemsWithOtherView(snapshot, emptyReport);
  const emptyHtml = renderNodes(emptyView.body);
  assert.match(emptyHtml, /Not loaded by Tool Belts/);
  assert.match(emptyHtml, /None reported/);
  assert.doesNotMatch(emptyHtml, /about 0 tokens|Size not known/);
  const emptyKindHtml = renderNodes([
    otherItemsKindSummarySection(emptyReport, snapshot),
  ]);
  assert.match(emptyKindHtml, /Skills: none reported \(0 items\)/);
  assert.match(emptyKindHtml, /Tools: none reported \(0 items\)/);
  assertNoUnloadActions(emptyKindHtml);

  // Unsupported report says reporting is unavailable, never none reported.
  const unsupportedView = loadedItemsWithOtherView(
    snapshot,
    unsupportedGapReport,
  );
  const unsupportedHtml = renderNodes(unsupportedView.body);
  assert.match(
    unsupportedHtml,
    /This agent does not report them: source temporarily unavailable/,
  );
  assert.doesNotMatch(unsupportedHtml, /None reported|about 0 tokens/);

  // Measured zero is reported explicitly as about 0 tokens (estimate).
  const zeroOnlyView = loadedItemsWithOtherView(snapshot, zeroOnlyReport);
  const zeroOnlyHtml = renderNodes(zeroOnlyView.body);
  assert.match(zeroOnlyHtml, /1 item: about 0 tokens \(estimate\)/);
  assert.match(zeroOnlyHtml, /skill shared-label: about 0 tokens \(estimate\)/);
  assert.doesNotMatch(zeroOnlyHtml, /None reported|Size not known/);
  const zeroOnlyKindHtml = renderNodes([
    otherItemsKindSummarySection(zeroOnlyReport, snapshot),
  ]);
  assert.match(zeroOnlyKindHtml, /Skills: 1 item: about 0 tokens \(estimate\)/);
  assert.match(zeroOnlyKindHtml, /Tools: none reported \(0 items\)/);
  assertNoUnloadActions(zeroOnlyKindHtml);
});

test("reversing zero corrections clears stale zero sizes in navigation and correction views", () => {
  const snapshot = makeSnapshot();
  const scoreBefore = calculateLoadScore({
    items: managedLoadItems,
    totalContext: 20_000,
  });

  const navZeroKnownSkills = renderNodes(
    otherItemsReportNavigationView(revisedToZeroReport, snapshot, {
      kind: "skill",
      size: "known",
      expanded: true,
    }).body,
  );
  assert.match(
    navZeroKnownSkills,
    /Showing 2 items\. Filtered subtotal: about 0 tokens \(estimate\)/,
  );
  assert.match(navZeroKnownSkills, /skill shared-label: about 0 tokens/);
  assert.match(navZeroKnownSkills, /skill beta-notes: about 0 tokens/);
  assertNoUnloadActions(navZeroKnownSkills, true);

  const navReversedKnownSkills = renderNodes(
    otherItemsReportNavigationView(reversedReport, snapshot, {
      kind: "skill",
      size: "known",
      expanded: true,
    }).body,
  );
  assert.match(navReversedKnownSkills, /No items match these filters\./);
  assert.doesNotMatch(navReversedKnownSkills, /about 0 tokens/);
  assertNoUnloadActions(navReversedKnownSkills, true);

  const navReversedUnknownSkills = renderNodes(
    otherItemsReportNavigationView(reversedReport, snapshot, {
      kind: "skill",
      size: "unknown",
      expanded: true,
    }).body,
  );
  assert.match(
    navReversedUnknownSkills,
    /Showing 2 items\. Filtered subtotal: Size not known/,
  );
  assert.match(navReversedUnknownSkills, /skill shared-label: Size not known/);
  assert.match(navReversedUnknownSkills, /skill beta-notes: Size not known/);
  assert.doesNotMatch(navReversedUnknownSkills, /about 0 tokens/);
  assertNoUnloadActions(navReversedUnknownSkills, true);

  const reversal = compareOtherItemSizeCorrections(
    revisedToZeroReport,
    reversedReport,
  );
  assert.equal(reversal.status, "corrected");
  assert.equal(reversal.totals.knownTokenDelta, 0);
  assert.equal(reversal.totals.unknownSizeDelta, 3);
  assert.deepEqual(
    reversal.corrections.map(
      ({ kind, name, change, previousTokens, currentTokens }) => ({
        kind,
        name,
        change,
        previousTokens,
        currentTokens,
      }),
    ),
    [
      {
        kind: "skill",
        name: "beta-notes",
        change: "no-longer-reported",
        previousTokens: 0,
        currentTokens: null,
      },
      {
        kind: "skill",
        name: "shared-label",
        change: "no-longer-reported",
        previousTokens: 0,
        currentTokens: null,
      },
      {
        kind: "tool",
        name: "alpha-probe",
        change: "no-longer-reported",
        previousTokens: 0,
        currentTokens: null,
      },
    ],
  );
  const reversalHtml = renderNodes([otherItemSizeCorrectionsSection(reversal)]);
  assert.match(reversalHtml, /Size corrections: 3 no longer reported\./);
  assert.match(
    reversalHtml,
    /Total known estimate is unchanged \(about 240 tokens\)\./,
  );
  assert.match(
    reversalHtml,
    /skill shared-label: size no longer reported \(was about 0 tokens \(estimate\)\)/,
  );
  assertNoUnloadActions(reversalHtml);

  assert.deepEqual(
    calculateLoadScore({ items: managedLoadItems, totalContext: 20_000 }),
    scoreBefore,
  );
});
