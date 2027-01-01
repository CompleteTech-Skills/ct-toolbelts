import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import {
  loadedItemsWithOtherInventoryRoundingTotals,
  summarizeOtherInventoryRoundingTotals,
} from "../packages/picker/src/other-inventory-rounding-totals.ts";
import { loadedItemsWithOtherView } from "../packages/picker/src/other-usage-summary.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const snapshot = {
  loaded: [{ id: "inside", kind: "tool", name: "inside", tokens: 40 }],
  staying: [],
  warning: {
    score: "4",
    level: "good",
    label: "Good",
    symbol: "✓",
    message: "The load is small.",
    note: "Estimate.",
    confirm: "none",
  },
};

const report = (items) => ({ supported: true, items });
const context = (kind, name, text) => ({ kind, name, text });

function section(view) {
  return view.body.find((node) =>
    node.children?.some(
      (child) =>
        child.tag === "h2" &&
        child.children[0] === "Outside inventory rounding",
    ),
  );
}

function unloadActions(view) {
  return renderNodes(view.body).match(/name="action" value="unload"/g) ?? [];
}

test("explains four separate one-character ceilings with the exact combined text estimate", () => {
  const items = ["a", "b", "c", "d"].map((text, index) => ({
    kind: index % 2 === 0 ? "tool" : "skill",
    name: `item-${index}`,
    tokens: estimateItemSize(text),
  }));
  const inventory = report(items);
  const contexts = items.map((item, index) =>
    context(item.kind, item.name, "abcd"[index]),
  );
  const result = summarizeOtherInventoryRoundingTotals(inventory, contexts);

  assert.equal(result.supported, true);
  assert.equal(result.reportedSummary.knownTokens, 4);
  assert.deepEqual(result.textTotal, {
    combinedTokens: 1,
    separatelyRoundedTokens: 4,
    roundingContribution: 3,
  });
  const html = renderNodes([
    section(
      loadedItemsWithOtherInventoryRoundingTotals(
        snapshot,
        inventory,
        contexts,
      ),
    ),
  ]);
  assert.match(
    html,
    /reported total is 4 tokens; the combined text estimates to 1 token/i,
  );
  assert.match(html, /rounding each item separately contributes 3 tokens/i);
});

test("keeps tool and skill rows and repeated names paired by kind and occurrence", () => {
  const inventory = report([
    { kind: "tool", name: "repeat", tokens: 1 },
    { kind: "skill", name: "repeat", tokens: 1 },
    { kind: "tool", name: "repeat", tokens: 1 },
  ]);
  const contexts = [
    context("tool", "repeat", "a"),
    context("skill", "repeat", "b"),
    context("tool", "repeat", "c"),
  ];
  const result = summarizeOtherInventoryRoundingTotals(inventory, contexts);

  assert.deepEqual(result.textTotal, {
    combinedTokens: 1,
    separatelyRoundedTokens: 3,
    roundingContribution: 2,
  });
  assert.equal(result.reportedWithoutText, 0);
  assert.equal(result.unmatchedText, 0);
});

test("uses Unicode code points for supplementary characters", () => {
  const inventory = report([
    { kind: "skill", name: "emoji", tokens: estimateItemSize("😀") },
    { kind: "tool", name: "letter", tokens: estimateItemSize("x") },
  ]);
  const contexts = [
    context("skill", "emoji", "😀"),
    context("tool", "letter", "x"),
  ];
  const result = summarizeOtherInventoryRoundingTotals(inventory, contexts);

  assert.deepEqual(result.textTotal, {
    combinedTokens: 1,
    separatelyRoundedTokens: 2,
    roundingContribution: 1,
  });
});

test("does not claim a text total when estimates, coverage, or item identities do not match", () => {
  const inventory = report([
    { kind: "tool", name: "matched", tokens: 1 },
    { kind: "skill", name: "no-text", tokens: 2 },
    { kind: "tool", name: "unknown", tokens: null },
  ]);
  const contexts = [
    context("tool", "matched", "a"),
    context("skill", "no-text", "too long now"),
    context("tool", "wrong-name", "z"),
  ];
  const result = summarizeOtherInventoryRoundingTotals(inventory, contexts);

  assert.equal(result.textTotal, null);
  assert.equal(result.reportedWithoutText, 0);
  assert.equal(result.unmatchedText, 1);
  assert.equal(result.reportedSummary.unknownSizes, 1);
  assert.equal(result.contextCoverage, "incomplete");
  const html = renderNodes([
    section(
      loadedItemsWithOtherInventoryRoundingTotals(
        snapshot,
        inventory,
        contexts,
      ),
    ),
  ]);
  assert.match(html, /1 text entry has no reported item/);
  assert.match(html, /1 unknown size/);
  assert.match(html, /1 text estimate does not match/);
  assert.doesNotMatch(html, /combined text estimates to/);
});

test("distinguishes a reported size without supplied text from unknown size", () => {
  const result = summarizeOtherInventoryRoundingTotals(
    report([
      { kind: "skill", name: "reported", tokens: 9 },
      { kind: "tool", name: "unknown", tokens: null },
    ]),
    [],
  );

  assert.equal(result.reportedWithoutText, 1);
  assert.equal(result.reportedSummary.unknownSizes, 1);
  assert.equal(result.textTotal, null);
  const html = renderNodes([
    section(
      loadedItemsWithOtherInventoryRoundingTotals(
        snapshot,
        report([
          { kind: "skill", name: "reported", tokens: 9 },
          { kind: "tool", name: "unknown", tokens: null },
        ]),
        [],
      ),
    ),
  ]);
  assert.match(html, /1 reported size without matching text/);
  assert.match(html, /1 unknown size/);
});

test("reports no outside items without inventing a combined estimate", () => {
  const inventory = report([]);
  const result = summarizeOtherInventoryRoundingTotals(inventory, []);

  assert.equal(result.textTotal, null);
  assert.equal(result.reportedSummary.count, 0);
  const html = renderNodes([
    section(
      loadedItemsWithOtherInventoryRoundingTotals(snapshot, inventory, []),
    ),
  ]);
  assert.match(html, /No outside items were reported/);
  assert.doesNotMatch(html, /combined text estimates to/);
});

test("adding the explanation leaves loaded score and unload actions unchanged", () => {
  const inventory = report([{ kind: "skill", name: "outside", tokens: 1 }]);
  const contexts = [context("skill", "outside", "x")];
  const base = loadedItemsWithOtherView(snapshot, inventory);
  const explained = loadedItemsWithOtherInventoryRoundingTotals(
    snapshot,
    inventory,
    contexts,
  );
  const score = calculateLoadScore({
    items: snapshot.loaded.map(({ kind, tokens }) => ({
      kind,
      tokens,
      loaded: true,
    })),
    totalContext: 10_000,
  });

  assert.deepEqual(
    calculateLoadScore({
      items: snapshot.loaded.map(({ kind, tokens }) => ({
        kind,
        tokens,
        loaded: true,
      })),
      totalContext: 10_000,
    }),
    score,
  );
  assert.deepEqual(unloadActions(explained), unloadActions(base));
  assert.deepEqual(explained.body.slice(0, base.body.length), base.body);
});
