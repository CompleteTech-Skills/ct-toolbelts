import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  compareOtherItemsKindSizeExchange,
  otherItemsKindSizeExchangeSection,
} from "../packages/picker/src/other-items-kind-size-exchange.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const warning = Object.freeze({
  score: "18",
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

const computeScore = (snap) =>
  calculateLoadScore({
    items: [...snap.loaded, ...snap.staying].map(({ kind, tokens }) => ({
      kind,
      tokens,
      loaded: true,
    })),
    totalContext: 10_000,
  });

function hasInteractiveControl(node) {
  if (typeof node === "string") return false;
  const tag = node.tag.toLowerCase();
  if (tag === "form" || tag === "button" || tag === "input") return true;
  return node.children.some(hasInteractiveControl);
}

test("explains equal totals with opposite changes between skills and tools", () => {
  const sharedSnapshot = snapshot([row("s-loaded", "skill", "loaded-a", 200)]);
  const scoreBefore = computeScore(sharedSnapshot);

  const previous = {
    snapshot: sharedSnapshot,
    report: {
      supported: true,
      items: [
        { kind: "skill", name: "loaded-a", tokens: 200 },
        { kind: "skill", name: "ext-skill", tokens: 300 },
        { kind: "tool", name: "ext-tool", tokens: 100 },
      ],
    },
  };
  const current = {
    snapshot: sharedSnapshot,
    report: {
      supported: true,
      items: [
        { kind: "skill", name: "loaded-a", tokens: 200 },
        { kind: "skill", name: "ext-skill", tokens: 180 },
        { kind: "tool", name: "ext-tool", tokens: 220 },
      ],
    },
  };

  const result = compareOtherItemsKindSizeExchange(previous, current);
  assert.equal(result.status, "available");
  assert.equal(result.exchanged, true);
  assert.equal(result.coverage, "complete");
  assert.deepEqual(result.skills, {
    before: { count: 1, knownTokens: 300, unknownSizes: 0 },
    after: { count: 1, knownTokens: 180, unknownSizes: 0 },
    countDelta: 0,
    knownTokensDelta: -120,
    unknownSizesDelta: 0,
    coverage: "complete",
  });
  assert.deepEqual(result.tools, {
    before: { count: 1, knownTokens: 100, unknownSizes: 0 },
    after: { count: 1, knownTokens: 220, unknownSizes: 0 },
    countDelta: 0,
    knownTokensDelta: 120,
    unknownSizesDelta: 0,
    coverage: "complete",
  });
  assert.deepEqual(result.total, {
    before: { count: 2, knownTokens: 400, unknownSizes: 0 },
    after: { count: 2, knownTokens: 400, unknownSizes: 0 },
    countDelta: 0,
    knownTokensDelta: 0,
    unknownSizesDelta: 0,
    coverage: "complete",
  });

  const section = otherItemsKindSizeExchangeSection(previous, current);
  assert.equal(hasInteractiveControl(section), false);
  const html = renderNodes([section]);
  assert.match(html, /Kind size exchange after refresh/);
  assert.match(
    html,
    /stayed constant at about 400 tokens \(0 token net change\), while 120 tokens \(estimate\) shifted from skills to tools\./,
  );
  assert.match(
    html,
    /Skills: 1 item, about 300 tokens to 1 item, about 180 tokens/,
  );
  assert.match(html, /size -120 tokens/);
  assert.match(
    html,
    /Tools: 1 item, about 100 tokens to 1 item, about 220 tokens/,
  );
  assert.match(html, /size \+120 tokens/);
  assert.match(
    html,
    /Total: 2 items, about 400 tokens to 2 items, about 400 tokens/,
  );
  assert.doesNotMatch(html, /incomplete coverage/i);
  assert.doesNotMatch(html, /<(form|button|input)\b/i);

  assert.deepEqual(computeScore(sharedSnapshot), scoreBefore);
  assert.deepEqual(sharedSnapshot.warning, warning);
});

test("does not describe replacing unrelated items as a size exchange", () => {
  const snap = snapshot([]);
  const previous = {
    snapshot: snap,
    report: {
      supported: true,
      items: [
        { kind: "skill", name: "old-skill", tokens: 300 },
        { kind: "tool", name: "kept-tool", tokens: 100 },
      ],
    },
  };
  const current = {
    snapshot: snap,
    report: {
      supported: true,
      items: [
        { kind: "tool", name: "kept-tool", tokens: 100 },
        { kind: "tool", name: "new-tool", tokens: 300 },
      ],
    },
  };

  const result = compareOtherItemsKindSizeExchange(previous, current);
  assert.equal(result.status, "available");
  assert.equal(result.total.knownTokensDelta, 0);
  assert.equal(result.exchanged, false);
  assert.doesNotMatch(result.summaryText, /shifted from/);
  assert.match(result.summaryText, /changed by 0 tokens/);
});

test("recognizes fractional exchanges and normalizes floating point residuals", () => {
  const snap = snapshot([]);
  const previous = {
    snapshot: snap,
    report: {
      supported: true,
      items: [
        { kind: "skill", name: "fractional-skill", tokens: 100.1 },
        { kind: "tool", name: "fractional-tool", tokens: 200.2 },
      ],
    },
  };
  const current = {
    snapshot: snap,
    report: {
      supported: true,
      items: [
        { kind: "skill", name: "fractional-skill", tokens: 100.2 },
        { kind: "tool", name: "fractional-tool", tokens: 200.1 },
      ],
    },
  };

  const result = compareOtherItemsKindSizeExchange(previous, current);
  assert.equal(result.status, "available");
  assert.equal(result.exchanged, true);
  assert.equal(result.total.knownTokensDelta, 0);
  assert.equal(result.skills.knownTokensDelta, 0.1);
  assert.equal(result.tools.knownTokensDelta, -0.1);
  const html = renderNodes([
    otherItemsKindSizeExchangeSection(previous, current),
  ]);
  assert.match(
    html,
    /while 0\.1 tokens \(estimate\) shifted from tools to skills/,
  );
  assert.match(html, /size \+0\.1 tokens/);
  assert.match(html, /size -0\.1 tokens/);
});

test("marks coverage incomplete when one reported item has a missing size", () => {
  const snap = snapshot([]);
  const previous = {
    snapshot: snap,
    report: {
      supported: true,
      items: [
        { kind: "skill", name: "alpha", tokens: 200 },
        { kind: "tool", name: "beta", tokens: 100 },
        { kind: "tool", name: "mystery", tokens: null },
      ],
    },
  };
  const current = {
    snapshot: snap,
    report: {
      supported: true,
      items: [
        { kind: "skill", name: "alpha", tokens: 260 },
        { kind: "tool", name: "beta", tokens: 40 },
        { kind: "tool", name: "mystery", tokens: null },
      ],
    },
  };

  const result = compareOtherItemsKindSizeExchange(previous, current);
  assert.equal(result.status, "available");
  assert.equal(result.exchanged, true);
  assert.equal(result.coverage, "incomplete");
  assert.equal(result.skills.coverage, "complete");
  assert.equal(result.tools.coverage, "incomplete");
  assert.equal(result.tools.before.unknownSizes, 1);
  assert.equal(result.tools.after.unknownSizes, 1);
  assert.equal(result.tools.knownTokensDelta, -60);
  assert.equal(result.skills.knownTokensDelta, 60);
  assert.equal(result.total.knownTokensDelta, 0);

  const section = otherItemsKindSizeExchangeSection(previous, current);
  assert.equal(hasInteractiveControl(section), false);
  const html = renderNodes([section]);
  assert.match(
    html,
    /Total known estimated size stayed constant at about 300 tokens/,
  );
  assert.match(html, /shifted from tools to skills; coverage is incomplete\./);
  assert.match(html, /1 unknown size/);
  assert.match(html, /known size -60 tokens/);
  assert.match(html, /missing sizes are not treated as zero/);
  assert.doesNotMatch(html, /<(form|button|input)\b/i);
});

test("handles a report becoming unavailable without claiming a size exchange", () => {
  const snap = snapshot([row("t1", "tool", "loaded-tool", 150)]);
  const scoreBefore = computeScore(snap);
  const previous = {
    snapshot: snap,
    report: {
      supported: true,
      items: [
        { kind: "skill", name: "ext-skill", tokens: 90 },
        { kind: "tool", name: "ext-tool", tokens: 110 },
      ],
    },
  };
  const current = {
    snapshot: snap,
    report: {
      supported: false,
      reason: "agent stopped exposing inventory",
    },
  };

  const result = compareOtherItemsKindSizeExchange(previous, current);
  assert.deepEqual(result, {
    status: "unavailable",
    previousSupported: true,
    currentSupported: false,
    reason: "agent stopped exposing inventory",
    previousReason: null,
    currentReason: "agent stopped exposing inventory",
  });

  const section = otherItemsKindSizeExchangeSection(previous, current);
  assert.equal(hasInteractiveControl(section), false);
  const html = renderNodes([section]);
  assert.match(
    html,
    /Comparison unavailable: the refreshed report is unavailable \(agent stopped exposing inventory\)\./,
  );
  assert.match(
    html,
    /No size exchange is claimed because a report is unavailable\./,
  );
  assert.doesNotMatch(html, /shifted from/i);
  assert.doesNotMatch(html, /<(form|button|input)\b/i);
  assert.deepEqual(computeScore(snap), scoreBefore);
});

test("applies loaded-item exclusion separately to each snapshot when a same-name item moves into loaded", () => {
  const previous = {
    snapshot: snapshot([]),
    report: {
      supported: true,
      items: [
        { kind: "skill", name: "shared", tokens: 150 },
        { kind: "tool", name: "shared", tokens: 100 },
      ],
    },
  };
  const current = {
    snapshot: snapshot([row("s-shared", "skill", "shared", 150)]),
    report: {
      supported: true,
      items: [
        { kind: "skill", name: "shared", tokens: 150 },
        { kind: "tool", name: "shared", tokens: 250 },
      ],
    },
  };

  const result = compareOtherItemsKindSizeExchange(previous, current);
  assert.equal(result.status, "available");
  assert.equal(result.exchanged, false);
  assert.equal(result.coverage, "complete");
  assert.deepEqual(result.skills, {
    before: { count: 1, knownTokens: 150, unknownSizes: 0 },
    after: { count: 0, knownTokens: 0, unknownSizes: 0 },
    countDelta: -1,
    knownTokensDelta: -150,
    unknownSizesDelta: 0,
    coverage: "complete",
  });
  assert.deepEqual(result.tools, {
    before: { count: 1, knownTokens: 100, unknownSizes: 0 },
    after: { count: 1, knownTokens: 250, unknownSizes: 0 },
    countDelta: 0,
    knownTokensDelta: 150,
    unknownSizesDelta: 0,
    coverage: "complete",
  });
  assert.deepEqual(result.total, {
    before: { count: 2, knownTokens: 250, unknownSizes: 0 },
    after: { count: 1, knownTokens: 250, unknownSizes: 0 },
    countDelta: -1,
    knownTokensDelta: 0,
    unknownSizesDelta: 0,
    coverage: "complete",
  });

  const section = otherItemsKindSizeExchangeSection(previous, current);
  assert.equal(hasInteractiveControl(section), false);
  const html = renderNodes([section]);
  assert.match(html, /Skills: 1 item, about 150 tokens to 0 items/);
  assert.match(html, /count -1, size -150 tokens/);
  assert.match(
    html,
    /Tools: 1 item, about 100 tokens to 1 item, about 250 tokens/,
  );
  assert.match(html, /count 0, size \+150 tokens/);
  assert.match(
    html,
    /Total: 2 items, about 250 tokens to 1 item, about 250 tokens/,
  );
  assert.doesNotMatch(html, /shifted from/);
  assert.doesNotMatch(html, /<(form|button|input)\b/i);
});

test("escapes hostile unavailable reasons and leaves Tool Belts score unaffected by reports alone", () => {
  const hostile = `<img src=x onerror="alert(1)">`;
  const snap = snapshot([row("t-1", "tool", "belt-tool", 300)]);
  const scoreBefore = computeScore(snap);
  const html = renderNodes([
    otherItemsKindSizeExchangeSection(
      { snapshot: snap, report: { supported: true, items: [] } },
      { snapshot: snap, report: { supported: false, reason: hostile } },
    ),
  ]);
  assert.doesNotMatch(html, /<img\b/i);
  assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
  assert.deepEqual(computeScore(snap), scoreBefore);
  assert.deepEqual(snap.warning, warning);
});

test("rejects invalid token sizes and reuses filterOtherItems and summarizeOtherItems", async () => {
  const snap = snapshot([]);
  assert.throws(
    () =>
      compareOtherItemsKindSizeExchange(
        {
          snapshot: snap,
          report: {
            supported: true,
            items: [{ kind: "tool", name: "bad", tokens: -5 }],
          },
        },
        { snapshot: snap, report: { supported: true, items: [] } },
      ),
    RangeError,
  );

  const source = await readFile(
    new URL(
      "../packages/picker/src/other-items-kind-size-exchange.ts",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(source, /\bfilterOtherItems\b/);
  assert.match(source, /\bsummarizeOtherItems\b/);
  assert.doesNotMatch(source, /load-score/);
});
