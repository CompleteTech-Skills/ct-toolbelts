import assert from "node:assert/strict";
import test from "node:test";
import { compareOtherItemSizeCorrections } from "../packages/picker/src/other-item-size-corrections.ts";
import {
  otherItemsSizeRankRangeSection,
  rankOtherItemSizes,
} from "../packages/picker/src/other-items-size-rank-range.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const report = (items) => ({ supported: true, items });
const item = (kind, name, tokens) => ({ kind, name, tokens });
const rankByPosition = (value) =>
  new Map(
    rankOtherItemSizes(value).knownItems.map((entry) => [
      entry.position,
      entry,
    ]),
  );

function assertEarlierRangesHold(previous, current) {
  const before = rankByPosition(previous);
  const after = rankByPosition(current);
  for (const [position, entry] of before) {
    const resolved = after.get(position);
    if (resolved && entry.tokens === resolved.tokens) {
      assert.ok(
        resolved.knownRank >= entry.possibleRankRange[0] &&
          resolved.knownRank <= entry.possibleRankRange[1],
        `position ${position} rank ${resolved.knownRank} is outside ${entry.possibleRankRange}`,
      );
    }
  }
}

test("successive outside size reports resolve rank uncertainty", () => {
  const initial = report([
    item("tool", "large", 900),
    item("skill", "tie-a", 500),
    item("skill", "tie-b", 500),
    item("tool", "repeat", null),
    item("tool", "repeat", 200),
    item("skill", "zero", 0),
    item("skill", "gap-a", null),
    item("tool", "gap-b", null),
  ]);
  const refreshA = report([
    item("tool", "large", 900),
    item("skill", "tie-a", 500),
    item("skill", "tie-b", 500),
    item("tool", "repeat", 150),
    item("tool", "repeat", 200),
    item("skill", "zero", 0),
    item("skill", "gap-a", 700),
    item("tool", "gap-b", null),
  ]);
  const refreshB = report([
    item("tool", "large", 900),
    item("skill", "tie-a", 500),
    item("skill", "tie-b", 500),
    item("tool", "repeat", 150),
    item("tool", "repeat", 200),
    item("skill", "zero", 0),
    item("skill", "gap-a", 700),
    item("tool", "gap-b", 300),
  ]);
  const revised = report([
    item("tool", "large", 850),
    item("skill", "tie-a", 500),
    item("skill", "tie-b", 500),
    item("tool", "repeat", 150),
    item("tool", "repeat", 200),
    item("skill", "zero", 0),
    item("skill", "gap-a", 700),
    item("tool", "gap-b", 300),
  ]);

  assert.equal(rankOtherItemSizes(initial).unknownCount, 3);
  const initialRanks = rankOtherItemSizes(initial).knownItems;
  assert.deepEqual(
    initialRanks.find(({ position }) => position === 1).possibleRankRange,
    [1, 4],
  );
  assert.equal(
    initialRanks.find(({ position }) => position === 2).knownRank,
    2,
  );
  assert.equal(
    initialRanks.find(({ position }) => position === 3).knownRank,
    2,
  );
  assert.equal(initialRanks.find(({ position }) => position === 6).tokens, 0);
  assert.equal(initialRanks.find(({ position }) => position === 5).tokens, 200);
  assert.equal(
    rankOtherItemSizes(initial).knownItems.filter(
      ({ kind, name }) => kind === "tool" && name === "repeat",
    ).length,
    1,
  );

  const first = compareOtherItemSizeCorrections(initial, refreshA);
  assert.equal(first.status, "corrected");
  assert.deepEqual(first.ambiguous, [
    {
      kind: "tool",
      name: "repeat",
      previousCount: 2,
      currentCount: 2,
      previousTokens: [200, null],
      currentTokens: [150, 200],
    },
  ]);
  assert.deepEqual(
    first.corrections.map(({ kind, name, change }) => ({ kind, name, change })),
    [{ kind: "skill", name: "gap-a", change: "newly-known" }],
  );
  assertEarlierRangesHold(initial, refreshA);

  const second = compareOtherItemSizeCorrections(refreshA, refreshB);
  assert.equal(second.status, "corrected");
  assert.deepEqual(
    second.corrections.map(({ kind, name, change, currentTokens }) => ({
      kind,
      name,
      change,
      currentTokens,
    })),
    [
      {
        kind: "tool",
        name: "gap-b",
        change: "newly-known",
        currentTokens: 300,
      },
    ],
  );
  assertEarlierRangesHold(refreshA, refreshB);

  const third = compareOtherItemSizeCorrections(refreshB, revised);
  assert.equal(third.status, "corrected");
  assert.deepEqual(
    third.corrections.map(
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
        kind: "tool",
        name: "large",
        change: "changed-estimate",
        previousTokens: 900,
        currentTokens: 850,
      },
    ],
  );
  assertEarlierRangesHold(refreshB, revised);

  const recomputed = rankOtherItemSizes(revised).knownItems;
  assert.deepEqual(
    recomputed.find(({ position }) => position === 1).possibleRankRange,
    [1, 1],
  );
  assert.ok(
    recomputed.find(({ position }) => position === 2).knownRank >
      recomputed.find(({ position }) => position === 1).knownRank,
  );
  assert.equal(
    rankOtherItemSizes(revised).knownItems.filter(
      ({ kind, name }) => kind === "tool" && name === "repeat",
    ).length,
    2,
  );

  const rendered = renderNodes([otherItemsSizeRankRangeSection(revised)]);
  assert.match(rendered, /Size rank among items outside Tool Belts/);
  assert.match(rendered, /cannot be unloaded by Tool Belts/);
  assert.match(rendered, /skill zero .*about 0 tokens/);
  assert.doesNotMatch(rendered, /size not known/);
  assert.doesNotMatch(rendered, /<button\b|<form\b|Unload /);
});
