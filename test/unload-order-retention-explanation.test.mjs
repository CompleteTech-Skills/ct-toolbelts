import test from "node:test";
import assert from "node:assert/strict";
import { loadedItemsView } from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  explainUnloadOrderRetention,
  loadedItemsWithUnloadOrderRetention,
  refreshUnloadOrderRetention,
} from "../packages/picker/src/unload-order-retention-explanation.ts";

const warning = {
  score: "65",
  level: "warn",
  label: "Warn",
  symbol: "!",
  message: "Context is getting full.",
  note: null,
  confirm: "none",
};

const row = (id, kind, name, tokens) => ({ id, kind, name, tokens });
const snapshot = (loaded, staying = []) => ({ loaded, staying, warning });

test("explains larger retained rows preceding the first actionable row", () => {
  const current = snapshot(
    [
      row("tool-b", "tool", "Small tool", 200),
      row("tool-a", "tool", "Main tool", 450),
    ],
    [
      row("skill-1", "skill", "Retained guide", 900),
      row("tool-r", "tool", "Old tool", 600),
    ],
  );

  const explanation = explainUnloadOrderRetention(current);
  assert.equal(explanation.status, "retained-before-actionable");
  assert.equal(explanation.firstActionable?.id, "tool-a");
  assert.equal(explanation.precedingRetainedCount, 2);
  assert.equal(explanation.precedingRetainedTokens, 1500);
  assert.equal(explanation.largerRetainedCount, 2);
  assert.equal(explanation.largerRetainedTokens, 1500);
  assert.equal(explanation.tiedPrecedingRetainedCount, 0);
  assert.equal(explanation.tiedPrecedingRetainedTokens, 0);

  const rendered = renderNodes(
    loadedItemsWithUnloadOrderRetention(current).body,
  );
  assert.ok(
    rendered.indexOf("Unload Main tool") <
      rendered.indexOf("Unloaded, but still counting"),
  );
  assert.match(rendered, /Retained rows in a combined largest-first order/);
  assert.match(
    rendered,
    /First actionable row: tool: Main tool — about 450 tokens \(estimate\)/,
  );
  assert.match(
    rendered,
    /In a combined largest-first order, 2 larger retained rows would precede it, still occupying about 1500 tokens \(estimate\)/,
  );
  assert.match(rendered, /do not promise a token reduction/);
});

test("handles a tie at the first actionable row without counting tied retained rows as larger", () => {
  const current = snapshot(
    [
      row("loaded-beta", "tool", "Beta", 500),
      row("loaded-gamma", "skill", "Gamma", 200),
    ],
    [
      row("retained-alpha", "skill", "Alpha", 500),
      row("retained-huge", "tool", "Huge", 800),
    ],
  );

  const explanation = explainUnloadOrderRetention(current);
  assert.equal(explanation.status, "retained-before-actionable");
  assert.equal(explanation.firstActionable?.id, "loaded-beta");
  assert.equal(explanation.precedingRetainedCount, 2);
  assert.equal(explanation.precedingRetainedTokens, 1300);
  assert.equal(explanation.largerRetainedCount, 1);
  assert.equal(explanation.largerRetainedTokens, 800);
  assert.equal(explanation.tiedPrecedingRetainedCount, 1);
  assert.equal(explanation.tiedPrecedingRetainedTokens, 500);

  const rendered = renderNodes(
    loadedItemsWithUnloadOrderRetention(current).body,
  );
  assert.match(
    rendered,
    /In a combined largest-first order, 1 larger retained row would precede it \(about 800 tokens \(estimate\)\)/,
  );
  assert.match(
    rendered,
    /1 same-size retained row would precede it due to tie-breaking order \(about 500 tokens \(estimate\)\)/,
  );
  assert.match(
    rendered,
    /Total preceding retained in that order: 2 rows, about 1300 tokens \(estimate\)/,
  );

  const tieOnly = snapshot(
    [row("loaded-beta", "tool", "Beta", 500)],
    [row("retained-alpha", "skill", "Alpha", 500)],
  );
  const tieOnlyExplanation = explainUnloadOrderRetention(tieOnly);
  assert.equal(tieOnlyExplanation.largerRetainedCount, 0);
  assert.equal(tieOnlyExplanation.tiedPrecedingRetainedCount, 1);
  assert.equal(tieOnlyExplanation.tiedPrecedingRetainedTokens, 500);
  assert.match(
    renderNodes(loadedItemsWithUnloadOrderRetention(tieOnly).body),
    /In a combined largest-first order, 0 larger retained rows would precede it\. 1 same-size retained row would precede it due to tie-breaking order/,
  );
});

test("reports only retained rows when nothing is actionable", () => {
  const current = snapshot(
    [],
    [row("r1", "skill", "Guide", 700), row("r2", "tool", "Search", 300)],
  );

  const explanation = explainUnloadOrderRetention(current);
  assert.equal(explanation.status, "only-retained");
  assert.equal(explanation.firstActionable, null);
  assert.equal(explanation.precedingRetainedCount, 2);
  assert.equal(explanation.precedingRetainedTokens, 1000);
  assert.equal(explanation.largerRetainedCount, 0);

  const rendered = renderNodes(
    loadedItemsWithUnloadOrderRetention(current).body,
  );
  assert.match(rendered, /No loaded row can currently be unloaded\./);
  assert.match(
    rendered,
    /2 rows retained in context still occupy about 1000 tokens \(estimate\)\./,
  );
  assert.match(rendered, /do not promise a token reduction/);
});

test("recomputes after a supplied refresh when a newly retained largest item appears", async () => {
  const snapshots = [
    snapshot([
      row("big", "skill", "Big guide", 1000),
      row("small", "tool", "Small tool", 250),
    ]),
    snapshot(
      [row("small", "tool", "Small tool", 250)],
      [row("big", "skill", "Big guide", 1000)],
    ),
  ];
  let index = 0;
  const read = async () => snapshots[index++];

  const first = await refreshUnloadOrderRetention(read);
  assert.equal(first.explanation.status, "actionable-first");
  assert.equal(first.explanation.firstActionable?.id, "big");
  assert.equal(first.explanation.precedingRetainedCount, 0);
  assert.match(
    renderNodes(first.view.body),
    /In a combined largest-first order, 0 larger retained rows would precede the first actionable row/,
  );

  const second = await refreshUnloadOrderRetention(read, "Refreshed.");
  assert.equal(second.explanation.status, "retained-before-actionable");
  assert.equal(second.explanation.firstActionable?.id, "small");
  assert.equal(second.explanation.largerRetainedCount, 1);
  assert.equal(second.explanation.largerRetainedTokens, 1000);
  assert.equal(second.view.announcement, "Refreshed.");
  assert.match(
    renderNodes(second.view.body),
    /In a combined largest-first order, 1 larger retained row would precede it, still occupying about 1000 tokens \(estimate\)/,
  );
});

test("handles an empty list", () => {
  const current = snapshot([], []);
  const explanation = explainUnloadOrderRetention(current);
  assert.equal(explanation.status, "empty");
  assert.equal(explanation.firstActionable, null);
  assert.equal(explanation.orderedRows.length, 0);
  assert.equal(explanation.precedingRetainedCount, 0);
  assert.equal(explanation.precedingRetainedTokens, 0);

  const rendered = renderNodes(
    loadedItemsWithUnloadOrderRetention(current).body,
  );
  assert.match(rendered, /No loaded or retained items are listed\./);
});

test("distinguishes a same-name skill and tool accurately", () => {
  const current = snapshot(
    [row("tool-helper", "tool", "helper", 400)],
    [row("skill-helper", "skill", "helper", 650)],
  );

  const explanation = explainUnloadOrderRetention(current);
  assert.equal(explanation.status, "retained-before-actionable");
  assert.equal(explanation.firstActionable?.id, "tool-helper");
  assert.equal(explanation.firstActionable?.kind, "tool");
  assert.equal(explanation.precedingRetainedRows[0]?.id, "skill-helper");
  assert.equal(explanation.precedingRetainedRows[0]?.kind, "skill");
  assert.equal(explanation.largerRetainedCount, 1);
  assert.equal(explanation.largerRetainedTokens, 650);

  const rendered = renderNodes(
    loadedItemsWithUnloadOrderRetention(current).body,
  );
  assert.match(
    rendered,
    /First actionable row: tool: helper — about 400 tokens \(estimate\)/,
  );
  assert.match(
    rendered,
    /skill: helper — about 650 tokens \(estimate\) \(retained, cannot currently be unloaded\)/,
  );
});

test("preserves existing loaded view ordering, buttons, title, and announcement", () => {
  const current = snapshot(
    [row("small", "skill", "Small", 10), row("large", "tool", "Large", 100)],
    [row("retained", "skill", "Retained", 300)],
  );
  const base = loadedItemsView(current, "Current snapshot.");
  const augmented = loadedItemsWithUnloadOrderRetention(
    current,
    "Current snapshot.",
  );

  assert.equal(augmented.title, base.title);
  assert.equal(augmented.announcement, base.announcement);
  assert.deepEqual(augmented.body.slice(0, base.body.length), base.body);
  assert.equal(augmented.body.length, base.body.length + 1);
});

test("propagates sortBySize validation errors for invalid token counts", () => {
  const invalid = snapshot([row("bad", "tool", "Bad", -1)]);
  assert.throws(() => explainUnloadOrderRetention(invalid), RangeError);
});
