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

test("detects a small difference crossing a displayed warning level", () => {
  const context = snapshotWith(
    [{ id: "skill-1", kind: "skill", tokens: 9_800 }],
    100_250,
  );
  const preview = previewContextAnswerRounding({
    key,
    report: noReport,
    saved: { state: "set", tokens: 100_250 },
    exactTokens: 100_250,
    alternativeValues: { tokens: ["100000"] },
    context,
  });
  const view = contextAnswerRoundingPreview({
    key,
    report: noReport,
    saved: { state: "set", tokens: 100_250 },
    exactTokens: 100_250,
    alternativeValues: { tokens: ["100000"] },
    context,
  });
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
