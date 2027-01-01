import test from "node:test";
import assert from "node:assert/strict";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const tool = (id, tokens, definitionInContext) => ({
  id,
  kind: "tool",
  tokens,
  ...(definitionInContext === undefined ? {} : { definitionInContext }),
});

const startMeasure = (totalWindow) => ({
  phase: "start",
  report: { totalWindow, freeSpace: null },
  userSetting: null,
});

const midMeasure = (freeSpace, totalWindow = null) => ({
  phase: "mid-session",
  report: { totalWindow, freeSpace },
  userSetting: null,
});

function assertCapacityMatchesMeasurement(state, expectedFreeSpace) {
  assert.ok(state.measurement, "expected a mid-session measurement");
  assert.equal(state.measurement.freeSpace, expectedFreeSpace);
  const residentTotal = state.measurement.residentItems.reduce(
    (sum, item) => sum + item.tokens,
    0,
  );
  assert.equal(state.available.basis, "free-space");
  assert.equal(state.available.estimate, false);
  assert.equal(state.available.tokens, expectedFreeSpace + residentTotal);
  return residentTotal;
}

for (const updateType of ["load", "expand"]) {
  for (const initialVisibility of [undefined, true]) {
    const visLabel =
      initialVisibility === undefined ? "omitted" : String(initialVisibility);

    test(`${updateType} preserves visible tool size (definitionInContext=${visLabel}) across smaller and larger hidden updates, visible expansion, and removal`, () => {
      const windowSize = 10_000;
      const visibleBase = 300;
      const smallerHidden = 120;
      const largerHidden = 1_200;
      const visibleExpanded = 850;
      const hiddenStart = 150;
      const hiddenLarger = 900;

      const start = startContext({
        report: { totalWindow: windowSize, freeSpace: null },
        userSetting: null,
      });

      const loaded = changeContext(
        start,
        {
          type: "load",
          items: [
            tool("visible", visibleBase, initialVisibility),
            tool("hidden", hiddenStart, false),
          ],
        },
        startMeasure(windowSize),
      );

      assert.equal(loaded.items[0].tokens, visibleBase);
      assert.equal(loaded.items[0].definitionInContext, initialVisibility);
      assert.deepEqual(toLoadScoreInput(loaded), {
        items: [
          {
            kind: "tool",
            tokens: visibleBase,
            loaded: true,
            ...(initialVisibility === undefined
              ? {}
              : { definitionInContext: initialVisibility }),
          },
          {
            kind: "tool",
            tokens: hiddenStart,
            loaded: true,
            definitionInContext: false,
          },
        ],
        totalContext: windowSize,
      });
      const initialScore = calculateLoadScore(toLoadScoreInput(loaded));
      assert.equal(initialScore.itemCount, 1);
      assert.equal(initialScore.tokensUsed, visibleBase);
      assert.equal(initialScore.contextCapacity, windowSize);

      // Smaller hidden update must not shrink or alter the visible tool.
      const beforeSmaller = structuredClone(loaded);
      const afterSmallerHidden = changeContext(
        loaded,
        {
          type: updateType,
          items: [
            tool("visible", smallerHidden, false),
            tool("hidden", 80, false),
          ],
        },
        midMeasure(8_000, windowSize),
      );
      assert.deepEqual(loaded, beforeSmaller);
      assert.deepEqual(afterSmallerHidden.items[0], loaded.items[0]);
      assert.equal(afterSmallerHidden.items[0].tokens, visibleBase);
      assert.equal(
        afterSmallerHidden.items[0].definitionInContext,
        initialVisibility,
      );

      const capAfterSmaller = assertCapacityMatchesMeasurement(
        afterSmallerHidden,
        8_000,
      );
      assert.equal(capAfterSmaller, visibleBase);
      assert.deepEqual(afterSmallerHidden.measurement.residentItems, [
        { id: "visible", kind: "tool", tokens: visibleBase },
      ]);

      const smallerInput = toLoadScoreInput(afterSmallerHidden);
      assert.deepEqual(smallerInput, {
        items: [
          {
            kind: "tool",
            tokens: visibleBase,
            loaded: true,
            ...(initialVisibility === undefined
              ? {}
              : { definitionInContext: initialVisibility }),
            resident: true,
            residentTokens: visibleBase,
          },
          {
            kind: "tool",
            tokens: hiddenStart,
            loaded: true,
            definitionInContext: false,
          },
        ],
        freeContext: 8_000,
      });
      const smallerScore = calculateLoadScore(smallerInput);
      assert.equal(smallerScore.itemCount, 1);
      assert.equal(smallerScore.tokensUsed, visibleBase);
      assert.equal(smallerScore.contextCapacity, 8_300);

      // Larger hidden update must NOT inflate visible tool tokens or force definitionInContext: true.
      const beforeLarger = structuredClone(afterSmallerHidden);
      const afterLargerHidden = changeContext(
        afterSmallerHidden,
        {
          type: updateType,
          items: [
            tool("visible", largerHidden, false),
            tool("hidden", hiddenLarger, false),
          ],
        },
        midMeasure(8_000, windowSize),
      );
      assert.deepEqual(afterSmallerHidden, beforeLarger);
      assert.deepEqual(
        afterLargerHidden.items[0],
        tool("visible", visibleBase, initialVisibility),
      );
      assert.equal(afterLargerHidden.items[0].tokens, visibleBase);
      assert.equal(
        afterLargerHidden.items[0].definitionInContext,
        initialVisibility,
      );
      assert.deepEqual(
        afterLargerHidden.items[1],
        tool("hidden", hiddenLarger, false),
      );

      const residentAfterLarger = assertCapacityMatchesMeasurement(
        afterLargerHidden,
        8_000,
      );
      assert.equal(residentAfterLarger, visibleBase);
      assert.deepEqual(afterLargerHidden.measurement.residentItems, [
        { id: "visible", kind: "tool", tokens: visibleBase },
      ]);

      const largerInput = toLoadScoreInput(afterLargerHidden);
      assert.deepEqual(largerInput, {
        items: [
          {
            kind: "tool",
            tokens: visibleBase,
            loaded: true,
            ...(initialVisibility === undefined
              ? {}
              : { definitionInContext: initialVisibility }),
            resident: true,
            residentTokens: visibleBase,
          },
          {
            kind: "tool",
            tokens: hiddenLarger,
            loaded: true,
            definitionInContext: false,
          },
        ],
        freeContext: 8_000,
      });
      const largerScore = calculateLoadScore(largerInput);
      assert.equal(largerScore.itemCount, 1);
      assert.equal(largerScore.tokensUsed, visibleBase);
      assert.equal(largerScore.contextCapacity, 8_300);

      // Re-measuring with the same free space confirms capacity stays fixed.
      const remeasured = changeContext(
        afterLargerHidden,
        { type: "load", items: [] },
        midMeasure(8_000, windowSize),
      );
      assert.equal(remeasured.available.tokens, 8_300);
      assert.deepEqual(remeasured.measurement.residentItems, [
        { id: "visible", kind: "tool", tokens: visibleBase },
      ]);
      assert.equal(
        calculateLoadScore(toLoadScoreInput(remeasured)).tokensUsed,
        visibleBase,
      );

      // Subsequent visible expansion delivers the definition; only then does the size increase.
      const afterVisibleExpand = changeContext(
        remeasured,
        {
          type: updateType,
          items: [tool("visible", visibleExpanded, true)],
        },
        midMeasure(8_000, windowSize),
      );
      assert.deepEqual(
        afterVisibleExpand.items[0],
        tool("visible", visibleExpanded, true),
      );
      // Pre-change measurement snapshot still holds the old visibleBase size.
      const residentAtExpand = assertCapacityMatchesMeasurement(
        afterVisibleExpand,
        8_000,
      );
      assert.equal(residentAtExpand, visibleBase);
      assert.deepEqual(afterVisibleExpand.measurement.residentItems, [
        { id: "visible", kind: "tool", tokens: visibleBase },
      ]);
      const expandScore = calculateLoadScore(
        toLoadScoreInput(afterVisibleExpand),
      );
      assert.equal(expandScore.itemCount, 1);
      assert.equal(expandScore.tokensUsed, visibleExpanded);
      assert.equal(expandScore.contextCapacity, 8_300);

      // Once a new measurement arrives after expansion, free space drops by the delta
      // while free space + resident capacity remains fixed at 8_300.
      const nextFree = 8_000 - (visibleExpanded - visibleBase);
      const afterExpandMeasured = changeContext(
        afterVisibleExpand,
        { type: "load", items: [] },
        midMeasure(nextFree, windowSize),
      );
      const residentAfterExpand = assertCapacityMatchesMeasurement(
        afterExpandMeasured,
        nextFree,
      );
      assert.equal(residentAfterExpand, visibleExpanded);
      assert.equal(afterExpandMeasured.available.tokens, 8_300);
      assert.equal(
        calculateLoadScore(toLoadScoreInput(afterExpandMeasured)).tokensUsed,
        visibleExpanded,
      );

      // Removal of the visible tool removes it from current items while preserving
      // the measured resident snapshot for that measurement; hidden tool still contributes nothing.
      const afterRemove = changeContext(
        afterExpandMeasured,
        {
          type: "unload",
          ids: ["visible"],
          removedIds: ["visible"],
        },
        midMeasure(nextFree, windowSize),
      );
      assert.deepEqual(afterRemove.items, [
        tool("hidden", hiddenLarger, false),
      ]);
      assert.equal(afterRemove.available.tokens, 8_300);
      assert.deepEqual(afterRemove.measurement.residentItems, [
        { id: "visible", kind: "tool", tokens: visibleExpanded },
      ]);
      const removeInput = toLoadScoreInput(afterRemove);
      assert.deepEqual(removeInput, {
        items: [
          {
            kind: "tool",
            tokens: hiddenLarger,
            loaded: true,
            definitionInContext: false,
          },
          {
            kind: "tool",
            tokens: visibleExpanded,
            loaded: false,
            inContext: false,
            resident: true,
            residentTokens: visibleExpanded,
          },
        ],
        freeContext: nextFree,
      });
      const removeScore = calculateLoadScore(removeInput);
      assert.equal(removeScore.itemCount, 0);
      assert.equal(removeScore.tokensUsed, 0);
      assert.equal(removeScore.contextCapacity, 8_300);

      // On the next measurement after removal, free space reflects the removed tool
      // and the hidden tool continues to contribute nothing.
      const afterRemoveMeasured = changeContext(
        afterRemove,
        { type: "load", items: [] },
        midMeasure(nextFree + visibleExpanded, windowSize),
      );
      assert.deepEqual(afterRemoveMeasured.measurement.residentItems, []);
      assert.equal(afterRemoveMeasured.available.tokens, 8_300);
      const finalScore = calculateLoadScore(
        toLoadScoreInput(afterRemoveMeasured),
      );
      assert.equal(finalScore.itemCount, 0);
      assert.equal(finalScore.tokensUsed, 0);
      assert.equal(finalScore.contextCapacity, 8_300);
      assert.equal(finalScore.display, "0");
    });
  }
}

test("invalid hidden update on a visible tool throws without mutating state", () => {
  const start = startContext({
    report: { totalWindow: 10_000, freeSpace: null },
    userSetting: null,
  });
  const loaded = changeContext(
    start,
    { type: "load", items: [tool("visible", 300, true)] },
    startMeasure(10_000),
  );
  const snapshot = structuredClone(loaded);

  assert.throws(
    () =>
      changeContext(
        loaded,
        { type: "expand", items: [tool("visible", -10, false)] },
        midMeasure(8_000),
      ),
    RangeError,
  );
  assert.deepEqual(loaded, snapshot);
});

test("hidden tool updated across load and expand never enters resident snapshot or score", () => {
  const start = startContext({
    report: { totalWindow: 10_000, freeSpace: null },
    userSetting: null,
  });
  const loaded = changeContext(
    start,
    { type: "load", items: [tool("ghost", 100, false)] },
    startMeasure(10_000),
  );
  const largerLoad = changeContext(
    loaded,
    { type: "load", items: [tool("ghost", 2_500, false)] },
    midMeasure(9_500),
  );
  const largerExpand = changeContext(
    largerLoad,
    { type: "expand", items: [tool("ghost", 5_000, false)] },
    midMeasure(9_500),
  );

  for (const state of [largerLoad, largerExpand]) {
    assert.deepEqual(state.measurement.residentItems, []);
    assert.equal(state.available.tokens, 9_500);
    const score = calculateLoadScore(toLoadScoreInput(state));
    assert.equal(score.itemCount, 0);
    assert.equal(score.tokensUsed, 0);
    assert.equal(score.contextCapacity, 9_500);
    assert.equal(score.display, "0");
  }
});
