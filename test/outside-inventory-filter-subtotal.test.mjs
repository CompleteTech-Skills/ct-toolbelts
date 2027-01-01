import test from "node:test";
import assert from "node:assert/strict";
import { otherItemsReportNavigationView } from "../packages/picker/src/other-items-report-navigation.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const warning = {
  score: "31",
  level: "warning",
  label: "Warning",
  symbol: "!",
  message: "Results may suffer.",
  note: "Estimate.",
  confirm: "none",
};

const row = (id, kind, name, tokens = 10) => ({ id, kind, name, tokens });
const snapshot = (loaded = [], staying = [], currentWarning = warning) => ({
  loaded,
  staying,
  warning: currentWarning,
});

function html(view) {
  return renderNodes(view.body);
}

test("shows filtered subtotal distinctly from whole-inventory total for mixed skills and tools", () => {
  const report = {
    supported: true,
    items: [
      { kind: "skill", name: "alpha-skill", tokens: 300 },
      { kind: "skill", name: "beta-skill", tokens: null },
      { kind: "tool", name: "gamma-tool", tokens: 120 },
      { kind: "tool", name: "delta-tool", tokens: 80 },
      { kind: "tool", name: "epsilon-tool", tokens: null },
    ],
  };

  const allView = html(
    otherItemsReportNavigationView(report, snapshot(), {
      kind: "any",
      size: "any",
      expanded: true,
    }),
  );
  assert.match(
    allView,
    /Partial report, 5 items: about 500 tokens \(estimate\), plus 2 items of unknown size/,
  );
  assert.match(
    allView,
    /Showing 5 items\. Filtered subtotal: about 500 tokens \(estimate\), plus 2 items of unknown size/,
  );

  const skillView = html(
    otherItemsReportNavigationView(report, snapshot(), {
      kind: "skill",
      size: "any",
      expanded: true,
    }),
  );
  assert.match(
    skillView,
    /Partial report, 5 items: about 500 tokens \(estimate\), plus 2 items of unknown size/,
  );
  assert.match(
    skillView,
    /Showing 2 items\. Filtered subtotal: about 300 tokens \(estimate\), plus 1 item of unknown size/,
  );

  const toolKnownView = html(
    otherItemsReportNavigationView(report, snapshot(), {
      kind: "tool",
      size: "known",
      expanded: true,
    }),
  );
  assert.match(
    toolKnownView,
    /Partial report, 5 items: about 500 tokens \(estimate\), plus 2 items of unknown size/,
  );
  assert.match(
    toolKnownView,
    /Showing 2 items\. Filtered subtotal: about 200 tokens \(estimate\)/,
  );
  assert.doesNotMatch(toolKnownView, /Filtered subtotal:.*unknown size/);
});

test("reports Size not known when visible items only have unknown sizes", () => {
  const report = {
    supported: true,
    items: [
      { kind: "skill", name: "known-skill", tokens: 250 },
      { kind: "tool", name: "unknown-tool-a", tokens: null },
      { kind: "tool", name: "unknown-tool-b", tokens: null },
    ],
  };

  const rendered = html(
    otherItemsReportNavigationView(report, snapshot(), {
      kind: "tool",
      size: "unknown",
      expanded: true,
    }),
  );
  assert.match(
    rendered,
    /Partial report, 3 items: about 250 tokens \(estimate\), plus 2 items of unknown size/,
  );
  assert.match(rendered, /Showing 2 items\. Filtered subtotal: Size not known/);
  assert.doesNotMatch(rendered, /Filtered subtotal: about 0 tokens/);

  const allUnknown = html(
    otherItemsReportNavigationView(
      {
        supported: true,
        items: [{ kind: "skill", name: "mystery", tokens: null }],
      },
      snapshot(),
      { expanded: true },
    ),
  );
  assert.match(allUnknown, /Partial report, 1 item: Size not known/);
  assert.match(
    allUnknown,
    /Showing 1 item\. Filtered subtotal: Size not known/,
  );
});

test("preserves a known zero token estimate alone and alongside unknown sizes", () => {
  const report = {
    supported: true,
    items: [
      { kind: "skill", name: "zero-skill", tokens: 0 },
      { kind: "tool", name: "unknown-tool", tokens: null },
      { kind: "tool", name: "sized-tool", tokens: 90 },
    ],
  };

  const zeroOnly = html(
    otherItemsReportNavigationView(report, snapshot(), {
      kind: "skill",
      size: "known",
      expanded: true,
    }),
  );
  assert.match(
    zeroOnly,
    /Partial report, 3 items: about 90 tokens \(estimate\), plus 1 item of unknown size/,
  );
  assert.match(
    zeroOnly,
    /Showing 1 item\. Filtered subtotal: about 0 tokens \(estimate\)/,
  );
  assert.doesNotMatch(zeroOnly, /Filtered subtotal: Size not known/);

  const zeroAndUnknown = html(
    otherItemsReportNavigationView(
      {
        supported: true,
        items: [
          { kind: "skill", name: "zero-skill", tokens: 0 },
          { kind: "tool", name: "unknown-tool", tokens: null },
        ],
      },
      snapshot(),
      { kind: "any", size: "any", expanded: true },
    ),
  );
  assert.match(
    zeroAndUnknown,
    /Partial report, 2 items: about 0 tokens \(estimate\), plus 1 item of unknown size/,
  );
  assert.match(
    zeroAndUnknown,
    /Showing 2 items\. Filtered subtotal: about 0 tokens \(estimate\), plus 1 item of unknown size/,
  );
});

test("shows no filtered subtotal for empty matches while keeping the whole-inventory estimate", () => {
  const report = {
    supported: true,
    items: [
      { kind: "skill", name: "known-skill", tokens: 150 },
      { kind: "tool", name: "known-tool", tokens: 50 },
    ],
  };

  const rendered = html(
    otherItemsReportNavigationView(report, snapshot(), {
      kind: "skill",
      size: "unknown",
      expanded: true,
    }),
  );
  assert.match(
    rendered,
    /Partial report, 2 items: about 200 tokens \(estimate\)/,
  );
  assert.match(rendered, /No items match these filters\./);
  assert.doesNotMatch(rendered, /Filtered subtotal:/);
});

test("toggling expanded and filters updates only the filtered subtotal", () => {
  const report = {
    supported: true,
    items: [
      { kind: "skill", name: "s1", tokens: 100 },
      { kind: "tool", name: "t1", tokens: 400 },
    ],
  };

  const collapsed = html(
    otherItemsReportNavigationView(report, snapshot(), {
      kind: "tool",
      size: "known",
      expanded: false,
    }),
  );
  assert.match(
    collapsed,
    /Partial report, 2 items: about 500 tokens \(estimate\)/,
  );
  assert.doesNotMatch(collapsed, /Filtered subtotal:/);

  const expandedTool = html(
    otherItemsReportNavigationView(report, snapshot(), {
      kind: "tool",
      size: "known",
      expanded: true,
    }),
  );
  assert.match(
    expandedTool,
    /Partial report, 2 items: about 500 tokens \(estimate\)/,
  );
  assert.match(
    expandedTool,
    /Showing 1 item\. Filtered subtotal: about 400 tokens \(estimate\)/,
  );

  const expandedSkill = html(
    otherItemsReportNavigationView(report, snapshot(), {
      kind: "skill",
      size: "any",
      expanded: true,
    }),
  );
  assert.match(
    expandedSkill,
    /Partial report, 2 items: about 500 tokens \(estimate\)/,
  );
  assert.match(
    expandedSkill,
    /Showing 1 item\. Filtered subtotal: about 100 tokens \(estimate\)/,
  );
});

test("excludes loaded and retained Tool Belts items from both totals and adds no unload actions", () => {
  const current = snapshot(
    [row("loaded-1", "skill", "shared", 25)],
    [row("staying-1", "tool", "retained", 40)],
    structuredClone(warning),
  );
  const warningBefore = structuredClone(current.warning);
  const loadedBefore = structuredClone(current.loaded);
  const stayingBefore = structuredClone(current.staying);

  const report = {
    supported: true,
    items: [
      { kind: "skill", name: "shared", tokens: 900 },
      { kind: "tool", name: "shared", tokens: 300 },
      { kind: "tool", name: "retained", tokens: 700 },
      { kind: "skill", name: "outside-skill", tokens: 120 },
      { kind: "tool", name: "outside-unknown", tokens: null },
    ],
  };

  const rendered = html(
    otherItemsReportNavigationView(report, current, {
      kind: "tool",
      size: "any",
      expanded: true,
    }),
  );

  assert.match(
    rendered,
    /Partial report, 3 items: about 420 tokens \(estimate\), plus 1 item of unknown size/,
  );
  assert.match(
    rendered,
    /Showing 2 items\. Filtered subtotal: about 300 tokens \(estimate\), plus 1 item of unknown size/,
  );
  assert.match(rendered, /tool shared: about 300 tokens/);
  assert.doesNotMatch(rendered, /skill shared:/);
  assert.doesNotMatch(rendered, /tool retained:/);
  assert.doesNotMatch(rendered, /value="unload"/i);
  assert.doesNotMatch(rendered, /<button[^>]*>Unload/i);
  assert.deepEqual(current.warning, warningBefore);
  assert.deepEqual(current.loaded, loadedBefore);
  assert.deepEqual(current.staying, stayingBefore);
});
