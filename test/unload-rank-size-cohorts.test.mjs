import test from "node:test";
import assert from "node:assert/strict";
import {
  buildUnloadRankSizeCohorts,
  loadedItemsWithRankSizeCohorts,
  unloadRankSizeCohortsSection,
} from "../packages/picker/src/unload-rank-size-cohorts.ts";
import { loadedItemsView } from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const warning = {
  score: "48",
  level: "caution",
  label: "Getting full",
  symbol: "!",
  message: "Consider unloading large items.",
  note: null,
  confirm: "none",
};

const row = (id, kind, name, tokens) => ({ id, kind, name, tokens });
const snapshot = (loaded, staying = []) => ({ loaded, staying, warning });
const sumTokens = (rows) =>
  rows.reduce((total, item) => total + item.tokens, 0);

test("groups tied leaders and tied tails without splitting ties and reconciles totals", () => {
  const current = snapshot(
    [
      row("t2", "tool", "Tail Beta", 100),
      row("l2", "skill", "Lead Beta", 500),
      row("m1", "tool", "Middle", 250),
      row("t1", "skill", "Tail Alpha", 100),
      row("l1", "tool", "Lead Alpha", 500),
    ],
    [row("s1", "skill", "Retained guide", 400), row("s2", "tool", "Old", 50)],
  );

  const summary = buildUnloadRankSizeCohorts(current);
  assert.deepEqual(
    summary.cohorts.map((cohort) => ({
      rankStart: cohort.rankStart,
      rankEnd: cohort.rankEnd,
      rankRange: cohort.rankRange,
      tokens: cohort.tokens,
      itemCount: cohort.itemCount,
      cohortTokens: cohort.cohortTokens,
      cumulativeTokens: cohort.cumulativeTokens,
      ids: cohort.items.map((item) => item.id),
    })),
    [
      {
        rankStart: 1,
        rankEnd: 2,
        rankRange: "1-2",
        tokens: 500,
        itemCount: 2,
        cohortTokens: 1000,
        cumulativeTokens: 1000,
        ids: ["l1", "l2"],
      },
      {
        rankStart: 3,
        rankEnd: 3,
        rankRange: "3",
        tokens: 250,
        itemCount: 1,
        cohortTokens: 250,
        cumulativeTokens: 1250,
        ids: ["m1"],
      },
      {
        rankStart: 4,
        rankEnd: 5,
        rankRange: "4-5",
        tokens: 100,
        itemCount: 2,
        cohortTokens: 200,
        cumulativeTokens: 1450,
        ids: ["t1", "t2"],
      },
    ],
  );

  const flattened = summary.cohorts.flatMap((cohort) => cohort.items);
  assert.equal(flattened.length, current.loaded.length);
  assert.equal(summary.loadedItemCount, current.loaded.length);
  assert.equal(summary.loadedTotalTokens, sumTokens(current.loaded));
  assert.equal(summary.cohorts.at(-1)?.cumulativeTokens, sumTokens(flattened));
  assert.equal(summary.stayingItemCount, current.staying.length);
  assert.equal(summary.stayingTotalTokens, sumTokens(current.staying));
  assert.equal(
    summary.loadedTotalTokens + summary.stayingTotalTokens,
    sumTokens(current.loaded) + sumTokens(current.staying),
  );

  const rendered = renderNodes([unloadRankSizeCohortsSection(current)]);
  assert.match(rendered, /Ranks 1-2: 2 items at about 500 tokens each/);
  assert.match(rendered, /cumulative 1000 tokens \(estimate\)/);
  assert.match(rendered, /Rank 3: 1 item at about 250 tokens each/);
  assert.match(rendered, /cumulative 1250 tokens \(estimate\)/);
  assert.match(rendered, /Ranks 4-5: 2 items at about 100 tokens each/);
  assert.match(rendered, /cumulative 1450 tokens \(estimate\)/);
  assert.match(
    rendered,
    /Loaded subtotal: 5 items, about 1450 tokens \(estimate\)\./,
  );
  assert.match(
    rendered,
    /Staying subtotal: 2 items, about 450 tokens \(estimate\)\./,
  );
  assert.match(rendered, /may leave text in context/i);
});

test("handles zero-token rows both alone and beside larger rows", () => {
  const mixed = snapshot([
    row("z2", "tool", "Zero B", 0),
    row("big", "skill", "Big", 300),
    row("z1", "skill", "Zero A", 0),
  ]);
  const mixedSummary = buildUnloadRankSizeCohorts(mixed);
  assert.equal(mixedSummary.cohorts.length, 2);
  assert.deepEqual(mixedSummary.cohorts[1], {
    rankStart: 2,
    rankEnd: 3,
    rankRange: "2-3",
    tokens: 0,
    itemCount: 2,
    cohortTokens: 0,
    cumulativeTokens: 300,
    items: [row("z1", "skill", "Zero A", 0), row("z2", "tool", "Zero B", 0)],
  });
  assert.equal(mixedSummary.loadedTotalTokens, 300);

  const allZero = snapshot(
    [row("z1", "skill", "Zero A", 0), row("z2", "tool", "Zero B", 0)],
    [row("s1", "skill", "Retained zero", 0)],
  );
  const zeroSummary = buildUnloadRankSizeCohorts(allZero);
  assert.equal(zeroSummary.cohorts.length, 1);
  assert.equal(zeroSummary.cohorts[0].rankRange, "1-2");
  assert.equal(zeroSummary.cohorts[0].itemCount, 2);
  assert.equal(zeroSummary.cohorts[0].cohortTokens, 0);
  assert.equal(zeroSummary.cohorts[0].cumulativeTokens, 0);
  assert.equal(zeroSummary.loadedTotalTokens, 0);
  assert.equal(zeroSummary.stayingItemCount, 1);
  assert.equal(zeroSummary.stayingTotalTokens, 0);
});

test("rebuilds cohorts cleanly when a refreshed snapshot splits a tie", () => {
  const before = snapshot([
    row("a", "skill", "Alpha", 400),
    row("b", "tool", "Beta", 400),
    row("c", "skill", "Gamma", 200),
  ]);
  const after = snapshot([
    row("a", "skill", "Alpha", 550),
    row("b", "tool", "Beta", 400),
    row("c", "skill", "Gamma", 200),
  ]);

  const beforeSummary = buildUnloadRankSizeCohorts(before);
  assert.deepEqual(
    beforeSummary.cohorts.map((cohort) => [
      cohort.rankRange,
      cohort.itemCount,
      cohort.cumulativeTokens,
    ]),
    [
      ["1-2", 2, 800],
      ["3", 1, 1000],
    ],
  );

  const afterSummary = buildUnloadRankSizeCohorts(after);
  assert.deepEqual(
    afterSummary.cohorts.map((cohort) => [
      cohort.rankRange,
      cohort.itemCount,
      cohort.cumulativeTokens,
    ]),
    [
      ["1", 1, 550],
      ["2", 1, 950],
      ["3", 1, 1150],
    ],
  );
  assert.equal(afterSummary.loadedTotalTokens, sumTokens(after.loaded));
  const afterRendered = renderNodes([unloadRankSizeCohortsSection(after)]);
  assert.match(afterRendered, /Rank 1: 1 item at about 550 tokens each/);
  assert.match(afterRendered, /Rank 2: 1 item at about 400 tokens each/);
  assert.match(afterRendered, /Rank 3: 1 item at about 200 tokens each/);
});

test("handles an empty loaded list while keeping retained text in its own subtotal", () => {
  const current = snapshot(
    [],
    [
      row("s1", "skill", "Retained A", 600),
      row("s2", "tool", "Retained B", 150),
    ],
  );
  const summary = buildUnloadRankSizeCohorts(current);
  assert.deepEqual(summary.cohorts, []);
  assert.equal(summary.loadedItemCount, 0);
  assert.equal(summary.loadedTotalTokens, 0);
  assert.equal(summary.stayingItemCount, 2);
  assert.equal(summary.stayingTotalTokens, 750);

  const rendered = renderNodes([unloadRankSizeCohortsSection(current)]);
  assert.match(rendered, /No loaded items to rank\./);
  assert.match(
    rendered,
    /Loaded subtotal: 0 items, about 0 tokens \(estimate\)\./,
  );
  assert.match(
    rendered,
    /Staying subtotal: 2 items, about 750 tokens \(estimate\)\./,
  );
  assert.match(rendered, /may leave text in context/i);
});

test("leaves unload buttons, scoring, base view, and input snapshot untouched", () => {
  const loaded = [
    row("b", "tool", "Beta", 200),
    row("a", "skill", "Alpha", 400),
  ];
  const staying = [row("s", "skill", "Retained", 300)];
  const current = snapshot(loaded, staying);
  const beforeLoadedOrder = loaded.map((item) => item.id);
  const beforeStayingOrder = staying.map((item) => item.id);

  const base = loadedItemsView(current, "Ready.");
  const augmented = loadedItemsWithRankSizeCohorts(current, "Ready.");

  assert.equal(augmented.title, base.title);
  assert.equal(augmented.announcement, base.announcement);
  assert.deepEqual(augmented.body.slice(0, base.body.length), base.body);
  assert.equal(augmented.body.length, base.body.length + 1);

  const addedHtml = renderNodes([augmented.body.at(-1)]);
  assert.doesNotMatch(addedHtml, /<form\b/i);
  assert.doesNotMatch(addedHtml, /<button\b/i);
  assert.deepEqual(
    loaded.map((item) => item.id),
    beforeLoadedOrder,
  );
  assert.deepEqual(
    staying.map((item) => item.id),
    beforeStayingOrder,
  );

  // Returned rows are copies so mutating them does not affect the source snapshot.
  const summary = buildUnloadRankSizeCohorts(current);
  summary.cohorts[0].items[0].tokens = 9999;
  assert.equal(current.loaded[1].tokens, 400);
});

test("rejects negative and non-finite token estimates via sortBySize", () => {
  assert.throws(
    () => buildUnloadRankSizeCohorts(snapshot([row("bad", "tool", "Bad", -1)])),
    RangeError,
  );
  assert.throws(
    () =>
      buildUnloadRankSizeCohorts(snapshot([row("nan", "skill", "NaN", NaN)])),
    RangeError,
  );
  assert.throws(
    () =>
      buildUnloadRankSizeCohorts(
        snapshot([], [row("inf", "tool", "Inf", Infinity)]),
      ),
    RangeError,
  );
});
