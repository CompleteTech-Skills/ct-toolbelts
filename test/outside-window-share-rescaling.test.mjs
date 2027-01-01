import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { otherItemsContextShareSection } from "../packages/picker/src/other-items-context-share.ts";
import { summarizeOtherItemsSizeCoverage } from "../packages/picker/src/other-items-size-coverage.ts";
import { loadedItemsWithOtherView } from "../packages/picker/src/other-usage-summary.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const FREE_SPACE = 2_000;
const BASE_WINDOW = 10_000;
const DOUBLED_WINDOW = 20_000;

const warning = Object.freeze({
  score: "15.5",
  level: "good",
  label: "Good",
  symbol: "✓",
  message: "The load is small.",
  note: "Estimate.",
  confirm: "none",
});

const row = (id, kind, name, tokens) =>
  Object.freeze({ id, kind, name, tokens });

const makeSnapshot = (loaded = [], staying = []) =>
  Object.freeze({
    loaded: Object.freeze(loaded),
    staying: Object.freeze(staying),
    warning,
  });

const makeReport = (items) =>
  Object.freeze({
    supported: true,
    items: Object.freeze(items.map((item) => Object.freeze({ ...item }))),
  });

const scoreFor = (current, totalWindow) =>
  calculateLoadScore({
    items: [...current.loaded, ...current.staying].map(({ kind, tokens }) => ({
      kind,
      tokens,
      loaded: true,
    })),
    freeContext: FREE_SPACE,
    ...(totalWindow === null ? {} : { totalContext: totalWindow }),
  });

function hasInteractiveAction(node) {
  if (typeof node === "string") return false;
  const tag = node.tag.toLowerCase();
  if (tag === "form" || tag === "button" || tag === "input") return true;
  return node.children.some(hasInteractiveAction);
}

const partialReport = () =>
  makeReport([
    { kind: "skill", name: "alpha", tokens: 1_500 },
    { kind: "skill", name: "beta", tokens: 500 },
    { kind: "tool", name: "mystery-tool", tokens: null },
    { kind: "skill", name: "shared-skill", tokens: 900 },
  ]);

const completeReport = () =>
  makeReport([
    { kind: "skill", name: "alpha", tokens: 1_500 },
    { kind: "skill", name: "beta", tokens: 500 },
    { kind: "tool", name: "mystery-tool", tokens: 500 },
    { kind: "skill", name: "shared-skill", tokens: 900 },
  ]);

test("rescales lower-bound share only with total window while coverage, overlap, and score stay fixed", () => {
  const current = makeSnapshot([row("s1", "skill", "shared-skill", 120)]);
  const report = partialReport();
  const baseScore = scoreFor(current, BASE_WINDOW);

  const expectedCoverage = {
    supported: true,
    skills: {
      kind: "skill",
      totalCount: 2,
      knownCount: 2,
      knownTokens: 2_000,
      unknownCount: 0,
    },
    tools: {
      kind: "tool",
      totalCount: 1,
      knownCount: 0,
      knownTokens: 0,
      unknownCount: 1,
    },
    totalCount: 3,
    knownCount: 2,
    knownTokens: 2_000,
    unknownCount: 1,
  };

  assert.deepEqual(
    summarizeOtherItemsSizeCoverage(report, current),
    expectedCoverage,
  );

  // Base window: 2,000 / 10,000 = 20% (lower bound)
  const baseSection = otherItemsContextShareSection(
    report,
    current,
    BASE_WINDOW,
  );
  assert.equal(hasInteractiveAction(baseSection), false);
  const baseHtml = renderNodes([baseSection]);
  assert.match(
    baseHtml,
    /3 items: about 2000 tokens \(estimate\), plus 1 item of unknown size/,
  );
  assert.match(
    baseHtml,
    /At least about 20% of the reported total window is occupied by these items, based on known sizes\./,
  );
  assert.match(baseHtml, /total window differs from free space/i);
  assert.doesNotMatch(baseHtml, /skill shared-skill/);
  assert.doesNotMatch(baseHtml, /<(form|button|input)\b/i);
  assert.deepEqual(scoreFor(current, BASE_WINDOW), baseScore);

  // Double the total window: 2,000 / 20,000 = 10% (lower bound)
  assert.deepEqual(
    summarizeOtherItemsSizeCoverage(report, current),
    expectedCoverage,
  );
  const doubledSection = otherItemsContextShareSection(
    report,
    current,
    DOUBLED_WINDOW,
  );
  assert.equal(hasInteractiveAction(doubledSection), false);
  const doubledHtml = renderNodes([doubledSection]);
  assert.match(
    doubledHtml,
    /At least about 10% of the reported total window is occupied by these items, based on known sizes\./,
  );
  assert.match(doubledHtml, /1 item of unknown size/);
  assert.doesNotMatch(doubledHtml, /skill shared-skill/);
  assert.doesNotMatch(doubledHtml, /<(form|button|input)\b/i);
  assert.deepEqual(scoreFor(current, DOUBLED_WINDOW), baseScore);

  // Remove the total window: percentage disappears while inventory remains
  assert.deepEqual(
    summarizeOtherItemsSizeCoverage(report, current),
    expectedCoverage,
  );
  const removedSection = otherItemsContextShareSection(report, current, null);
  assert.equal(hasInteractiveAction(removedSection), false);
  const removedHtml = renderNodes([removedSection]);
  assert.match(
    removedHtml,
    /3 items: about 2000 tokens \(estimate\), plus 1 item of unknown size/,
  );
  assert.doesNotMatch(removedHtml, /%|reported total window/i);
  assert.doesNotMatch(removedHtml, /skill shared-skill/);
  assert.doesNotMatch(removedHtml, /<(form|button|input)\b/i);
  assert.deepEqual(scoreFor(current, null), baseScore);

  // Restore the total window while overlap remains: matches initial output exactly
  assert.deepEqual(
    summarizeOtherItemsSizeCoverage(report, current),
    expectedCoverage,
  );
  const restoredSection = otherItemsContextShareSection(
    report,
    current,
    BASE_WINDOW,
  );
  assert.equal(hasInteractiveAction(restoredSection), false);
  const restoredHtml = renderNodes([restoredSection]);
  assert.equal(restoredHtml, baseHtml);
  assert.deepEqual(scoreFor(current, BASE_WINDOW), baseScore);
});

test("correcting the last missing measurement removes the lower-bound qualification", () => {
  const current = makeSnapshot([row("s1", "skill", "shared-skill", 120)]);
  const beforeScore = scoreFor(current, BASE_WINDOW);
  const partial = partialReport();
  const complete = completeReport();

  const partialCoverage = summarizeOtherItemsSizeCoverage(partial, current);
  const completeCoverage = summarizeOtherItemsSizeCoverage(complete, current);
  assert.equal(partialCoverage.supported, true);
  assert.equal(completeCoverage.supported, true);
  assert.equal(partialCoverage.unknownCount, 1);
  assert.deepEqual(completeCoverage, {
    supported: true,
    skills: {
      kind: "skill",
      totalCount: 2,
      knownCount: 2,
      knownTokens: 2_000,
      unknownCount: 0,
    },
    tools: {
      kind: "tool",
      totalCount: 1,
      knownCount: 1,
      knownTokens: 500,
      unknownCount: 0,
    },
    totalCount: 3,
    knownCount: 3,
    knownTokens: 2_500,
    unknownCount: 0,
  });

  // Base window: 2,500 / 10,000 = 25% without lower-bound wording
  const baseSection = otherItemsContextShareSection(
    complete,
    current,
    BASE_WINDOW,
  );
  assert.equal(hasInteractiveAction(baseSection), false);
  const baseHtml = renderNodes([baseSection]);
  assert.match(baseHtml, /3 items: about 2500 tokens \(estimate\)/);
  assert.match(
    baseHtml,
    /Estimated share of the reported total window: about 25%\./,
  );
  assert.doesNotMatch(baseHtml, /At least about|unknown size/i);
  assert.doesNotMatch(baseHtml, /skill shared-skill/);

  // Doubled window: 2,500 / 20,000 = 12.5% without lower-bound wording
  const doubledHtml = renderNodes([
    otherItemsContextShareSection(complete, current, DOUBLED_WINDOW),
  ]);
  assert.match(
    doubledHtml,
    /Estimated share of the reported total window: about 12\.5%\./,
  );
  assert.doesNotMatch(doubledHtml, /At least about|unknown size/i);
  assert.doesNotMatch(doubledHtml, /skill shared-skill/);

  // Removed window: percentage disappears
  const removedHtml = renderNodes([
    otherItemsContextShareSection(complete, current, null),
  ]);
  assert.doesNotMatch(removedHtml, /%|reported total window/i);
  assert.doesNotMatch(removedHtml, /skill shared-skill/);

  // Restored window: exact match with initial complete rendering
  const restoredHtml = renderNodes([
    otherItemsContextShareSection(complete, current, BASE_WINDOW),
  ]);
  assert.equal(restoredHtml, baseHtml);
  assert.deepEqual(scoreFor(current, BASE_WINDOW), beforeScore);
});

test("omits share when total window is zero and rejects invalid window values without side effects", () => {
  const current = makeSnapshot([row("s1", "skill", "shared-skill", 120)]);
  const report = partialReport();
  const baseScore = scoreFor(current, BASE_WINDOW);

  const zeroHtml = renderNodes([
    otherItemsContextShareSection(report, current, 0),
  ]);
  assert.match(
    zeroHtml,
    /3 items: about 2000 tokens \(estimate\), plus 1 item of unknown size/,
  );
  assert.doesNotMatch(zeroHtml, /%|reported total window/i);
  assert.doesNotMatch(zeroHtml, /skill shared-skill/);

  for (const invalid of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => otherItemsContextShareSection(report, current, invalid),
      RangeError,
    );
  }
  assert.deepEqual(scoreFor(current, BASE_WINDOW), baseScore);
});

test("external items never gain unload controls in the combined view and keep the score unchanged", () => {
  const current = makeSnapshot([row("s1", "skill", "shared-skill", 120)]);
  const partial = partialReport();
  const complete = completeReport();
  const beforeScore = scoreFor(current, BASE_WINDOW);

  const view = loadedItemsWithOtherView(current, partial);
  const viewHtml = renderNodes(view.body);
  assert.match(
    viewHtml,
    /name="item" value="s1".*?>Unload shared-skill<\/button>/,
  );
  assert.doesNotMatch(viewHtml, /Unload alpha|Unload beta|Unload mystery-tool/);
  assert.equal(hasInteractiveAction(view.body.at(-1)), false);

  const shareSection = otherItemsContextShareSection(
    complete,
    current,
    BASE_WINDOW,
  );
  assert.equal(hasInteractiveAction(shareSection), false);
  assert.deepEqual(scoreFor(current, BASE_WINDOW), beforeScore);
  assert.deepEqual(scoreFor(current, DOUBLED_WINDOW), beforeScore);
  assert.deepEqual(scoreFor(current, null), beforeScore);
  assert.deepEqual(current.warning, warning);
});
