import assert from "node:assert/strict";
import test from "node:test";
import {
  otherItemsSection,
  summarizeOtherItems,
} from "../packages/picker/src/other-items.ts";
import {
  filterOtherItems,
  loadedItemsWithOtherView,
} from "../packages/picker/src/other-usage-summary.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const row = (id, kind, name, tokens) => ({ id, kind, name, tokens });
const snapshot = {
  loaded: [row("loaded-skill", "skill", "managed-skill", 300)],
  staying: [row("staying-tool", "tool", "managed-tool", 200)],
  warning: {
    score: "12",
    level: "good",
    label: "Good",
    symbol: "✓",
    message: null,
    note: "Estimate.",
    confirm: "none",
  },
};

function view(report) {
  const filtered = filterOtherItems(report, snapshot);
  const summary = filtered.supported
    ? summarizeOtherItems(filtered.items)
    : null;
  const loadedView = loadedItemsWithOtherView(snapshot, report);
  return {
    summary,
    html: renderNodes([otherItemsSection(filtered)]),
    scoreHtml: renderNodes([loadedView.body[0]]),
  };
}

test("size turnover stays visible when inventory totals mask which row changed", () => {
  const beforeReport = {
    supported: true,
    items: [
      { kind: "skill", name: "managed-skill", tokens: 300 },
      { kind: "tool", name: "managed-tool", tokens: 200 },
      { kind: "skill", name: "same", tokens: null },
      { kind: "tool", name: "same", tokens: 0 },
      { kind: "skill", name: "alpha", tokens: 40 },
      { kind: "tool", name: "beta", tokens: 60 },
    ],
  };
  const afterReport = {
    supported: true,
    items: [
      { kind: "skill", name: "managed-skill", tokens: 300 },
      { kind: "tool", name: "managed-tool", tokens: 200 },
      { kind: "skill", name: "same", tokens: 0 },
      { kind: "tool", name: "same", tokens: null },
      { kind: "skill", name: "alpha", tokens: 40 },
      { kind: "tool", name: "beta", tokens: 60 },
    ],
  };

  const before = view(beforeReport);
  const unsupported = view({
    supported: false,
    reason: "inventory temporarily unavailable",
  });
  const after = view(afterReport);

  assert.deepEqual(before.summary, {
    count: 4,
    knownTokens: 100,
    unknownSizes: 1,
  });
  assert.deepEqual(after.summary, before.summary);
  assert.equal(
    before.scoreHtml,
    "<section><p><strong>✓ Good</strong> 12</p><p>Estimate.</p></section>",
  );
  assert.equal(unsupported.scoreHtml, before.scoreHtml);
  assert.equal(after.scoreHtml, before.scoreHtml);
  assert.match(before.html, /tool same: about 0 tokens \(estimate\)/);
  assert.match(before.html, /skill same: Size not known/);
  assert.deepEqual(
    [...before.html.matchAll(/<li>(.*?)<\/li>/g)].map((match) => match[1]),
    [
      "tool beta: about 60 tokens (estimate)",
      "skill alpha: about 40 tokens (estimate)",
      "tool same: about 0 tokens (estimate)",
      "skill same: Size not known",
    ],
  );

  assert.equal(unsupported.summary, null);
  assert.match(unsupported.html, /inventory temporarily unavailable/);

  assert.match(after.html, /skill same: about 0 tokens \(estimate\)/);
  assert.match(after.html, /tool same: Size not known/);
  assert.deepEqual(
    [...after.html.matchAll(/<li>(.*?)<\/li>/g)].map((match) => match[1]),
    [
      "tool beta: about 60 tokens (estimate)",
      "skill alpha: about 40 tokens (estimate)",
      "skill same: about 0 tokens (estimate)",
      "tool same: Size not known",
    ],
  );
  assert.doesNotMatch(
    after.html,
    /inventory temporarily unavailable|does not report them/,
  );
  assert.doesNotMatch(after.html, /<button\b|<form\b/i);
  assert.doesNotMatch(after.html, /managed-skill|managed-tool/);
});
