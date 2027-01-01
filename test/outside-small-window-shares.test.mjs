import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { otherItemsContextShareSection } from "../packages/picker/src/other-items-context-share.ts";
import { loadedItemsWithOtherView } from "../packages/picker/src/other-usage-summary.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const MILLION_WINDOW = 1_000_000;

const warning = Object.freeze({
  score: "12",
  level: "good",
  label: "Good",
  symbol: "✓",
  message: "The load is small.",
  note: "Estimate.",
  confirm: "none",
});

const row = (id, kind, name, tokens) =>
  Object.freeze({ id, kind, name, tokens });

const snapshot = (loaded = [], staying = []) =>
  Object.freeze({
    loaded: Object.freeze(loaded),
    staying: Object.freeze(staying),
    warning,
  });

const html = (report, current, totalWindow) =>
  renderNodes([otherItemsContextShareSection(report, current, totalWindow)]);

const scoreFor = (current, totalWindow = MILLION_WINDOW) =>
  calculateLoadScore({
    items: [...current.loaded, ...current.staying].map(({ kind, tokens }) => ({
      kind,
      tokens,
      loaded: true,
    })),
    totalContext: totalWindow,
  });

test("single small tool in a million-token window uses less-than wording instead of zero", () => {
  const current = snapshot([row("loaded-1", "tool", "active", 300)]);
  const beforeScore = scoreFor(current);

  const rendered = html(
    {
      supported: true,
      items: [{ kind: "tool", name: "tiny-helper", tokens: 200 }],
    },
    current,
    MILLION_WINDOW,
  );

  assert.match(rendered, /1 item: about 200 tokens \(estimate\)/);
  assert.match(
    rendered,
    /Estimated share of the reported total window: less than 0\.1%\./,
  );
  assert.doesNotMatch(rendered, /about 0%|<button\b|<form\b|<input\b/i);
  assert.deepEqual(scoreFor(current), beforeScore);
});

test("partial report with tiny positive known portion retains qualification without a rounded lower bound", () => {
  const current = snapshot();
  const rendered = html(
    {
      supported: true,
      items: [
        { kind: "tool", name: "tiny-known", tokens: 200 },
        { kind: "skill", name: "opaque-skill", tokens: null },
      ],
    },
    current,
    MILLION_WINDOW,
  );

  assert.match(
    rendered,
    /2 items: about 200 tokens \(estimate\), plus 1 item of unknown size/,
  );
  assert.match(
    rendered,
    /Known sizes alone occupy less than 0\.1% of the reported total window; the total share may be higher because some item sizes are unknown\./,
  );
  assert.doesNotMatch(
    rendered,
    /At least about|about 0%|<button\b|<form\b|<input\b/i,
  );
});

test("all-unknown report does not suggest the measured share is zero", () => {
  const rendered = html(
    {
      supported: true,
      items: [
        { kind: "tool", name: "unknown-tool", tokens: null },
        { kind: "skill", name: "unknown-skill", tokens: null },
      ],
    },
    snapshot(),
    MILLION_WINDOW,
  );

  assert.match(rendered, /2 items: Size not known/);
  assert.match(
    rendered,
    /Estimated share of the reported total window: not known because no item sizes were reported\./,
  );
  assert.doesNotMatch(rendered, /0%|less than 0\.1%|At least about/i);
});

test("exact zero stays distinct from tiny positive and unknown sizes", () => {
  const zeroRendered = html(
    {
      supported: true,
      items: [{ kind: "tool", name: "zero-tool", tokens: 0 }],
    },
    snapshot(),
    MILLION_WINDOW,
  );

  assert.match(zeroRendered, /1 item: about 0 tokens \(estimate\)/);
  assert.match(
    zeroRendered,
    /Estimated share of the reported total window: about 0%\./,
  );
  assert.doesNotMatch(zeroRendered, /less than 0\.1%|not known/i);

  const mixedZeroRendered = html(
    {
      supported: true,
      items: [
        { kind: "tool", name: "zero-tool", tokens: 0 },
        { kind: "skill", name: "unknown-skill", tokens: null },
      ],
    },
    snapshot(),
    MILLION_WINDOW,
  );

  assert.match(
    mixedZeroRendered,
    /Known sizes alone occupy 0% of the reported total window; the total share may be higher because some item sizes are unknown\./,
  );
  assert.doesNotMatch(mixedZeroRendered, /less than 0\.1%|At least about/i);
});

test("handles the one-decimal rounding transition at 0.05% cleanly", () => {
  const below = html(
    {
      supported: true,
      items: [{ kind: "tool", name: "below", tokens: 499 }],
    },
    snapshot(),
    MILLION_WINDOW,
  );
  assert.match(
    below,
    /Estimated share of the reported total window: less than 0\.1%\./,
  );
  assert.doesNotMatch(below, /about 0%/);

  const atTransition = html(
    {
      supported: true,
      items: [{ kind: "tool", name: "at-half-tenth", tokens: 500 }],
    },
    snapshot(),
    MILLION_WINDOW,
  );
  assert.match(
    atTransition,
    /Estimated share of the reported total window: about 0\.1%\./,
  );
  assert.doesNotMatch(atTransition, /less than 0\.1%/);

  const partialBelow = html(
    {
      supported: true,
      items: [
        { kind: "tool", name: "below", tokens: 499 },
        { kind: "skill", name: "unknown", tokens: null },
      ],
    },
    snapshot(),
    MILLION_WINDOW,
  );
  assert.match(
    partialBelow,
    /Known sizes alone occupy less than 0\.1% of the reported total window;/,
  );
  assert.doesNotMatch(partialBelow, /At least about/);

  const partialAtTransition = html(
    {
      supported: true,
      items: [
        { kind: "tool", name: "at-half-tenth", tokens: 500 },
        { kind: "skill", name: "unknown", tokens: null },
      ],
    },
    snapshot(),
    MILLION_WINDOW,
  );
  assert.match(
    partialAtTransition,
    /At least about 0\.1% of the reported total window is occupied by these items, based on known sizes\./,
  );
});

test("rows filtered out as retained leave only remaining items for share calculation and preserve score and unload controls", () => {
  const current = snapshot(
    [row("l1", "skill", "active-skill", 1_000)],
    [row("r1", "tool", "retained-tool", 50_000)],
  );
  const beforeScore = scoreFor(current);

  const smallRemainderReport = {
    supported: true,
    items: [
      { kind: "tool", name: "retained-tool", tokens: 50_000 },
      { kind: "tool", name: "tiny-outside", tokens: 100 },
    ],
  };

  const smallRemainderHtml = html(
    smallRemainderReport,
    current,
    MILLION_WINDOW,
  );
  assert.match(smallRemainderHtml, /1 item: about 100 tokens \(estimate\)/);
  assert.match(
    smallRemainderHtml,
    /Estimated share of the reported total window: less than 0\.1%\./,
  );
  assert.doesNotMatch(smallRemainderHtml, /retained-tool|about 0%/);
  assert.doesNotMatch(smallRemainderHtml, /<button\b|<form\b|<input\b/i);

  const view = loadedItemsWithOtherView(current, smallRemainderReport);
  const viewHtml = renderNodes(view.body);
  assert.match(viewHtml, /Unload active-skill<\/button>/);
  assert.doesNotMatch(viewHtml, /Unload tiny-outside/);

  const onlyUnknownLeftHtml = html(
    {
      supported: true,
      items: [
        { kind: "tool", name: "retained-tool", tokens: 50_000 },
        { kind: "skill", name: "unknown-outside", tokens: null },
      ],
    },
    current,
    MILLION_WINDOW,
  );
  assert.match(onlyUnknownLeftHtml, /not known because no item sizes/);
  assert.doesNotMatch(onlyUnknownLeftHtml, /retained-tool|0%|less than 0\.1%/);

  const noneLeftHtml = html(
    {
      supported: true,
      items: [{ kind: "tool", name: "retained-tool", tokens: 50_000 }],
    },
    current,
    MILLION_WINDOW,
  );
  assert.match(noneLeftHtml, /None reported/);
  assert.match(
    noneLeftHtml,
    /Estimated share of the reported total window: about 0%\./,
  );
  assert.doesNotMatch(noneLeftHtml, /less than 0\.1%|not known/i);

  assert.deepEqual(scoreFor(current), beforeScore);
});

test("rejects invalid totalWindow values without side effects", () => {
  const report = {
    supported: true,
    items: [{ kind: "tool", name: "tiny", tokens: 1 }],
  };
  const current = snapshot([row("l1", "tool", "active", 300)]);
  const beforeScore = scoreFor(current);

  for (const invalid of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => otherItemsContextShareSection(report, current, invalid),
      RangeError,
    );
  }
  assert.deepEqual(scoreFor(current), beforeScore);
});
