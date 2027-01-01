import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { loadedItemsView } from "../packages/picker/src/loaded-items.ts";
import { summarizeOtherItems } from "../packages/picker/src/other-items.ts";
import { loadedItemsWithSizeBoundaries } from "../packages/picker/src/other-items-size-boundaries.ts";
import {
  filterOtherItems,
  loadedItemsWithOtherView,
} from "../packages/picker/src/other-usage-summary.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const row = (id, kind, name, tokens) =>
  Object.freeze({ id, kind, name, tokens });

const item = (kind, name, tokens) => Object.freeze({ kind, name, tokens });

function makeWarning(score) {
  return Object.freeze({
    score: score.display,
    level: "good",
    label: "Good",
    symbol: "✓",
    message: "The load is small.",
    note: "Estimate.",
    confirm: "none",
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

function makeSnapshot(loaded, staying) {
  const base = {
    loaded: Object.freeze(loaded),
    staying: Object.freeze(staying),
  };
  const warning = makeWarning(scoreFor(base));
  return Object.freeze({ ...base, warning });
}

function collectTags(node, found = []) {
  if (typeof node === "string") return found;
  found.push(node.tag.toLowerCase());
  for (const child of node.children) {
    collectTags(child, found);
  }
  return found;
}

function assertNoControls(node, label) {
  const forbidden = new Set(["button", "form", "input", "select", "a"]);
  for (const tag of collectTags(node)) {
    assert.equal(forbidden.has(tag), false, `${label}: unexpected <${tag}>`);
  }
  const rendered = renderNodes([node]);
  assert.doesNotMatch(
    rendered,
    /<\/(?:button|form|input|select|a)>|<button\b|<form\b|<input\b|<select\b|<a\b/i,
    `${label}: unexpected interactive HTML`,
  );
  return rendered;
}

const FIXED_REPORT = Object.freeze({
  supported: true,
  items: Object.freeze([
    // Namesake of the former leader (skill alpha) — must stay excluded while active and retained.
    item("skill", "alpha", 900),
    // Repeated name of another kind (tool alpha) — must remain in filtered rows.
    item("tool", "alpha", 350),
    // Namesake of the new leader (tool beta) — must stay excluded while active and retained.
    item("tool", "beta", 600),
    // Repeated name of another kind (skill beta) — stays in filtered rows and ties the new leader (200).
    item("skill", "beta", 200),
    // Clearly above both leaders (500 and 200).
    item("skill", "above-all", 600),
    // Between the former leader (500) and the new leader (200).
    item("tool", "between", 400),
    // Exact tie with the new leader (200), below the former leader (500).
    item("tool", "tie-new", 200),
    // Below both leaders.
    item("skill", "below-all", 100),
    // Unknown size — excluded from above/equal/below and counted separately.
    item("tool", "unknown-item", null),
  ]),
});

const EXPECTED_FILTERED_ITEMS = [
  item("tool", "alpha", 350),
  item("skill", "beta", 200),
  item("skill", "above-all", 600),
  item("tool", "between", 400),
  item("tool", "tie-new", 200),
  item("skill", "below-all", 100),
  item("tool", "unknown-item", null),
];

test("tracks external size comparison as the active leader becomes retained and then no active items remain", () => {
  const formerLeader = row("leader-1", "skill", "alpha", 500);
  const newLeader = row("next-1", "tool", "beta", 200);

  const steps = [
    {
      label: "former leader active",
      snapshot: makeSnapshot([formerLeader, newLeader], []),
      expectedComparison:
        "Largest active item is about 500 tokens. External inventory: 6 known items; 1 above, 0 equal to, and 5 below; plus 1 item of unknown size.",
      expectedUnloadIds: ["leader-1", "next-1"],
    },
    {
      label: "former leader retained, smaller item leads",
      snapshot: makeSnapshot([newLeader], [formerLeader]),
      expectedComparison:
        "Largest active item is about 200 tokens. External inventory: 6 known items; 3 above, 2 equal to, and 1 below; plus 1 item of unknown size.",
      expectedUnloadIds: ["next-1"],
    },
    {
      label: "no active items remain",
      snapshot: makeSnapshot([], [formerLeader, newLeader]),
      expectedComparison:
        "No active loaded items to compare with external sizes.",
      expectedUnloadIds: [],
    },
  ];

  const baselineScore = scoreFor(steps[0].snapshot);
  const reportBefore = structuredClone(FIXED_REPORT);

  for (const step of steps) {
    const snapshotBefore = structuredClone(step.snapshot);
    const filtered = filterOtherItems(FIXED_REPORT, step.snapshot);
    assert.equal(filtered.supported, true, `${step.label}: report supported`);
    assert.deepEqual(
      filtered.items,
      EXPECTED_FILTERED_ITEMS,
      `${step.label}: filtered rows stay identical`,
    );
    assert.deepEqual(
      summarizeOtherItems(filtered.items),
      { count: 7, knownTokens: 1850, unknownSizes: 1 },
      `${step.label}: filtered summary counts stay constant`,
    );

    const viewWithoutReport = loadedItemsView(step.snapshot);
    const viewWithOtherOnly = loadedItemsWithOtherView(
      step.snapshot,
      FIXED_REPORT,
    );
    const viewWithBoundaries = loadedItemsWithSizeBoundaries(
      step.snapshot,
      FIXED_REPORT,
    );

    // Score section and calculated score are identical with or without the outside report.
    assert.deepEqual(
      scoreFor(step.snapshot),
      baselineScore,
      `${step.label}: score unchanged across retention`,
    );
    assert.deepEqual(
      viewWithBoundaries.body[0],
      viewWithoutReport.body[0],
      `${step.label}: warning section matches without report`,
    );
    assert.deepEqual(
      viewWithOtherOnly.body[0],
      viewWithoutReport.body[0],
      `${step.label}: other-view warning section matches without report`,
    );
    assert.deepEqual(
      viewWithBoundaries.announcement,
      viewWithoutReport.announcement,
      `${step.label}: announcement unaffected by outside report`,
    );

    // Separate outside summary section and external size comparison node.
    const otherSection = viewWithBoundaries.body.at(-2);
    const comparisonNode = viewWithBoundaries.body.at(-1);

    const otherHtml = assertNoControls(
      otherSection,
      `${step.label} other section`,
    );
    assert.match(otherHtml, /Not loaded by Tool Belts/);
    assert.match(
      otherHtml,
      /7 items: about 1850 tokens \(estimate\), plus 1 item of unknown size/,
    );
    assert.match(otherHtml, /tool alpha: about 350 tokens \(estimate\)/);
    assert.match(otherHtml, /skill beta: about 200 tokens \(estimate\)/);
    assert.match(otherHtml, /tool unknown-item: Size not known/);
    assert.doesNotMatch(otherHtml, /skill alpha: about 900/);
    assert.doesNotMatch(otherHtml, /tool beta: about 600/);
    assert.match(
      otherHtml,
      /They do not change the load score, and Tool Belts cannot unload them\./,
    );

    const comparisonHtml = assertNoControls(
      comparisonNode,
      `${step.label} comparison line`,
    );
    assert.equal(comparisonNode.tag, "p");
    assert.equal(
      comparisonNode.attrs["aria-label"],
      "External size comparison",
    );
    assert.deepEqual(comparisonNode.children, [step.expectedComparison]);
    assert.match(comparisonHtml, /aria-label="External size comparison"/);
    if (step.expectedUnloadIds.length === 0) {
      assert.doesNotMatch(comparisonHtml, /Largest active item is/);
    }

    // Active Tool Belts unload controls reflect only active items, never external rows.
    const fullHtml = renderNodes(viewWithBoundaries.body);
    for (const id of step.expectedUnloadIds) {
      assert.match(fullHtml, new RegExp(`value="${id}"`));
    }
    const unloadMatches = fullHtml.match(/name="action" value="unload"/g) ?? [];
    assert.equal(
      unloadMatches.length,
      step.expectedUnloadIds.length,
      `${step.label}: unload button count matches active items only`,
    );
    assert.doesNotMatch(
      fullHtml,
      /Unload (?:above-all|between|tie-new|below-all|unknown-item)/,
    );

    // Inputs are never mutated.
    assert.deepEqual(step.snapshot, snapshotBefore);
    assert.deepEqual(FIXED_REPORT, reportBefore);
  }
});

test("unsupported outside report keeps score identical and adds no unload controls", () => {
  const snapshot = makeSnapshot([row("leader-1", "skill", "alpha", 500)], []);
  const unsupported = Object.freeze({
    supported: false,
    reason: "not reported by this agent",
  });

  const withoutReport = loadedItemsView(snapshot);
  const withReport = loadedItemsWithSizeBoundaries(snapshot, unsupported);

  assert.deepEqual(withReport.body[0], withoutReport.body[0]);
  const otherHtml = assertNoControls(
    withReport.body.at(-2),
    "unsupported summary",
  );
  assert.match(
    otherHtml,
    /This agent does not report them: not reported by this agent/,
  );
  const comparisonHtml = assertNoControls(
    withReport.body.at(-1),
    "unsupported comparison",
  );
  assert.match(
    comparisonHtml,
    /Size comparison unavailable because this agent does not report external items\./,
  );
});
