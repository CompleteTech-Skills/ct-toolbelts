import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  describeOtherItemsAttributionShift,
  otherItemsAttributionShiftSection,
} from "../packages/picker/src/other-items-attribution-shift.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const warningA = {
  score: "42",
  level: "warning",
  label: "Warning",
  symbol: "!",
  message: "Results may suffer.",
  note: "Estimate.",
  confirm: "none",
};

const warningB = {
  score: "18",
  level: "good",
  label: "Good",
  symbol: "✓",
  message: null,
  note: "Estimate.",
  confirm: "none",
};

const row = (id, kind, name, tokens = 100) => ({ id, kind, name, tokens });
const snapshot = (loaded = [], staying = [], warning = warningA) => ({
  loaded,
  staying,
  warning,
});

function renderSection(report, previous, current) {
  return renderNodes([
    otherItemsAttributionShiftSection(report, previous, current),
  ]);
}

test("identifies rows now counted separately and no longer shown separately with mixed kinds", () => {
  const report = {
    supported: true,
    items: [
      { kind: "skill", name: "shared", tokens: 300 },
      { kind: "tool", name: "shared", tokens: 200 },
      { kind: "tool", name: "search", tokens: 120 },
      { kind: "skill", name: "notes", tokens: 80 },
      { kind: "tool", name: "mystery", tokens: null },
    ],
  };

  const previous = snapshot(
    [row("s-shared", "skill", "shared", 300)],
    [],
    warningA,
  );
  const current = snapshot(
    [
      row("t-shared", "tool", "shared", 200),
      row("t-mystery", "tool", "mystery", 0),
    ],
    [row("s-notes", "skill", "notes", 80)],
    warningB,
  );

  const shift = describeOtherItemsAttributionShift(report, previous, current);
  assert.equal(shift.supported, true);
  assert.deepEqual(
    shift.nowSeparate.map((item) => ({
      kind: item.kind,
      name: item.name,
      tokens: item.tokens,
      previousState: item.previousState,
    })),
    [{ kind: "skill", name: "shared", tokens: 300, previousState: "loaded" }],
  );
  assert.deepEqual(
    shift.noLongerSeparate.map((item) => ({
      kind: item.kind,
      name: item.name,
      tokens: item.tokens,
      currentState: item.currentState,
    })),
    [
      { kind: "tool", name: "shared", tokens: 200, currentState: "loaded" },
      { kind: "skill", name: "notes", tokens: 80, currentState: "staying" },
      { kind: "tool", name: "mystery", tokens: null, currentState: "loaded" },
    ],
  );
  assert.deepEqual(shift.retainedStillExcluded, []);

  assert.deepEqual(shift.beforeSummary, {
    count: 4,
    knownTokens: 400,
    unknownSizes: 1,
  });
  assert.deepEqual(shift.afterSummary, {
    count: 2,
    knownTokens: 420,
    unknownSizes: 0,
  });

  const html = renderSection(report, previous, current);
  assert.match(html, /Now counted separately/);
  assert.match(html, /skill shared: about 300 tokens \(estimate\)/);
  assert.match(html, /No longer shown separately/);
  assert.match(html, /tool shared: about 200 tokens \(estimate\)/);
  assert.match(html, /skill notes: about 80 tokens \(estimate\)/);
  assert.match(html, /tool mystery: Size not known/);
  assert.match(html, /now retained in context by Tool Belts/);
});

test("explains when an unloaded item remains in context and stays excluded", () => {
  const report = {
    supported: true,
    items: [
      { kind: "tool", name: "sticky", tokens: 150 },
      { kind: "skill", name: "outside", tokens: 50 },
    ],
  };

  const previous = snapshot([row("t-sticky", "tool", "sticky", 150)], []);
  const current = snapshot([], [row("t-sticky", "tool", "sticky", 150)]);

  const shift = describeOtherItemsAttributionShift(report, previous, current);
  assert.equal(shift.supported, true);
  assert.deepEqual(shift.nowSeparate, []);
  assert.deepEqual(shift.noLongerSeparate, []);
  assert.deepEqual(shift.retainedStillExcluded, [
    {
      kind: "tool",
      name: "sticky",
      tokens: 150,
      attribution: "staying",
      previousState: "loaded",
      currentState: "staying",
    },
  ]);

  const html = renderSection(report, previous, current);
  assert.match(html, /Unloaded but still in context/);
  assert.match(
    html,
    /tool sticky: about 150 tokens \(estimate\) \(unloaded, still retained in context by Tool Belts; remains excluded from separate inventory\)/,
  );
  assert.doesNotMatch(html, /Now counted separately/);
  assert.doesNotMatch(html, /No longer shown separately/);
});

test("tracks a retained item finally leaving context and becoming separately counted", () => {
  const report = {
    supported: true,
    items: [
      { kind: "skill", name: "linger", tokens: null },
      { kind: "tool", name: "external", tokens: 40 },
    ],
  };

  const previous = snapshot([], [row("s-linger", "skill", "linger", 90)]);
  const current = snapshot([], []);

  const shift = describeOtherItemsAttributionShift(report, previous, current);
  assert.equal(shift.supported, true);
  assert.deepEqual(shift.nowSeparate, [
    {
      kind: "skill",
      name: "linger",
      tokens: null,
      attribution: "staying",
      previousState: "staying",
      currentState: "separate",
    },
  ]);
  assert.deepEqual(shift.noLongerSeparate, []);
  assert.deepEqual(shift.retainedStillExcluded, []);
  assert.deepEqual(shift.beforeSummary, {
    count: 1,
    knownTokens: 40,
    unknownSizes: 0,
  });
  assert.deepEqual(shift.afterSummary, {
    count: 2,
    knownTokens: 40,
    unknownSizes: 1,
  });

  const html = renderSection(report, previous, current);
  assert.match(html, /Now counted separately/);
  assert.match(
    html,
    /skill linger: Size not known \(previously retained in context by Tool Belts, now counted separately\)/,
  );
  assert.match(html, /plus 1 item of unknown size/);
});

test("handles unknown sizes only and zero-token items cleanly", () => {
  const report = {
    supported: true,
    items: [
      { kind: "tool", name: "unknown-tool", tokens: null },
      { kind: "skill", name: "zero-skill", tokens: 0 },
    ],
  };

  const previous = snapshot([row("s-zero", "skill", "zero-skill", 0)], []);
  const current = snapshot([], []);

  const shift = describeOtherItemsAttributionShift(report, previous, current);
  assert.equal(shift.supported, true);
  assert.deepEqual(shift.beforeSummary, {
    count: 1,
    knownTokens: 0,
    unknownSizes: 1,
  });
  assert.deepEqual(shift.afterSummary, {
    count: 2,
    knownTokens: 0,
    unknownSizes: 1,
  });

  const html = renderSection(report, previous, current);
  assert.match(html, /Before: 1 item: Size not known\./);
  assert.match(
    html,
    /After: 2 items: about 0 tokens \(estimate\), plus 1 item of unknown size\./,
  );
});

test("avoids removal claims when reporting is unsupported", () => {
  const report = { supported: false, reason: "agent has no inventory API" };
  const previous = snapshot([row("t1", "tool", "alpha", 100)], []);
  const current = snapshot([], []);

  const shift = describeOtherItemsAttributionShift(report, previous, current);
  assert.deepEqual(shift, {
    supported: false,
    reason: "agent has no inventory API",
    nowSeparate: [],
    noLongerSeparate: [],
    retainedStillExcluded: [],
    beforeSummary: null,
    afterSummary: null,
  });

  const html = renderSection(report, previous, current);
  assert.match(
    html,
    /This agent does not report other items: agent has no inventory API/,
  );
  assert.doesNotMatch(html, /Now counted separately/);
  assert.doesNotMatch(html, /No longer shown separately/);
  assert.doesNotMatch(html, /removed/i);
  assert.doesNotMatch(html, /no longer/i);
});

test("reports no attribution changes when filtered items and attribution do not shift", () => {
  const report = {
    supported: true,
    items: [
      { kind: "tool", name: "same", tokens: 60 },
      { kind: "skill", name: "other", tokens: 20 },
    ],
  };

  const previous = snapshot([row("t-same", "tool", "same", 60)], []);
  const current = snapshot(
    [
      row("t-same", "tool", "same", 60),
      row("t-unreported", "tool", "unreported", 99),
    ],
    [],
  );

  const shift = describeOtherItemsAttributionShift(report, previous, current);
  assert.equal(shift.supported, true);
  assert.deepEqual(shift.nowSeparate, []);
  assert.deepEqual(shift.noLongerSeparate, []);
  assert.deepEqual(shift.retainedStillExcluded, []);

  const html = renderSection(report, previous, current);
  assert.match(
    html,
    /No attribution changes between these snapshots for the reported items\./,
  );
});

test("offers no unload actions and never mutates either snapshot warning or score", () => {
  const report = {
    supported: true,
    items: [
      { kind: "tool", name: "a", tokens: 100 },
      { kind: "skill", name: "b", tokens: null },
    ],
  };
  const previous = snapshot([row("t-a", "tool", "a", 100)], [], {
    ...warningA,
  });
  const current = snapshot([], [row("s-b", "skill", "b", 50)], { ...warningB });

  const reportBefore = structuredClone(report);
  const previousBefore = structuredClone(previous);
  const currentBefore = structuredClone(current);

  const html = renderSection(report, previous, current);

  assert.doesNotMatch(html, /<button\b/i);
  assert.doesNotMatch(html, /<form\b/i);
  assert.doesNotMatch(html, /value="unload"/i);
  assert.deepEqual(report, reportBefore);
  assert.deepEqual(previous, previousBefore);
  assert.deepEqual(current, currentBefore);
  assert.equal(previous.warning.score, "42");
  assert.equal(current.warning.score, "18");
});

test("escapes hostile item names and unsupported reasons", () => {
  const hostile = `<img src=x onerror="alert(1)">`;
  const report = {
    supported: true,
    items: [{ kind: "tool", name: hostile, tokens: 10 }],
  };
  const html = renderSection(
    report,
    snapshot([row("t-h", "tool", hostile, 10)], []),
    snapshot([], []),
  );
  assert.doesNotMatch(html, /<img\b/i);
  assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);

  const unsupportedHtml = renderSection(
    { supported: false, reason: hostile },
    snapshot(),
    snapshot(),
  );
  assert.doesNotMatch(unsupportedHtml, /<img\b/i);
  assert.match(
    unsupportedHtml,
    /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/,
  );
});

test("rejects invalid token values and reuses filterOtherItems without touching load-score", async () => {
  assert.throws(
    () =>
      describeOtherItemsAttributionShift(
        {
          supported: true,
          items: [{ kind: "tool", name: "bad", tokens: Number.NaN }],
        },
        snapshot(),
        snapshot(),
      ),
    RangeError,
  );

  const source = await readFile(
    new URL(
      "../packages/picker/src/other-items-attribution-shift.ts",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(source, /filterOtherItems/);
  assert.match(source, /from "\.\/other-usage-summary\.ts"/);
  assert.doesNotMatch(source, /load-score/);
});
