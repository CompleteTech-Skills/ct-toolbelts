import assert from "node:assert/strict";
import test from "node:test";
import {
  changeContext,
  startContext,
} from "../packages/core/src/available-context.ts";
import {
  openContextSizes,
  shouldAskContextSize,
} from "../packages/core/src/context-size-setting.ts";
import {
  contextAnswerRoundingPreview,
  previewContextAnswerRounding,
} from "../packages/picker/src/context-answer-rounding-preview.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function memoryFile(initial) {
  let content = initial;
  let writes = 0;
  return {
    get writes() {
      return writes;
    },
    async read() {
      return content;
    },
    async replace(next) {
      content = next;
      writes += 1;
    },
  };
}

const key = { agent: "codex", model: "model-a" };
const noReport = { totalWindow: null, freeSpace: null };

function snapshotWith(items, userSetting = 100_000) {
  return changeContext(
    startContext({ report: noReport, userSetting }),
    { type: "load", items },
    { phase: "mid-session", report: noReport, userSetting },
  );
}

const comparison = {
  key,
  report: noReport,
  saved: { state: "set", tokens: 100_250 },
  exactTokens: 100_250,
  alternativeValues: { tokens: ["100000"] },
};

function loadAfterMeasurement(freeSpace, items, residents = []) {
  const report = { totalWindow: null, freeSpace };
  const context = changeContext(
    snapshotWith(residents),
    { type: "load", items },
    { phase: "mid-session", report, userSetting: 100_250 },
  );
  return { ...comparison, report, context };
}

for (const phase of ["start", "mid-session"]) {
  test(`detects a small difference crossing a displayed warning level at ${phase}`, () => {
    const context = snapshotWith(
      [{ id: "skill-1", kind: "skill", tokens: 9_800 }],
      100_250,
    );
    const input = { ...comparison, phase, context };
    const preview = previewContextAnswerRounding(input);
    const view = contextAnswerRoundingPreview(input);
    const html = renderNodes(view.body);

    assert.equal(preview.exactTokens, 100_250);
    assert.equal(preview.alternativeTokens, 100_000);
    assert.equal(preview.differenceTokens, -250);
    assert.equal(preview.exact.freeSpaceTokens, 90_450);
    assert.equal(
      preview.exact.freeSpaceLabel,
      "Free space: 90450 tokens (estimate)",
    );
    assert.equal(preview.alternative.freeSpaceTokens, 90_200);
    assert.equal(
      preview.alternative.freeSpaceLabel,
      "Free space: 90200 tokens (estimate)",
    );
    assert.equal(preview.exact.scoreDisplay, "24.9");
    assert.equal(preview.alternative.scoreDisplay, "25");
    assert.equal(preview.exact.level, "good");
    assert.equal(preview.alternative.level, "warning");
    assert.equal(preview.levelChanged, true);
    assert.equal(
      preview.levelChangeSummary,
      "Displayed level changes from Good to Warning.",
    );
    assert.match(html, /Exact value: 100250 tokens \(not rounded\)/);
    assert.match(html, /Alternative value: 100000 tokens/);
    assert.match(html, /Displayed level changes from Good to Warning\./);
    assert.match(html, /Neither value is automatically rounded/);
  });
}

test("fresh readings include current residents even when the free-space value repeats", () => {
  const input = loadAfterMeasurement(80_000, [
    { id: "skill", kind: "skill", tokens: 20_000 },
  ]);
  const original = structuredClone(input);
  for (const [freeSpace, score, level] of [
    [60_000, "63", "Slow down"],
    [80_000, "50.5", "Slow down"],
  ]) {
    const preview = previewContextAnswerRounding({
      ...input,
      report: { totalWindow: null, freeSpace },
    });
    for (const row of [preview.exact, preview.alternative]) {
      assert.equal(row.freeSpaceTokens, freeSpace);
      assert.equal(row.freeSpaceIsEstimate, false);
      assert.equal(row.scoreDisplay, score);
      assert.equal(row.levelLabel, level);
      assert.match(row.windowLabel, /setting: .*tokens \(estimate/);
    }
  }
  assert.deepEqual(input, original);
});

test("only explicit reuse of a matching reading keeps its original residents", () => {
  const input = loadAfterMeasurement(
    70_000,
    [
      { id: "resident", kind: "skill", tokens: 15_000 },
      { id: "new", kind: "skill", tokens: 5_000 },
      {
        id: "deferred",
        kind: "tool",
        tokens: 90_000,
        definitionInContext: false,
      },
    ],
    [{ id: "resident", kind: "skill", tokens: 10_000 }],
  );
  const reused = previewContextAnswerRounding({
    ...input,
    freshMeasurement: false,
  });
  // The expansion and new load each cost 5,000. Two items occupy 20,000 of 80,000.
  for (const row of [reused.exact, reused.alternative]) {
    assert.equal(row.freeSpaceLabel, "Free space: 60000 tokens (estimate)");
    assert.equal(row.scoreDisplay, "63.5");
  }
  assert.doesNotMatch(reused.announcement, /live report/);

  const changed = previewContextAnswerRounding({
    ...input,
    freshMeasurement: false,
    report: { totalWindow: null, freeSpace: 60_000 },
  });
  assert.equal(changed.exact.freeSpaceLabel, "Free space: 60000 tokens");
  assert.equal(changed.exact.scoreDisplay, "63.5");
});

const skillA = { id: "a", kind: "skill", tokens: 10_000 };
const skillB = { id: "b", kind: "skill", tokens: 5_000 };
const deferredTool = {
  id: "deferred",
  kind: "tool",
  tokens: 90_000,
  definitionInContext: false,
};

for (const { change, measured, current, estimate } of [
  {
    change: "the same residents in a different order and a deferred tool",
    measured: [skillA, skillB],
    current: [skillB, deferredTool, skillA],
    estimate: false,
  },
  {
    change: "an equal-size replacement",
    measured: [skillA],
    current: [{ ...skillA, id: "replacement" }],
    estimate: true,
  },
  {
    change: "a different kind under the same ID",
    measured: [skillA],
    current: [{ ...skillA, kind: "tool" }],
    estimate: true,
  },
  {
    change: "offsetting changes in resident sizes",
    measured: [skillA, skillB],
    current: [
      { ...skillA, tokens: 9_000 },
      { ...skillB, tokens: 6_000 },
    ],
    estimate: true,
  },
  {
    change: "a removed zero-token resident",
    measured: [skillA, { ...skillB, tokens: 0 }],
    current: [skillA],
    estimate: true,
  },
]) {
  test(`labels replayed free space with ${change}`, () => {
    const report = { totalWindow: null, freeSpace: 70_000 };
    const context = changeContext(
      snapshotWith(current),
      { type: "load", items: [] },
      { phase: "mid-session", report, userSetting: comparison.exactTokens },
      measured,
    );
    const input = { ...comparison, report, context, freshMeasurement: false };
    const preview = previewContextAnswerRounding(input);
    const label = estimate
      ? "Free space: 70000 tokens (estimate)"
      : "Free space: 70000 tokens";
    for (const row of [preview.exact, preview.alternative]) {
      assert.equal(row.freeSpaceTokens, 70_000);
      assert.equal(row.freeSpaceIsEstimate, estimate);
      assert.equal(row.freeSpaceLabel, label);
    }
    const html = renderNodes(contextAnswerRoundingPreview(input).body);
    assert.ok(html.includes(`Exact ${label}<`));
    assert.ok(html.includes(`Alternative ${label}<`));
  });
}

test("reports one overflow against the active full window even at start with free space", () => {
  const context = snapshotWith([{ id: "skill", kind: "skill", tokens: 2_000 }]);
  for (const [phase, freeSpace] of [
    ["mid-session", null],
    ["start", 500],
  ]) {
    const input = {
      ...comparison,
      context,
      phase,
      report: { totalWindow: 1_500, freeSpace },
    };
    const html = renderNodes(contextAnswerRoundingPreview(input).body);
    assert.equal(html.match(/class="error"/g)?.length, 1);
    assert.match(
      html,
      /Current occupancy exceeds the reported full context window\./,
    );
    assert.doesNotMatch(html, /exceeds the (exact|alternative)/);
  }
});

test("reports one overflow against measured free space even with a larger total window", () => {
  const input = loadAfterMeasurement(1_500, [
    { id: "skill", kind: "skill", tokens: 2_000 },
  ]);
  const view = contextAnswerRoundingPreview({
    ...input,
    report: { ...input.report, totalWindow: 128_000 },
    freshMeasurement: false,
  });
  const html = renderNodes(view.body);
  assert.equal(html.match(/class="error"/g)?.length, 1);
  assert.match(html, /Additional occupancy exceeds the measured free space\./);
  assert.doesNotMatch(html, /exceeds the [^<]*window/);
});

test("a decimal exact fit leaves zero estimated space without an overflow", () => {
  const input = loadAfterMeasurement(0.3, [
    { id: "a", kind: "skill", tokens: 0.1 },
    { id: "b", kind: "skill", tokens: 0.2 },
  ]);
  for (const report of [input.report, { totalWindow: 0.3, freeSpace: null }]) {
    const request = { ...input, report, freshMeasurement: false };
    const preview = previewContextAnswerRounding(request);
    for (const row of [preview.exact, preview.alternative]) {
      assert.equal(row.freeSpaceTokens, 0);
      assert.equal(row.freeSpaceLabel, "Free space: 0 tokens (estimate)");
      assert.equal(row.exceedsOccupancy, false);
      assert.equal(row.scoreDisplay, "251");
    }
    assert.doesNotMatch(
      renderNodes(contextAnswerRoundingPreview(request).body),
      /exceeds/,
    );
  }
});

test("subtracts decimal usage before rounding the remaining space", () => {
  for (const [freeSpace, tokens] of [
    [0.3, 0.1],
    [3e-12, 1e-12],
  ]) {
    const input = loadAfterMeasurement(
      freeSpace,
      [{ id: "new", kind: "skill", tokens }],
      [{ id: "resident", kind: "skill", tokens: 90_000 }],
    );
    const preview = previewContextAnswerRounding({
      ...input,
      freshMeasurement: false,
    });
    assert.equal(preview.exact.freeSpaceTokens, 2 * tokens);
    assert.equal(preview.exact.freeSpaceIsEstimate, true);
  }
});

test("handles an overfull window without inventing negative free space", () => {
  const context = snapshotWith(
    [
      { id: "skill-large", kind: "skill", tokens: 80_000 },
      { id: "tool-resident", kind: "tool", tokens: 22_000 },
      {
        id: "tool-deferred",
        kind: "tool",
        tokens: 500_000,
        definitionInContext: false,
      },
    ],
    102_500,
  );
  const preview = previewContextAnswerRounding({
    key,
    report: noReport,
    saved: { state: "set", tokens: 102_500 },
    exactTokens: 102_500,
    alternativeValues: { tokens: ["100000"] },
    context,
  });
  const html = renderNodes(
    contextAnswerRoundingPreview({
      key,
      report: noReport,
      saved: { state: "set", tokens: 102_500 },
      exactTokens: 102_500,
      alternativeValues: { tokens: ["100000"] },
      context,
    }).body,
  );

  assert.equal(preview.exact.freeSpaceTokens, 500);
  assert.equal(preview.exact.exceedsOccupancy, false);
  assert.equal(preview.alternative.freeSpaceTokens, null);
  assert.equal(preview.alternative.exceedsOccupancy, true);
  assert.equal(preview.alternative.freeSpaceLabel, "Free space not known");
  assert.match(
    html,
    /Current occupancy exceeds the alternative context window estimate\./,
  );
});

test("counts retained text after unload when estimating free space and level", () => {
  const loaded = snapshotWith(
    [
      { id: "skill-retained", kind: "skill", tokens: 30_000 },
      { id: "skill-removed", kind: "skill", tokens: 10_000 },
    ],
    100_000,
  );
  // Unload both, but only skill-removed leaves context; skill-retained stays.
  const afterUnload = changeContext(
    loaded,
    {
      type: "unload",
      ids: ["skill-retained", "skill-removed"],
      removedIds: ["skill-removed"],
    },
    { phase: "mid-session", report: noReport, userSetting: 100_000 },
  );

  const preview = previewContextAnswerRounding({
    key,
    report: noReport,
    saved: { state: "set", tokens: 100_500 },
    exactTokens: 100_500,
    alternativeValues: { tokens: ["100000"] },
    context: afterUnload,
  });

  // Only the 30,000 retained tokens remain counted.
  assert.equal(preview.exact.freeSpaceTokens, 70_500);
  assert.equal(preview.alternative.freeSpaceTokens, 70_000);
  assert.equal(preview.exact.freeSpaceIsEstimate, true);
  assert.equal(preview.alternative.freeSpaceIsEstimate, true);
  assert.match(preview.exact.freeSpaceLabel, /estimate/);
  assert.match(preview.alternative.freeSpaceLabel, /estimate/);
});

test("rejects invalid alternative entries without altering the exact or saved values", () => {
  for (const raw of ["", "100,000", "100k", "100000.5", "999", "100000001"]) {
    const preview = previewContextAnswerRounding({
      key,
      report: noReport,
      saved: { state: "set", tokens: 100_250 },
      exactTokens: 100_250,
      alternativeValues: { tokens: [raw] },
    });
    assert.equal(preview.alternativeStatus, "invalid", raw);
    assert.equal(preview.alternative, null, raw);
    assert.equal(preview.differenceTokens, null, raw);
    assert.equal(preview.levelChanged, false, raw);
    assert.equal(preview.exactTokens, 100_250, raw);
    assert.deepEqual(preview.saved, { state: "set", tokens: 100_250 }, raw);
    assert.match(
      preview.alternativeProblem ?? "",
      /whole number using digits only|context size from 1,000 to 100,000,000 tokens/i,
      raw,
    );
  }
});

test("live size report fixture takes precedence over both exact and alternative values", () => {
  const context = snapshotWith(
    [{ id: "skill-active", kind: "skill", tokens: 20_000 }],
    100_250,
  );
  const report = { totalWindow: 128_000, freeSpace: 50_000 };
  const preview = previewContextAnswerRounding({
    key,
    report,
    saved: { state: "set", tokens: 100_250 },
    exactTokens: 100_250,
    alternativeValues: { tokens: ["100000"] },
    context,
  });
  const html = renderNodes(
    contextAnswerRoundingPreview({
      key,
      report,
      saved: { state: "set", tokens: 100_250 },
      exactTokens: 100_250,
      alternativeValues: { tokens: ["100000"] },
      context,
    }).body,
  );

  assert.equal(preview.reportTakesPriority, true);
  for (const row of [preview.exact, preview.alternative]) {
    assert.equal(row.windowTokens, 128_000);
    assert.equal(
      row.windowLabel,
      "Full context window (agent reported): 128000 tokens",
    );
  }
  assert.equal(
    html.match(/Full context window \(agent reported\): 128000 tokens/g)
      ?.length,
    2,
  );
  assert.match(preview.priorityReason ?? "", /takes? precedence/i);
  assert.equal(preview.exact.freeSpaceTokens, 50_000);
  assert.equal(preview.alternative.freeSpaceTokens, 50_000);
  assert.equal(preview.exact.freeSpaceLabel, "Free space: 50000 tokens");
  assert.equal(preview.alternative.freeSpaceLabel, "Free space: 50000 tokens");
  assert.equal(preview.exact.level, preview.alternative.level);
  assert.equal(preview.levelChanged, false);
  assert.match(html, /takes? precedence/i);
});

test("preserves once-per-model prompt and skip behavior with zero writes", async () => {
  const file = memoryFile(
    JSON.stringify({ [JSON.stringify([key.agent, key.model])]: "skipped" }),
  );
  const store = openContextSizes(file);

  const skipped = await store.get(key);
  assert.equal(shouldAskContextSize(null, skipped, true), false);

  const otherModel = { agent: "codex", model: "model-b" };
  const unasked = await store.get(otherModel);
  assert.equal(shouldAskContextSize(null, unasked, true), true);

  const preview = previewContextAnswerRounding({
    key,
    report: noReport,
    saved: skipped,
    exactTokens: 100_250,
    alternativeValues: { tokens: ["100000"] },
  });
  const html = renderNodes(
    contextAnswerRoundingPreview({
      key,
      report: noReport,
      saved: skipped,
      exactTokens: 100_250,
      alternativeValues: { tokens: ["100000"] },
    }).body,
  );

  assert.deepEqual(preview.saved, { state: "skipped" });
  assert.match(html, /Saved answer: skipped \(unchanged\)/);
  assert.deepEqual(await store.get(key), { state: "skipped" });
  assert.deepEqual(await store.get(otherModel), { state: "unasked" });
  assert.equal(file.writes, 0);
});

test("validates agent, model, and exact token input boundaries", () => {
  assert.throws(
    () =>
      previewContextAnswerRounding({
        key: { agent: " ", model: "model-a" },
        report: noReport,
        saved: { state: "unasked" },
        exactTokens: 100_000,
        alternativeValues: {},
      }),
    TypeError,
  );
  assert.throws(
    () =>
      previewContextAnswerRounding({
        key,
        report: noReport,
        saved: { state: "unasked" },
        exactTokens: 100_000.5,
        alternativeValues: {},
      }),
    RangeError,
  );
  assert.throws(
    () =>
      previewContextAnswerRounding({
        key,
        report: noReport,
        saved: { state: "unasked" },
        exactTokens: 999,
        alternativeValues: {},
      }),
    RangeError,
  );
});
