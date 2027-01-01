import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { loadedItemsView } from "../packages/picker/src/loaded-items.ts";
import {
  compareOtherItemSizeCorrections,
  otherItemSizeCorrectionsSection,
  withOtherItemSizeCorrectionsSection,
} from "../packages/picker/src/other-item-size-corrections.ts";
import {
  BROWSE_OTHER_ITEMS_ACTION,
  otherItemsReportNavigationView,
} from "../packages/picker/src/other-items-report-navigation.ts";
import {
  createOtherItemsBrowseController,
  readOtherItemsBrowseAction,
} from "../packages/picker/src/other-report-browse-actions.ts";
import {
  announceOtherItemsChange,
  appendOtherItemsAnnouncement,
} from "../packages/picker/src/other-usage-announcements.ts";
import { filterOtherItems } from "../packages/picker/src/other-usage-summary.ts";
import {
  PICKER_ANNOUNCEMENT_ID,
  PICKER_MAIN_ID,
  renderNodes,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

const TOTAL_CONTEXT = 10_000;
const SHARED_NAME = "shared-helper";
const LOADED_TOOL_ID = "tb-tool-loaded";
const LOADED_TOOL_NAME = "tb-separately-loaded";
const RETAINED_SKILL_ID = "tb-skill-retained";
const RETAINED_SKILL_NAME = "tb-retained-skill";

function freezeReport(items) {
  return Object.freeze({
    supported: true,
    items: Object.freeze(items.map((item) => Object.freeze({ ...item }))),
  });
}

function makeSnapshot() {
  const loaded = Object.freeze([
    Object.freeze({
      id: LOADED_TOOL_ID,
      kind: "tool",
      name: LOADED_TOOL_NAME,
      tokens: 300,
    }),
  ]);
  const staying = Object.freeze([
    Object.freeze({
      id: RETAINED_SKILL_ID,
      kind: "skill",
      name: RETAINED_SKILL_NAME,
      tokens: 150,
    }),
  ]);
  const score = calculateLoadScore({
    items: [...loaded, ...staying].map(({ kind, tokens }) => ({
      kind,
      tokens,
      loaded: true,
    })),
    totalContext: TOTAL_CONTEXT,
  });
  const warning = Object.freeze({
    score: score.display,
    level: "good",
    label: "Good",
    symbol: "✓",
    message: "The load is small.",
    note: "Estimate.",
    confirm: "none",
  });
  return {
    snapshot: Object.freeze({ loaded, staying, warning }),
    score,
  };
}

function computeScore(snapshot) {
  return calculateLoadScore({
    items: [...snapshot.loaded, ...snapshot.staying].map(
      ({ kind, tokens }) => ({
        kind,
        tokens,
        loaded: true,
      }),
    ),
    totalContext: TOTAL_CONTEXT,
  });
}

function collectElements(node, found = []) {
  if (typeof node === "string") return found;
  found.push(node);
  for (const child of node.children) {
    collectElements(child, found);
  }
  return found;
}

function collectListItems(node) {
  return collectElements(node)
    .filter((element) => element.tag === "li")
    .map((element) => renderNodes(element.children));
}

function extractForms(html) {
  return [...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g)].map((m) => m[0]);
}

function extractMain(pageHtml) {
  const match = pageHtml.match(
    new RegExp(`<main id="${PICKER_MAIN_ID}">([\\s\\S]*?)</main>`),
  );
  assert.ok(match, "expected <main> element in rendered page");
  return match[1];
}

function extractAnnouncement(pageHtml) {
  const match = pageHtml.match(
    new RegExp(
      `<div id="${PICKER_ANNOUNCEMENT_ID}" aria-live="polite" aria-atomic="true">([\\s\\S]*?)</div>`,
    ),
  );
  assert.ok(match, "expected live announcement div in rendered page");
  return match[1];
}

function assertNoUnloadActionsInSection(section, label) {
  const elements = collectElements(section);
  for (const element of elements) {
    if (element.tag === "input" && element.attrs.name === "action") {
      assert.equal(
        element.attrs.value,
        BROWSE_OTHER_ITEMS_ACTION,
        `${label}: only browse actions are allowed in external sections`,
      );
      assert.notEqual(element.attrs.value, "unload");
    }
    if (element.tag === "input") {
      assert.notEqual(
        element.attrs.name,
        "item",
        `${label}: external section must not target an item for unload`,
      );
    }
  }
  const html = renderNodes([section]);
  assert.doesNotMatch(
    html,
    /name="action" value="unload"/i,
    `${label}: must not render unload action`,
  );
  assert.doesNotMatch(
    html,
    /\bUnload\b/,
    `${label}: must not render Unload text or button`,
  );
}

function assertCorrectionsSectionIsReadOnly(section) {
  const forbidden = new Set(["form", "button", "input", "select", "a"]);
  for (const element of collectElements(section)) {
    assert.equal(
      forbidden.has(element.tag.toLowerCase()),
      false,
      `corrections section must not contain <${element.tag}>`,
    );
  }
}

test("swapping unknown and measured sizes between two same-named tools stays ambiguous while global count and total stay fixed", () => {
  const { snapshot, score: baselineScore } = makeSnapshot();

  const previousReport = freezeReport([
    { kind: "tool", name: SHARED_NAME, tokens: null },
    { kind: "tool", name: SHARED_NAME, tokens: 120 },
    { kind: "skill", name: SHARED_NAME, tokens: 80 },
    { kind: "tool", name: LOADED_TOOL_NAME, tokens: 300 },
  ]);
  const currentReport = freezeReport([
    { kind: "tool", name: SHARED_NAME, tokens: 120 },
    { kind: "tool", name: SHARED_NAME, tokens: null },
    { kind: "skill", name: SHARED_NAME, tokens: 80 },
    { kind: "tool", name: LOADED_TOOL_NAME, tokens: 300 },
  ]);

  const filteredPrevious = filterOtherItems(previousReport, snapshot);
  const filteredCurrent = filterOtherItems(currentReport, snapshot);

  assert.equal(filteredPrevious.supported, true);
  assert.equal(filteredCurrent.supported, true);
  assert.equal(filteredPrevious.items.length, 3);
  assert.equal(filteredCurrent.items.length, 3);

  const comparison = compareOtherItemSizeCorrections(
    filteredPrevious,
    filteredCurrent,
  );
  assert.equal(comparison.status, "ambiguous");
  assert.equal(comparison.inventoryUnchanged, true);
  assert.equal(comparison.hasChanges, false);
  assert.deepEqual(comparison.corrections, []);
  assert.equal(comparison.unchangedCount, 1);
  assert.deepEqual(comparison.added, []);
  assert.deepEqual(comparison.removed, []);
  assert.deepEqual(comparison.ambiguous, [
    {
      kind: "tool",
      name: SHARED_NAME,
      previousCount: 2,
      currentCount: 2,
      previousTokens: [120, null],
      currentTokens: [120, null],
    },
  ]);
  assert.deepEqual(comparison.totals, {
    previousCount: 3,
    currentCount: 3,
    previousKnownTokens: 200,
    currentKnownTokens: 200,
    knownTokenDelta: 0,
    previousUnknownSizes: 1,
    currentUnknownSizes: 1,
    unknownSizeDelta: 0,
  });

  // Global announcement stays silent because count, known tokens, and unknown count are fixed.
  assert.equal(
    announceOtherItemsChange(previousReport, currentReport, snapshot, snapshot),
    null,
  );

  // Browse controller keeps total/visible counts accurate across filters and collapse.
  const controller = createOtherItemsBrowseController({
    report: previousReport,
    snapshot,
    navigation: { kind: "any", size: "known", expanded: true },
  });
  const beforeKnown = controller.current();
  assert.equal(beforeKnown.accepted, true);
  assert.equal(beforeKnown.totalCount, 3);
  assert.equal(beforeKnown.visibleCount, 2);
  assert.deepEqual(collectListItems(beforeKnown.view.body[0]), [
    `tool ${SHARED_NAME}: about 120 tokens (estimate)`,
    `skill ${SHARED_NAME}: about 80 tokens (estimate)`,
  ]);
  assertNoUnloadActionsInSection(beforeKnown.view.body[0], "before known");

  const afterKnown = controller.update({ report: currentReport });
  assert.equal(afterKnown.accepted, true);
  assert.equal(afterKnown.totalCount, 3);
  assert.equal(afterKnown.visibleCount, 2);
  assert.equal(afterKnown.view.announcement, "Showing 2 of 3 external items.");
  assert.deepEqual(collectListItems(afterKnown.view.body[0]), [
    `tool ${SHARED_NAME}: about 120 tokens (estimate)`,
    `skill ${SHARED_NAME}: about 80 tokens (estimate)`,
  ]);
  assertNoUnloadActionsInSection(afterKnown.view.body[0], "after known");

  const afterUnknown = controller.handle({
    action: [BROWSE_OTHER_ITEMS_ACTION],
    expanded: ["true"],
    kind: ["any"],
    size: ["unknown"],
  });
  assert.equal(afterUnknown.accepted, true);
  assert.equal(afterUnknown.totalCount, 3);
  assert.equal(afterUnknown.visibleCount, 1);
  assert.equal(
    afterUnknown.view.announcement,
    "Showing 1 of 3 external items.",
  );
  assert.deepEqual(collectListItems(afterUnknown.view.body[0]), [
    `tool ${SHARED_NAME}: Size not known`,
  ]);
  assertNoUnloadActionsInSection(afterUnknown.view.body[0], "after unknown");

  // Collapsing hides all rows without adding unload actions.
  const collapsed = controller.handle({
    action: [BROWSE_OTHER_ITEMS_ACTION],
    expanded: ["false"],
  });
  assert.equal(collapsed.accepted, true);
  assert.equal(collapsed.navigation.expanded, false);
  assert.deepEqual(collectListItems(collapsed.view.body[0]), []);
  assert.equal(
    collapsed.view.announcement,
    "Inventory details hidden. 3 external items in report.",
  );
  assertNoUnloadActionsInSection(collapsed.view.body[0], "collapsed");

  // Combining loaded view + corrections section keeps score, unload forms, and announcement intact.
  const baseView = loadedItemsView(snapshot);
  const baseForms = extractForms(renderNodes(baseView.body));
  assert.equal(baseForms.length, 1);
  assert.match(baseForms[0], new RegExp(`value="${LOADED_TOOL_ID}"`));

  const combined = withOtherItemSizeCorrectionsSection(baseView, comparison);
  const withAnnounce = appendOtherItemsAnnouncement(
    combined,
    previousReport,
    currentReport,
    snapshot,
    snapshot,
  );
  assert.equal(withAnnounce.announcement, baseView.announcement);
  assert.deepEqual(withAnnounce.body[0], baseView.body[0]);
  assert.deepEqual(computeScore(snapshot), baselineScore);

  const correctionsNode = withAnnounce.body.at(-1);
  assertCorrectionsSectionIsReadOnly(correctionsNode);
  const correctionsHtml = renderNodes([correctionsNode]);
  assert.match(
    correctionsHtml,
    /No unambiguous size corrections could be computed because some labels are repeated\./,
  );
  assert.match(
    correctionsHtml,
    new RegExp(
      `tool ${SHARED_NAME}: ambiguous repeated label \\(2 entries before, 2 entries now\\); not matched automatically`,
    ),
  );
  assert.doesNotMatch(
    correctionsHtml,
    new RegExp(`skill ${SHARED_NAME}`),
    "unchanged same-named skill must not be mislabeled as ambiguous",
  );
  assert.doesNotMatch(
    correctionsHtml,
    new RegExp(LOADED_TOOL_NAME),
    "separately loaded Tool Belts item must stay excluded from corrections",
  );

  const update = renderUpdate(withAnnounce);
  const page = renderPage(withAnnounce);
  assert.equal(extractMain(page), update.main);
  assert.equal(extractAnnouncement(page), update.announcement ?? "");
  assert.deepEqual(extractForms(update.main), baseForms);
});

test("offsetting corrections across known and unknown filters attribute only unique labels while global totals stay fixed", () => {
  const { snapshot, score: baselineScore } = makeSnapshot();

  const previousReport = freezeReport([
    { kind: "tool", name: SHARED_NAME, tokens: null },
    { kind: "tool", name: SHARED_NAME, tokens: 120 },
    { kind: "skill", name: SHARED_NAME, tokens: null },
    { kind: "tool", name: "unique-tool", tokens: 100 },
    { kind: "tool", name: LOADED_TOOL_NAME, tokens: 300 },
  ]);
  const currentReport = freezeReport([
    { kind: "tool", name: SHARED_NAME, tokens: 120 },
    { kind: "tool", name: SHARED_NAME, tokens: null },
    { kind: "skill", name: SHARED_NAME, tokens: 100 },
    { kind: "tool", name: "unique-tool", tokens: null },
    { kind: "tool", name: LOADED_TOOL_NAME, tokens: 300 },
  ]);

  const filteredPrevious = filterOtherItems(previousReport, snapshot);
  const filteredCurrent = filterOtherItems(currentReport, snapshot);
  const comparison = compareOtherItemSizeCorrections(
    filteredPrevious,
    filteredCurrent,
  );

  assert.equal(comparison.status, "corrected");
  assert.equal(comparison.inventoryUnchanged, true);
  assert.equal(comparison.hasChanges, true);
  assert.equal(comparison.unchangedCount, 0);
  assert.deepEqual(comparison.corrections, [
    {
      kind: "skill",
      name: SHARED_NAME,
      change: "newly-known",
      previousTokens: null,
      currentTokens: 100,
      deltaTokens: null,
    },
    {
      kind: "tool",
      name: "unique-tool",
      change: "no-longer-reported",
      previousTokens: 100,
      currentTokens: null,
      deltaTokens: null,
    },
  ]);
  assert.deepEqual(comparison.ambiguous, [
    {
      kind: "tool",
      name: SHARED_NAME,
      previousCount: 2,
      currentCount: 2,
      previousTokens: [120, null],
      currentTokens: [120, null],
    },
  ]);
  assert.deepEqual(comparison.totals, {
    previousCount: 4,
    currentCount: 4,
    previousKnownTokens: 220,
    currentKnownTokens: 220,
    knownTokenDelta: 0,
    previousUnknownSizes: 2,
    currentUnknownSizes: 2,
    unknownSizeDelta: 0,
  });

  // Global summary announcement cannot distinguish these offsetting revisions.
  assert.equal(
    announceOtherItemsChange(previousReport, currentReport, snapshot, snapshot),
    null,
  );

  // Filtered navigation reflects the rows crossing between known and unknown.
  const skillKnownController = createOtherItemsBrowseController({
    report: previousReport,
    snapshot,
    navigation: { kind: "skill", size: "known", expanded: true },
  });
  const skillKnownBefore = skillKnownController.current();
  assert.equal(skillKnownBefore.totalCount, 4);
  assert.equal(skillKnownBefore.visibleCount, 0);
  assert.equal(
    skillKnownBefore.view.announcement,
    "Showing 0 of 4 external items. No items match these filters.",
  );
  assert.deepEqual(collectListItems(skillKnownBefore.view.body[0]), []);

  const skillKnownAfter = skillKnownController.update({
    report: currentReport,
  });
  assert.equal(skillKnownAfter.totalCount, 4);
  assert.equal(skillKnownAfter.visibleCount, 1);
  assert.equal(
    skillKnownAfter.view.announcement,
    "Showing 1 of 4 external items.",
  );
  assert.deepEqual(collectListItems(skillKnownAfter.view.body[0]), [
    `skill ${SHARED_NAME}: about 100 tokens (estimate)`,
  ]);
  assertNoUnloadActionsInSection(skillKnownAfter.view.body[0], "skill known");

  // Switching to unknown tools reveals unique-tool moving in alongside one ambiguous tool.
  const toolUnknownAfter = skillKnownController.handle({
    action: [BROWSE_OTHER_ITEMS_ACTION],
    expanded: ["true"],
    kind: ["tool"],
    size: ["unknown"],
  });
  assert.equal(toolUnknownAfter.totalCount, 4);
  assert.equal(toolUnknownAfter.visibleCount, 2);
  assert.deepEqual(collectListItems(toolUnknownAfter.view.body[0]), [
    `tool ${SHARED_NAME}: Size not known`,
    "tool unique-tool: Size not known",
  ]);
  assertNoUnloadActionsInSection(toolUnknownAfter.view.body[0], "tool unknown");

  // Invalid filter action is refused without altering navigation or visible rows.
  const rejected = skillKnownController.handle({
    action: [BROWSE_OTHER_ITEMS_ACTION],
    expanded: ["true"],
    kind: ["tool"],
    size: ["bogus"],
  });
  assert.equal(rejected.accepted, false);
  assert.equal(rejected.reason, "invalid-size");
  assert.deepEqual(rejected.navigation, {
    kind: "tool",
    size: "unknown",
    expanded: true,
  });
  assert.equal(rejected.visibleCount, 2);
  assert.equal(
    rejected.view.announcement,
    "Could not update external inventory view: invalid size.",
  );

  // Rendered corrections section lists both attributed changes and keeps repeated tools ambiguous.
  const section = otherItemSizeCorrectionsSection(comparison);
  assertCorrectionsSectionIsReadOnly(section);
  const html = renderNodes([section]);
  assert.match(html, /Size corrections: 1 newly known, 1 no longer reported\./);
  assert.match(
    html,
    /Total known estimate is unchanged \(about 220 tokens\)\./,
  );
  assert.match(
    html,
    new RegExp(
      `skill ${SHARED_NAME}: size now known — about 100 tokens \\(estimate\\) \\(was Size not known\\)`,
    ),
  );
  assert.match(
    html,
    /tool unique-tool: size no longer reported \(was about 100 tokens \(estimate\)\)/,
  );
  assert.match(
    html,
    new RegExp(
      `tool ${SHARED_NAME}: ambiguous repeated label \\(2 entries before, 2 entries now\\); not matched automatically`,
    ),
  );
  assert.deepEqual(computeScore(snapshot), baselineScore);
});

test("measured zero remains visible under known sizes, excluded from unknown sizes, and never gets unload actions", () => {
  const { snapshot, score: baselineScore } = makeSnapshot();

  const previousReport = freezeReport([
    { kind: "tool", name: SHARED_NAME, tokens: null },
    { kind: "tool", name: SHARED_NAME, tokens: 120 },
    { kind: "skill", name: SHARED_NAME, tokens: 0 },
    { kind: "tool", name: "zero-tool", tokens: null },
    { kind: "tool", name: LOADED_TOOL_NAME, tokens: 300 },
  ]);
  const currentReport = freezeReport([
    { kind: "tool", name: SHARED_NAME, tokens: 120 },
    { kind: "tool", name: SHARED_NAME, tokens: null },
    { kind: "skill", name: SHARED_NAME, tokens: null },
    { kind: "tool", name: "zero-tool", tokens: 0 },
    { kind: "tool", name: LOADED_TOOL_NAME, tokens: 300 },
  ]);

  const filteredPrevious = filterOtherItems(previousReport, snapshot);
  const filteredCurrent = filterOtherItems(currentReport, snapshot);
  const comparison = compareOtherItemSizeCorrections(
    filteredPrevious,
    filteredCurrent,
  );

  assert.equal(comparison.status, "corrected");
  assert.equal(comparison.totals.previousCount, 4);
  assert.equal(comparison.totals.currentCount, 4);
  assert.equal(comparison.totals.previousKnownTokens, 120);
  assert.equal(comparison.totals.currentKnownTokens, 120);
  assert.equal(comparison.totals.previousUnknownSizes, 2);
  assert.equal(comparison.totals.currentUnknownSizes, 2);
  assert.deepEqual(comparison.corrections, [
    {
      kind: "skill",
      name: SHARED_NAME,
      change: "no-longer-reported",
      previousTokens: 0,
      currentTokens: null,
      deltaTokens: null,
    },
    {
      kind: "tool",
      name: "zero-tool",
      change: "newly-known",
      previousTokens: null,
      currentTokens: 0,
      deltaTokens: null,
    },
  ]);
  assert.deepEqual(comparison.ambiguous, [
    {
      kind: "tool",
      name: SHARED_NAME,
      previousCount: 2,
      currentCount: 2,
      previousTokens: [120, null],
      currentTokens: [120, null],
    },
  ]);
  assert.equal(
    announceOtherItemsChange(previousReport, currentReport, snapshot, snapshot),
    null,
  );

  // Known filter keeps measured zero visible before and after the swap.
  const knownBefore = otherItemsReportNavigationView(previousReport, snapshot, {
    kind: "any",
    size: "known",
    expanded: true,
  });
  assert.deepEqual(collectListItems(knownBefore.body[0]), [
    `tool ${SHARED_NAME}: about 120 tokens (estimate)`,
    `skill ${SHARED_NAME}: about 0 tokens (estimate)`,
  ]);
  assertNoUnloadActionsInSection(knownBefore.body[0], "zero known before");

  const knownAfter = otherItemsReportNavigationView(currentReport, snapshot, {
    kind: "any",
    size: "known",
    expanded: true,
  });
  assert.deepEqual(collectListItems(knownAfter.body[0]), [
    `tool ${SHARED_NAME}: about 120 tokens (estimate)`,
    "tool zero-tool: about 0 tokens (estimate)",
  ]);
  assertNoUnloadActionsInSection(knownAfter.body[0], "zero known after");

  // Unknown filter never treats a measured zero as unknown.
  const unknownAfter = otherItemsReportNavigationView(currentReport, snapshot, {
    kind: "any",
    size: "unknown",
    expanded: true,
  });
  assert.deepEqual(collectListItems(unknownAfter.body[0]), [
    `tool ${SHARED_NAME}: Size not known`,
    `skill ${SHARED_NAME}: Size not known`,
  ]);
  assertNoUnloadActionsInSection(unknownAfter.body[0], "zero unknown after");

  // Rendered corrections preserve "about 0 tokens (estimate)" wording.
  const correctionsHtml = renderNodes([
    otherItemSizeCorrectionsSection(comparison),
  ]);
  assert.match(
    correctionsHtml,
    new RegExp(
      `skill ${SHARED_NAME}: size no longer reported \\(was about 0 tokens \\(estimate\\)\\)`,
    ),
  );
  assert.match(
    correctionsHtml,
    /tool zero-tool: size now known — about 0 tokens \(estimate\) \(was Size not known\)/,
  );
  assert.doesNotMatch(correctionsHtml, new RegExp(LOADED_TOOL_NAME));

  // readOtherItemsBrowseAction accepts the form values and rejects extra/unknown fields.
  const parsed = readOtherItemsBrowseAction(
    {
      action: [BROWSE_OTHER_ITEMS_ACTION],
      expanded: ["true"],
      size: ["known"],
    },
    { kind: "tool", size: "any", expanded: false },
  );
  assert.deepEqual(parsed, {
    ok: true,
    navigation: { kind: "tool", size: "known", expanded: true },
  });

  // Load score remains unchanged throughout.
  assert.deepEqual(computeScore(snapshot), baselineScore);
});
