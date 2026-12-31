import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";
import { loadedItemsWithOtherView } from "../packages/picker/src/other-usage-summary.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const loadInput = {
  items: Array.from({ length: 20 }, () => ({
    kind: "tool",
    tokens: 900,
    loaded: true,
  })),
  totalContext: 200_000,
};

const managedRows = loadInput.items.map((item, index) => ({
  id: `managed-${index}`,
  kind: item.kind,
  name: `managed tool ${index}`,
  tokens: item.tokens,
}));

const outsideReport = {
  supported: true,
  items: [
    { kind: "skill", name: "outside-known", tokens: 240 },
    { kind: "tool", name: "outside-zero", tokens: 0 },
    { kind: "skill", name: "outside-unknown", tokens: null },
  ],
};

function memoryFile() {
  let content;
  return {
    get content() {
      return content;
    },
    async read() {
      return content;
    },
    async replace(text) {
      content = text;
    },
  };
}

function viewFor(state, report) {
  const snapshot = {
    loaded: managedRows,
    staying: [],
    warning: state.warning,
  };
  return loadedItemsWithOtherView(snapshot, report);
}

function sectionHtml(view, heading) {
  const section = view.body.find((node) =>
    node.children?.some(
      (child) => child.tag === "h2" && child.children[0] === heading,
    ),
  );
  assert.ok(section, `Expected section: ${heading}`);
  return renderNodes([section]);
}

function renderedActions(view) {
  return renderNodes(view.body).match(/<form\b[^]*?<\/form>/g) ?? [];
}

function assertManagedWarning(view, state) {
  const html = renderNodes(view.body);
  assert.match(
    html,
    new RegExp(
      `<strong>[^<]*${state.warning.label}[^<]*</strong> ${state.score.display}`,
    ),
  );
  assert.equal(state.warning.score, state.score.display);
}

test("outside inventory stays fixed through score settings reset and unavailable reporting", async () => {
  const file = memoryFile();
  const flow = createScorePreferencesFlow({
    file,
    loadInput,
    estimate: true,
    personPresent: true,
  });

  const initial = await flow.open();
  const custom = await flow.handle({
    action: ["save-levels"],
    warning: ["10"],
    slowDown: ["20"],
    strongWarning: ["30"],
    multiplier: ["5"],
  });
  assert.equal(custom.warning.level, "strong-warning");
  const customView = viewFor(custom, outsideReport);
  const managedOnlyCustomView = viewFor(custom, undefined);
  const outsideHtml = sectionHtml(customView, "Not loaded by Tool Belts");
  assert.match(
    outsideHtml,
    /3 items: about 240 tokens \(estimate\), plus 1 item of unknown size/,
  );
  assert.match(
    outsideHtml,
    /skill outside-known: about 240 tokens \(estimate\)/,
  );
  assert.match(outsideHtml, /tool outside-zero: about 0 tokens \(estimate\)/);
  assert.match(outsideHtml, /skill outside-unknown: Size not known/);
  assert.deepEqual(
    renderedActions(customView),
    renderedActions(managedOnlyCustomView),
  );
  assert.equal(renderedActions(customView).length, managedRows.length);
  assertManagedWarning(customView, custom);

  const restored = await flow.handle({ action: ["reset-levels"] });
  assert.deepEqual(restored.settings, DEFAULT_SCORE_SETTINGS);
  assert.deepEqual(JSON.parse(file.content), DEFAULT_SCORE_SETTINGS);
  assert.equal(restored.warning.level, initial.warning.level);
  assert.equal(restored.score.display, initial.score.display);

  const restoredView = viewFor(restored, outsideReport);
  const restoredManagedOnlyView = viewFor(restored, undefined);
  const restoredOutsideHtml = sectionHtml(
    restoredView,
    "Not loaded by Tool Belts",
  );
  assert.equal(restoredOutsideHtml, outsideHtml);
  assert.deepEqual(
    renderedActions(restoredView),
    renderedActions(restoredManagedOnlyView),
  );
  assertManagedWarning(restoredView, restored);
  assert.notEqual(custom.warning.level, restored.warning.level);

  const unavailableView = viewFor(restored, {
    supported: false,
    reason: "synthetic report unavailable",
  });
  const unavailableManagedOnlyView = viewFor(restored, undefined);
  assert.match(
    sectionHtml(unavailableView, "Not loaded by Tool Belts"),
    /This agent does not report them: synthetic report unavailable/,
  );
  assert.deepEqual(
    renderedActions(unavailableView),
    renderedActions(unavailableManagedOnlyView),
  );
  assertManagedWarning(unavailableView, restored);
});
