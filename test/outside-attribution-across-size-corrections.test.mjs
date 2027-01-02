import test from "node:test";
import assert from "node:assert/strict";
import { filterOtherItems } from "../packages/picker/src/other-usage-summary.ts";
import { summarizeOtherItems } from "../packages/picker/src/other-items.ts";
import {
  describeOtherItemsAttributionShift,
  otherItemsAttributionShiftSection,
} from "../packages/picker/src/other-items-attribution-shift.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const warning = (score) => ({
  score,
  level: "good",
  label: "Good",
  symbol: "✓",
  message: null,
  note: "Estimate.",
  confirm: "none",
});

const row = (id, kind, name, tokens) => ({ id, kind, name, tokens });
const snapshot = (loaded, staying, score) => ({
  loaded,
  staying,
  warning: warning(score),
});
const item = (kind, name, tokens) => ({ kind, name, tokens });

test("keeps separate attribution stable across refresh size corrections", () => {
  const reported = {
    supported: true,
    items: [
      item("skill", "shared", 100),
      item("tool", "shared", 80),
      item("skill", "retained", 30),
      item("tool", "returns", 0),
      item("tool", "unknown", null),
    ],
  };
  const previous = snapshot(
    [
      row("skill-shared", "skill", "shared", 110),
      row("skill-retained", "skill", "retained", 35),
      row("tool-returns", "tool", "returns", 15),
    ],
    [],
    "42",
  );
  const current = snapshot(
    [row("tool-shared", "tool", "shared", 190)],
    [row("skill-retained", "skill", "retained", 18)],
    "18",
  );

  const reportBefore = structuredClone(reported);
  const previousBefore = structuredClone(previous);
  const currentBefore = structuredClone(current);
  const shift = describeOtherItemsAttributionShift(reported, previous, current);

  assert.equal(shift.supported, true);
  assert.deepEqual(shift.nowSeparate, [
    {
      ...item("skill", "shared", 100),
      attribution: "loaded",
      previousState: "loaded",
      currentState: "separate",
    },
    {
      ...item("tool", "returns", 0),
      attribution: "loaded",
      previousState: "loaded",
      currentState: "separate",
    },
  ]);
  assert.deepEqual(shift.noLongerSeparate, [
    {
      ...item("tool", "shared", 80),
      attribution: "loaded",
      previousState: "separate",
      currentState: "loaded",
    },
  ]);
  assert.deepEqual(shift.retainedStillExcluded, [
    {
      ...item("skill", "retained", 30),
      attribution: "staying",
      previousState: "loaded",
      currentState: "staying",
    },
  ]);
  assert.deepEqual(shift.beforeSummary, {
    count: 2,
    knownTokens: 80,
    unknownSizes: 1,
  });
  assert.deepEqual(shift.afterSummary, {
    count: 3,
    knownTokens: 100,
    unknownSizes: 1,
  });

  const html = renderNodes([
    otherItemsAttributionShiftSection(reported, previous, current),
  ]);
  assert.match(
    html,
    /Before: 2 items: about 80 tokens \(estimate\), plus 1 item of unknown size/,
  );
  assert.match(
    html,
    /After: 3 items: about 100 tokens \(estimate\), plus 1 item of unknown size/,
  );
  assert.match(html, /skill shared: about 100 tokens/);
  assert.match(html, /tool returns: about 0 tokens/);
  assert.match(html, /tool shared: about 80 tokens.*now loaded by Tool Belts/);
  assert.match(
    html,
    /skill retained: about 30 tokens.*still retained in context by Tool Belts/,
  );
  assert.doesNotMatch(html, /<button\b|<form\b|<input\b|<select\b/i);
  assert.deepEqual(reported, reportBefore);
  assert.deepEqual(previous, previousBefore);
  assert.deepEqual(current, currentBefore);
  assert.equal(previous.warning.score, "42");
  assert.equal(current.warning.score, "18");

  const corrected = {
    supported: true,
    items: [
      item("skill", "shared", 125),
      item("tool", "shared", 80),
      item("skill", "retained", 30),
      item("tool", "returns", 45),
      item("tool", "unknown", null),
    ],
  };
  const correctedShift = describeOtherItemsAttributionShift(
    corrected,
    current,
    current,
  );
  const directFreshSummary = summarizeOtherItems(
    filterOtherItems(corrected, current).items,
  );
  assert.deepEqual(correctedShift.afterSummary, directFreshSummary);
  assert.deepEqual(directFreshSummary, {
    count: 3,
    knownTokens: 170,
    unknownSizes: 1,
  });
  assert.deepEqual(correctedShift.nowSeparate, []);
  assert.deepEqual(correctedShift.noLongerSeparate, []);

  const empty = { supported: true, items: [] };
  const emptyShift = describeOtherItemsAttributionShift(
    empty,
    current,
    current,
  );
  assert.equal(emptyShift.supported, true);
  assert.deepEqual(emptyShift.afterSummary, {
    count: 0,
    knownTokens: 0,
    unknownSizes: 0,
  });
  const unsupported = describeOtherItemsAttributionShift(
    { supported: false, reason: "inventory reporting unavailable" },
    current,
    current,
  );
  assert.deepEqual(unsupported, {
    supported: false,
    reason: "inventory reporting unavailable",
    nowSeparate: [],
    noLongerSeparate: [],
    retainedStillExcluded: [],
    beforeSummary: null,
    afterSummary: null,
  });
  const unsupportedHtml = renderNodes([
    otherItemsAttributionShiftSection(
      { supported: false, reason: "inventory reporting unavailable" },
      current,
      current,
    ),
  ]);
  assert.match(
    unsupportedHtml,
    /does not report other items: inventory reporting unavailable/,
  );
  assert.doesNotMatch(
    unsupportedHtml,
    /Before:|After:|0 items|Now counted separately/,
  );
});
