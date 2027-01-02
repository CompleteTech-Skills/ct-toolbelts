import test from "node:test";
import assert from "node:assert/strict";
import { loadedItemsView } from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { scoreWarningText } from "../packages/picker/src/score-warning.ts";
import {
  loadedItemsWithSizeConcentration,
  summarizeUnloadSizeConcentration,
  unloadSizeConcentrationSection,
} from "../packages/picker/src/unload-size-concentration.ts";
import { explainUnloadSizeInversion } from "../packages/picker/src/unload-size-inversion.ts";

function makeWarning(overrides = {}) {
  return {
    score: "64",
    level: "warning",
    label: "Warning",
    symbol: "!",
    message: "Results may suffer with this much loaded.",
    note: "Estimate: item sizes are estimated.",
    confirm: "none",
    ...overrides,
  };
}

function makeRow(id, kind, name, tokens) {
  return { id, kind, name, tokens };
}

function deepFreeze(value) {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
  return value;
}

function makeSnapshot(loaded, staying = [], warning = makeWarning()) {
  return deepFreeze({
    loaded: loaded.map((entry) => ({ ...entry })),
    staying: staying.map((entry) => ({ ...entry })),
    warning: { ...warning },
  });
}

function compareStringsCodeUnit(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

// Independent reference ordering and aggregation without calling picker helpers.
function independentlyEnumerateSnapshot(snapshot) {
  const orderRows = (rows) =>
    rows
      .map((entry) => ({ ...entry }))
      .sort((a, b) => {
        if (a.tokens !== b.tokens) return b.tokens - a.tokens;
        const byName = compareStringsCodeUnit(a.name, b.name);
        if (byName !== 0) return byName;
        return compareStringsCodeUnit(a.id, b.id);
      });

  const loadedOrdered = orderRows(snapshot.loaded);
  const stayingOrdered = orderRows(snapshot.staying);

  const tally = (rows) => {
    const byKind = { skill: 0, tool: 0 };
    for (const entry of rows) {
      byKind[entry.kind] += entry.tokens;
    }
    return { byKind, total: byKind.skill + byKind.tool };
  };

  const loadedTotals = tally(loadedOrdered);
  const stayingTotals = tally(stayingOrdered);
  const maxLoadedTokens =
    loadedOrdered.length === 0 ? null : loadedOrdered[0].tokens;
  const leaders =
    maxLoadedTokens === null
      ? []
      : loadedOrdered
          .filter((entry) => entry.tokens === maxLoadedTokens)
          .map((entry) => ({
            ...entry,
            percentOfLoaded:
              loadedTotals.total === 0
                ? null
                : Math.round((entry.tokens / loadedTotals.total) * 1000) / 10,
          }));

  const formatLine = (entry) =>
    `${entry.kind}: ${entry.name} — about ${entry.tokens} tokens (estimate)`;

  return {
    loadedOrdered,
    stayingOrdered,
    loadedByKind: loadedTotals.byKind,
    stayingByKind: stayingTotals.byKind,
    loadedTotal: loadedTotals.total,
    stayingTotal: stayingTotals.total,
    leaders,
    loadedLines: loadedOrdered.map(formatLine),
    stayingLines: stayingOrdered.map(formatLine),
  };
}

// Independently enumerate every unordered surviving pair whose relative order inverted.
function independentlyEnumeratePairOrderChanges(beforeOrdered, afterOrdered) {
  const beforeIndex = new Map(
    beforeOrdered.map((entry, idx) => [entry.id, idx]),
  );
  const afterIndex = new Map(afterOrdered.map((entry, idx) => [entry.id, idx]));
  const survivorIds = [...beforeIndex.keys()].filter((id) =>
    afterIndex.has(id),
  );
  const inverted = [];

  for (let i = 0; i < survivorIds.length; i += 1) {
    for (let j = i + 1; j < survivorIds.length; j += 1) {
      const firstId = survivorIds[i];
      const secondId = survivorIds[j];
      const beforeFirstEarlier =
        beforeIndex.get(firstId) < beforeIndex.get(secondId);
      const afterFirstEarlier =
        afterIndex.get(firstId) < afterIndex.get(secondId);
      if (beforeFirstEarlier !== afterFirstEarlier) {
        inverted.push(
          beforeFirstEarlier
            ? { earlierBefore: firstId, earlierAfter: secondId }
            : { earlierBefore: secondId, earlierAfter: firstId },
        );
      }
    }
  }
  return inverted;
}

function collectElements(node, tag, found = []) {
  if (!node || typeof node !== "object") return found;
  if (node.tag === tag) found.push(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectElements(child, tag, found);
  }
  return found;
}

function textContent(node) {
  if (typeof node === "string") return node;
  if (!node || typeof node !== "object" || !Array.isArray(node.children)) {
    return "";
  }
  return node.children.map(textContent).join("");
}

function findSectionByHeading(view, heading) {
  return view.body.find((node) =>
    collectElements(node, "h2").some((h2) => textContent(h2) === heading),
  );
}

function findSectionByAriaLabel(view, label) {
  return view.body.find(
    (node) =>
      node &&
      typeof node === "object" &&
      node.tag === "section" &&
      node.attrs["aria-label"] === label,
  );
}

function extractFormValues(form) {
  const values = {};
  for (const input of collectElements(form, "input")) {
    const name = input.attrs.name;
    if (typeof name !== "string") continue;
    values[name] = String(input.attrs.value ?? "");
  }
  return values;
}

function extractUnloadTargets(nodes) {
  const targets = [];
  for (const node of nodes) {
    for (const form of collectElements(node, "form")) {
      const values = extractFormValues(form);
      if (values.action === "unload") {
        targets.push(values.item);
      }
    }
  }
  return targets;
}

function extractLoadedListRows(view) {
  const section = findSectionByHeading(view, "Loaded items");
  assert.ok(section, "expected Loaded items section");
  return collectElements(section, "li").map((li) => {
    const span = collectElements(li, "span")[0];
    const form = collectElements(li, "form")[0];
    const values = extractFormValues(form);
    return {
      id: values.item,
      action: values.action,
      text: textContent(span),
    };
  });
}

function extractRetainedListLines(view) {
  const section = findSectionByHeading(view, "Unloaded, but still counting");
  if (!section) return null;
  return {
    section,
    lines: collectElements(section, "li").map((li) => textContent(li)),
  };
}

function formatExpectedConcentrationLines(summary) {
  const loadedLine = `Loaded: skills ${summary.loadedByKind.skill}, tools ${summary.loadedByKind.tool} tokens (estimate)`;
  const stayingLine = `Staying: skills ${summary.stayingByKind.skill}, tools ${summary.stayingByKind.tool} tokens (estimate)`;
  const largestLine =
    summary.leaders.length === 0
      ? "Largest loaded rows: No loaded rows to compare."
      : `Largest loaded rows: ${summary.leaders
          .map((leader) => {
            const share =
              leader.percentOfLoaded === null
                ? "share unavailable because the loaded estimate is zero"
                : `${leader.percentOfLoaded}% of loaded estimate`;
            return `${leader.kind}: ${leader.name}, about ${leader.tokens} tokens, ${share}`;
          })
          .join("; ")}`;
  return { loadedLine, stayingLine, largestLine };
}

function independentlyExpectedInversionText(before, after, unloadedId) {
  const beforeLoadedById = new Map(
    before.loaded.map((entry) => [entry.id, entry]),
  );
  const expanded = after.loaded
    .filter((entry) => {
      const prev = beforeLoadedById.get(entry.id);
      return (
        entry.id !== unloadedId &&
        prev !== undefined &&
        entry.tokens > prev.tokens
      );
    })
    .map((entry) => ({ ...entry }))
    .sort((a, b) => {
      if (a.tokens !== b.tokens) return b.tokens - a.tokens;
      const byName = compareStringsCodeUnit(a.name, b.name);
      if (byName !== 0) return byName;
      return compareStringsCodeUnit(a.id, b.id);
    });
  if (expanded.length === 0) return null;

  const targetBefore = beforeLoadedById.get(unloadedId);
  const targetLabel = targetBefore ? targetBefore.name : unloadedId;
  const stillLoaded = after.loaded.some((entry) => entry.id === unloadedId);
  const stillStaying = after.staying.some((entry) => entry.id === unloadedId);
  const targetText = stillLoaded
    ? `${targetLabel} remains loaded`
    : stillStaying
      ? `${targetLabel} left the loaded list but remains in context`
      : `${targetLabel} disappeared from the loaded list`;

  const changeParts = expanded.map((entry) => {
    const prev = beforeLoadedById.get(entry.id);
    return `${entry.name} (id ${entry.id}) grew from about ${prev.tokens} to about ${entry.tokens} tokens`;
  });
  return `Surviving rows grew after the unload: ${changeParts.join("; ")}. ${targetText}. Refreshed warning: ${scoreWarningText(after.warning)}`;
}

function assertConcentrationSectionMatches(view, independentSummary) {
  const concentrationSection = findSectionByAriaLabel(
    view,
    "Loaded size concentration",
  );
  assert.ok(concentrationSection, "expected Loaded size concentration section");
  assert.deepEqual(collectElements(concentrationSection, "form"), []);
  assert.deepEqual(collectElements(concentrationSection, "button"), []);

  const concentrationText = textContent(concentrationSection);
  const { loadedLine, stayingLine, largestLine } =
    formatExpectedConcentrationLines(independentSummary);
  assert.ok(
    concentrationText.includes(loadedLine),
    `expected "${loadedLine}" in "${concentrationText}"`,
  );
  assert.ok(
    concentrationText.includes(stayingLine),
    `expected "${stayingLine}" in "${concentrationText}"`,
  );
  assert.ok(
    concentrationText.includes(largestLine),
    `expected "${largestLine}" in "${concentrationText}"`,
  );
}

function verifyViewAgainstIndependentOracle({
  before,
  after,
  unloadedId,
  expectedPairInversions,
  expectedInversionText,
  staleScores,
}) {
  const independentBefore = independentlyEnumerateSnapshot(before);
  const independentAfter = independentlyEnumerateSnapshot(after);

  // Check concentration summary against independent enumeration.
  const beforeSummary = summarizeUnloadSizeConcentration(before);
  const afterSummary = summarizeUnloadSizeConcentration(after);

  assert.deepEqual(beforeSummary.largestLoadedRows, independentBefore.leaders);
  assert.deepEqual(beforeSummary.loadedByKind, independentBefore.loadedByKind);
  assert.deepEqual(
    beforeSummary.stayingByKind,
    independentBefore.stayingByKind,
  );
  assert.equal(beforeSummary.loadedTotal, independentBefore.loadedTotal);
  assert.equal(beforeSummary.stayingTotal, independentBefore.stayingTotal);

  assert.deepEqual(afterSummary.largestLoadedRows, independentAfter.leaders);
  assert.deepEqual(afterSummary.loadedByKind, independentAfter.loadedByKind);
  assert.deepEqual(afterSummary.stayingByKind, independentAfter.stayingByKind);
  assert.equal(afterSummary.loadedTotal, independentAfter.loadedTotal);
  assert.equal(afterSummary.stayingTotal, independentAfter.stayingTotal);

  // Render before and after views with the size concentration section.
  const beforeView = loadedItemsWithSizeConcentration(before);
  const afterView = loadedItemsWithSizeConcentration(after);
  const baseAfterView = loadedItemsView(after);

  // Concentration view must preserve the base loaded-items view untouched.
  assert.deepEqual(
    afterView.body.slice(0, baseAfterView.body.length),
    baseAfterView.body,
  );
  assert.deepEqual(
    afterView.body.at(-1),
    unloadSizeConcentrationSection(after),
  );

  // Verify both before and after concentration sections against independent rows.
  assertConcentrationSectionMatches(beforeView, independentBefore);
  assertConcentrationSectionMatches(afterView, independentAfter);

  // Compare rendered loaded row order and pair inversions against independent rows.
  const beforeRenderedRows = extractLoadedListRows(beforeView);
  const afterRenderedRows =
    independentAfter.loadedOrdered.length === 0
      ? []
      : extractLoadedListRows(afterView);

  assert.deepEqual(
    beforeRenderedRows.map((entry) => entry.id),
    independentBefore.loadedOrdered.map((entry) => entry.id),
  );
  assert.deepEqual(
    beforeRenderedRows.map((entry) => entry.text),
    independentBefore.loadedLines,
  );
  assert.deepEqual(
    afterRenderedRows.map((entry) => entry.id),
    independentAfter.loadedOrdered.map((entry) => entry.id),
  );
  assert.deepEqual(
    afterRenderedRows.map((entry) => entry.text),
    independentAfter.loadedLines,
  );

  const renderedPairChanges = independentlyEnumeratePairOrderChanges(
    beforeRenderedRows,
    afterRenderedRows,
  );
  const independentPairChanges = independentlyEnumeratePairOrderChanges(
    independentBefore.loadedOrdered,
    independentAfter.loadedOrdered,
  );
  assert.deepEqual(renderedPairChanges, independentPairChanges);
  assert.deepEqual(renderedPairChanges, expectedPairInversions);

  // Verify the refreshed view shows the current score and not stale scores.
  const warningText = textContent(afterView.body[0]);
  assert.ok(
    warningText.includes(
      `${after.warning.symbol} ${after.warning.label} ${after.warning.score}`,
    ),
    `expected current warning header in "${warningText}"`,
  );
  if (after.warning.message !== null) {
    assert.ok(warningText.includes(after.warning.message));
  }
  if (after.warning.note !== null) {
    assert.ok(warningText.includes(after.warning.note));
  }
  for (const staleScore of staleScores) {
    assert.ok(
      !warningText.includes(staleScore),
      `warning section should not show stale score ${staleScore}`,
    );
  }

  // Verify retained text and that retained-only rows have no unload actions.
  const retained = extractRetainedListLines(afterView);
  if (independentAfter.stayingOrdered.length === 0) {
    assert.equal(retained, null);
  } else {
    assert.ok(retained, "expected Unloaded, but still counting section");
    assert.deepEqual(retained.lines, independentAfter.stayingLines);
    assert.deepEqual(collectElements(retained.section, "form"), []);
    assert.deepEqual(collectElements(retained.section, "button"), []);
  }

  // Verify unload forms across the entire view match loaded rows only.
  const allUnloadTargets = extractUnloadTargets(afterView.body);
  assert.deepEqual(
    allUnloadTargets,
    independentAfter.loadedOrdered.map((entry) => entry.id),
  );
  for (const stayingRow of independentAfter.stayingOrdered) {
    assert.ok(
      !allUnloadTargets.includes(stayingRow.id),
      `retained-only row ${stayingRow.id} must not have an unload action`,
    );
  }

  // Verify survivor inversion explanation against independent derivation and expected text.
  const independentInversionText = independentlyExpectedInversionText(
    before,
    after,
    unloadedId,
  );
  const inversionExplanation = explainUnloadSizeInversion(
    before,
    after,
    unloadedId,
  );
  assert.equal(inversionExplanation, independentInversionText);
  assert.equal(inversionExplanation, expectedInversionText);
  if (inversionExplanation !== null) {
    assert.ok(
      inversionExplanation.endsWith(
        `Refreshed warning: ${scoreWarningText(after.warning)}`,
      ),
    );
    for (const staleScore of staleScores) {
      assert.ok(
        !inversionExplanation.includes(`Refreshed warning: ${staleScore}`),
      );
    }
  }

  return {
    beforeSummary,
    afterSummary,
    beforeHtml: renderNodes(beforeView.body),
    afterHtml: renderNodes(afterView.body),
    inversionExplanation,
  };
}

test("unloading the tied skill retains it in context while one tool survivor drops below the fourth item, invariant to tie order and full removal", async (t) => {
  const tiedSkill = makeRow("skill:brief", "skill", "Briefing", 600);
  const tiedToolAlpha = makeRow("tool:alpha", "tool", "Alpha", 600);
  const tiedToolGamma = makeRow("tool:gamma", "tool", "Gamma", 600);
  const fourthSkill = makeRow("skill:delta", "skill", "Delta", 300);

  const shrunkToolGamma = makeRow("tool:gamma", "tool", "Gamma", 250);
  const grownFourthSkill = makeRow("skill:delta", "skill", "Delta", 450);

  const beforeWarning = makeWarning({ score: "64" });
  const retainedWarning = makeWarning({ score: "58" });
  const removedWarning = makeWarning({
    score: "41",
    level: "good",
    label: "Good",
    symbol: "+",
    message: null,
  });

  const beforeForward = makeSnapshot(
    [tiedSkill, tiedToolAlpha, tiedToolGamma, fourthSkill],
    [],
    beforeWarning,
  );
  const beforeReverseTie = makeSnapshot(
    [tiedToolGamma, tiedToolAlpha, tiedSkill, fourthSkill],
    [],
    beforeWarning,
  );
  const beforeFullyReversed = makeSnapshot(
    [fourthSkill, tiedToolGamma, tiedToolAlpha, tiedSkill],
    [],
    beforeWarning,
  );

  const afterRetainedForward = makeSnapshot(
    [tiedToolAlpha, shrunkToolGamma, grownFourthSkill],
    [tiedSkill],
    retainedWarning,
  );
  const afterRetainedReverse = makeSnapshot(
    [grownFourthSkill, shrunkToolGamma, tiedToolAlpha],
    [tiedSkill],
    retainedWarning,
  );

  const afterFullRemovalForward = makeSnapshot(
    [tiedToolAlpha, shrunkToolGamma, grownFourthSkill],
    [],
    removedWarning,
  );
  const afterFullRemovalReverse = makeSnapshot(
    [grownFourthSkill, shrunkToolGamma, tiedToolAlpha],
    [],
    removedWarning,
  );

  const expectedInversions = [
    { earlierBefore: "tool:gamma", earlierAfter: "skill:delta" },
  ];
  const expectedRetainedExplanation =
    "Surviving rows grew after the unload: Delta (id skill:delta) grew from about 300 to about 450 tokens. Briefing left the loaded list but remains in context. Refreshed warning: 58 Warning Results may suffer with this much loaded. Estimate: item sizes are estimated.";
  const expectedRemovedExplanation =
    "Surviving rows grew after the unload: Delta (id skill:delta) grew from about 300 to about 450 tokens. Briefing disappeared from the loaded list. Refreshed warning: 41 Good Estimate: item sizes are estimated.";

  let retainedForwardResult;
  let removedForwardResult;

  await t.test("retained in context after forward tie presentation", () => {
    retainedForwardResult = verifyViewAgainstIndependentOracle({
      before: beforeForward,
      after: afterRetainedForward,
      unloadedId: tiedSkill.id,
      expectedPairInversions: expectedInversions,
      expectedInversionText: expectedRetainedExplanation,
      staleScores: ["64", "41"],
    });

    assert.deepEqual(
      retainedForwardResult.beforeSummary.largestLoadedRows.map(
        (entry) => entry.id,
      ),
      ["tool:alpha", "skill:brief", "tool:gamma"],
    );
    assert.deepEqual(
      retainedForwardResult.afterSummary.largestLoadedRows.map(
        (entry) => entry.id,
      ),
      ["tool:alpha"],
    );
    assert.deepEqual(retainedForwardResult.afterSummary.loadedByKind, {
      skill: 450,
      tool: 850,
    });
    assert.deepEqual(retainedForwardResult.afterSummary.stayingByKind, {
      skill: 600,
      tool: 0,
    });
  });

  await t.test(
    "same three-way tie presented in reverse order matches forward retained output",
    () => {
      const reverseTieResult = verifyViewAgainstIndependentOracle({
        before: beforeReverseTie,
        after: afterRetainedReverse,
        unloadedId: tiedSkill.id,
        expectedPairInversions: expectedInversions,
        expectedInversionText: expectedRetainedExplanation,
        staleScores: ["64", "41"],
      });
      const fullyReversedResult = verifyViewAgainstIndependentOracle({
        before: beforeFullyReversed,
        after: afterRetainedReverse,
        unloadedId: tiedSkill.id,
        expectedPairInversions: expectedInversions,
        expectedInversionText: expectedRetainedExplanation,
        staleScores: ["64", "41"],
      });

      assert.deepEqual(reverseTieResult, retainedForwardResult);
      assert.deepEqual(fullyReversedResult, retainedForwardResult);
    },
  );

  await t.test(
    "full removal clears staying totals and updates retained text",
    () => {
      removedForwardResult = verifyViewAgainstIndependentOracle({
        before: beforeForward,
        after: afterFullRemovalForward,
        unloadedId: tiedSkill.id,
        expectedPairInversions: expectedInversions,
        expectedInversionText: expectedRemovedExplanation,
        staleScores: ["64", "58"],
      });

      assert.deepEqual(removedForwardResult.afterSummary.stayingByKind, {
        skill: 0,
        tool: 0,
      });
      assert.equal(removedForwardResult.afterSummary.stayingTotal, 0);
      assert.doesNotMatch(
        removedForwardResult.inversionExplanation,
        /remains in context/,
      );
    },
  );

  await t.test(
    "full removal with reverse tie presentation matches forward full removal",
    () => {
      const removedReverseResult = verifyViewAgainstIndependentOracle({
        before: beforeReverseTie,
        after: afterFullRemovalReverse,
        unloadedId: tiedSkill.id,
        expectedPairInversions: expectedInversions,
        expectedInversionText: expectedRemovedExplanation,
        staleScores: ["64", "58"],
      });

      assert.deepEqual(removedReverseResult, removedForwardResult);
    },
  );
});

test("unloading one of the tied tools leaves the skill as sole leader and keeps tool staying totals accurate", async (t) => {
  const tiedSkill = makeRow("skill:brief", "skill", "Briefing", 600);
  const tiedToolAlpha = makeRow("tool:alpha", "tool", "Alpha", 600);
  const tiedToolGamma = makeRow("tool:gamma", "tool", "Gamma", 600);
  const fourthTool = makeRow("tool:delta", "tool", "Delta", 300);

  const shrunkToolGamma = makeRow("tool:gamma", "tool", "Gamma", 200);
  const grownFourthTool = makeRow("tool:delta", "tool", "Delta", 400);

  const beforeWarning = makeWarning({ score: "68" });
  const retainedWarning = makeWarning({ score: "61" });
  const removedWarning = makeWarning({
    score: "44",
    level: "good",
    label: "Good",
    symbol: "+",
    message: null,
  });

  const beforeForward = makeSnapshot(
    [tiedSkill, tiedToolAlpha, tiedToolGamma, fourthTool],
    [],
    beforeWarning,
  );
  const beforeReverse = makeSnapshot(
    [tiedToolGamma, tiedToolAlpha, tiedSkill, fourthTool],
    [],
    beforeWarning,
  );

  const afterRetainedForward = makeSnapshot(
    [tiedSkill, shrunkToolGamma, grownFourthTool],
    [tiedToolAlpha],
    retainedWarning,
  );
  const afterRetainedReverse = makeSnapshot(
    [grownFourthTool, shrunkToolGamma, tiedSkill],
    [tiedToolAlpha],
    retainedWarning,
  );

  const afterRemovedForward = makeSnapshot(
    [tiedSkill, shrunkToolGamma, grownFourthTool],
    [],
    removedWarning,
  );
  const afterRemovedReverse = makeSnapshot(
    [grownFourthTool, shrunkToolGamma, tiedSkill],
    [],
    removedWarning,
  );

  const expectedInversions = [
    { earlierBefore: "tool:gamma", earlierAfter: "tool:delta" },
  ];
  const expectedRetainedExplanation =
    "Surviving rows grew after the unload: Delta (id tool:delta) grew from about 300 to about 400 tokens. Alpha left the loaded list but remains in context. Refreshed warning: 61 Warning Results may suffer with this much loaded. Estimate: item sizes are estimated.";
  const expectedRemovedExplanation =
    "Surviving rows grew after the unload: Delta (id tool:delta) grew from about 300 to about 400 tokens. Alpha disappeared from the loaded list. Refreshed warning: 44 Good Estimate: item sizes are estimated.";

  await t.test(
    "retained tool unload matches across forward and reverse tie order",
    () => {
      const forward = verifyViewAgainstIndependentOracle({
        before: beforeForward,
        after: afterRetainedForward,
        unloadedId: tiedToolAlpha.id,
        expectedPairInversions: expectedInversions,
        expectedInversionText: expectedRetainedExplanation,
        staleScores: ["68", "44"],
      });
      const reverse = verifyViewAgainstIndependentOracle({
        before: beforeReverse,
        after: afterRetainedReverse,
        unloadedId: tiedToolAlpha.id,
        expectedPairInversions: expectedInversions,
        expectedInversionText: expectedRetainedExplanation,
        staleScores: ["68", "44"],
      });

      assert.deepEqual(forward.afterSummary.loadedByKind, {
        skill: 600,
        tool: 600,
      });
      assert.deepEqual(forward.afterSummary.stayingByKind, {
        skill: 0,
        tool: 600,
      });
      assert.deepEqual(
        forward.afterSummary.largestLoadedRows.map((entry) => entry.id),
        ["skill:brief"],
      );
      assert.deepEqual(reverse, forward);
    },
  );

  await t.test(
    "full tool removal matches across forward and reverse tie order",
    () => {
      const forward = verifyViewAgainstIndependentOracle({
        before: beforeForward,
        after: afterRemovedForward,
        unloadedId: tiedToolAlpha.id,
        expectedPairInversions: expectedInversions,
        expectedInversionText: expectedRemovedExplanation,
        staleScores: ["68", "61"],
      });
      const reverse = verifyViewAgainstIndependentOracle({
        before: beforeReverse,
        after: afterRemovedReverse,
        unloadedId: tiedToolAlpha.id,
        expectedPairInversions: expectedInversions,
        expectedInversionText: expectedRemovedExplanation,
        staleScores: ["68", "61"],
      });

      assert.deepEqual(forward.afterSummary.stayingByKind, {
        skill: 0,
        tool: 0,
      });
      assert.deepEqual(reverse, forward);
    },
  );
});

test("pure shrink below the fourth item still inverts pair order while omitting the growth-only inversion explanation", async (t) => {
  const tiedSkill = makeRow("skill:brief", "skill", "Briefing", 600);
  const tiedToolAlpha = makeRow("tool:alpha", "tool", "Alpha", 600);
  const tiedToolGamma = makeRow("tool:gamma", "tool", "Gamma", 600);
  const fourthSkill = makeRow("skill:delta", "skill", "Delta", 300);
  const shrunkToolGamma = makeRow("tool:gamma", "tool", "Gamma", 200);

  const beforeWarning = makeWarning({ score: "64" });
  const retainedWarning = makeWarning({ score: "51" });
  const removedWarning = makeWarning({
    score: "36",
    level: "good",
    label: "Good",
    symbol: "+",
    message: null,
  });

  const beforeForward = makeSnapshot(
    [tiedSkill, tiedToolAlpha, tiedToolGamma, fourthSkill],
    [],
    beforeWarning,
  );
  const beforeReverse = makeSnapshot(
    [tiedToolGamma, tiedToolAlpha, tiedSkill, fourthSkill],
    [],
    beforeWarning,
  );

  const afterRetained = makeSnapshot(
    [tiedToolAlpha, shrunkToolGamma, fourthSkill],
    [tiedSkill],
    retainedWarning,
  );
  const afterRetainedReverse = makeSnapshot(
    [fourthSkill, shrunkToolGamma, tiedToolAlpha],
    [tiedSkill],
    retainedWarning,
  );
  const afterRemoved = makeSnapshot(
    [tiedToolAlpha, shrunkToolGamma, fourthSkill],
    [],
    removedWarning,
  );

  const expectedInversions = [
    { earlierBefore: "tool:gamma", earlierAfter: "skill:delta" },
  ];

  await t.test(
    "retained shrink-only inversion omits growth explanation",
    () => {
      const forward = verifyViewAgainstIndependentOracle({
        before: beforeForward,
        after: afterRetained,
        unloadedId: tiedSkill.id,
        expectedPairInversions: expectedInversions,
        expectedInversionText: null,
        staleScores: ["64", "36"],
      });
      const reverse = verifyViewAgainstIndependentOracle({
        before: beforeReverse,
        after: afterRetainedReverse,
        unloadedId: tiedSkill.id,
        expectedPairInversions: expectedInversions,
        expectedInversionText: null,
        staleScores: ["64", "36"],
      });
      assert.deepEqual(reverse, forward);
    },
  );

  await t.test(
    "full-removal shrink-only inversion omits growth explanation",
    () => {
      verifyViewAgainstIndependentOracle({
        before: beforeForward,
        after: afterRemoved,
        unloadedId: tiedSkill.id,
        expectedPairInversions: expectedInversions,
        expectedInversionText: null,
        staleScores: ["64", "51"],
      });
    },
  );
});

test("retained-only refreshed snapshot shows current score, staying totals, and zero unload actions", () => {
  const tiedSkill = makeRow("skill:brief", "skill", "Briefing", 600);
  const tiedToolAlpha = makeRow("tool:alpha", "tool", "Alpha", 600);
  const tiedToolGamma = makeRow("tool:gamma", "tool", "Gamma", 600);
  const fourthSkill = makeRow("skill:delta", "skill", "Delta", 300);

  const before = makeSnapshot(
    [tiedSkill, tiedToolAlpha, tiedToolGamma, fourthSkill],
    [],
    makeWarning({ score: "64" }),
  );
  const retainedOnlyAfter = makeSnapshot(
    [],
    [tiedSkill, tiedToolAlpha],
    makeWarning({
      score: "29",
      level: "warning",
      label: "Warning",
      symbol: "!",
      message: "Results may suffer with this much loaded.",
    }),
  );

  const result = verifyViewAgainstIndependentOracle({
    before,
    after: retainedOnlyAfter,
    unloadedId: tiedSkill.id,
    expectedPairInversions: [],
    expectedInversionText: null,
    staleScores: ["64"],
  });

  assert.deepEqual(result.afterSummary.loadedByKind, { skill: 0, tool: 0 });
  assert.deepEqual(result.afterSummary.stayingByKind, {
    skill: 600,
    tool: 600,
  });
  assert.deepEqual(result.afterSummary.largestLoadedRows, []);
  assert.doesNotMatch(result.afterHtml, /<form\b/);
  assert.doesNotMatch(result.afterHtml, /<button\b/);
  assert.match(result.afterHtml, /No loaded items\./);
  assert.match(result.afterHtml, /No loaded rows to compare\./);
});
