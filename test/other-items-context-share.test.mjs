import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { otherItemsContextShareSection } from "../packages/picker/src/other-items-context-share.ts";

const row = (id, kind, name, tokens) => ({ id, kind, name, tokens });
const snapshot = (loaded = [], staying = []) => ({
  loaded,
  staying,
  warning: {
    score: "12",
    level: "good",
    label: "Good",
    symbol: "✓",
    message: "The load is small.",
    note: "Estimate.",
    confirm: "none",
  },
});
const html = (report, current, totalWindow) =>
  renderNodes([otherItemsContextShareSection(report, current, totalWindow)]);

test("shows an estimated share of the reported total window for supported items", () => {
  const rendered = html(
    {
      supported: true,
      items: [
        { kind: "skill", name: "outside", tokens: 2_500 },
        { kind: "tool", name: "also-outside", tokens: 1_500 },
      ],
    },
    snapshot(),
    20_000,
  );

  assert.match(rendered, /Not loaded by Tool Belts/);
  assert.match(
    rendered,
    /Estimated share of the reported total window: about 20%/,
  );
  assert.match(rendered, /total window.*differs from free space/i);
  assert.doesNotMatch(rendered, /<button\b|<form\b/i);
});

test("keeps unsupported reports unavailable and does not invent a fraction", () => {
  const rendered = html(
    { supported: false, reason: "agent has no inventory API" },
    snapshot(),
    10_000,
  );

  assert.match(rendered, /agent has no inventory API/);
  assert.doesNotMatch(rendered, /share of the reported total window: about/);
  assert.match(rendered, /do not change the load score/i);
});

test("filters loaded and retained items before summarizing", () => {
  const rendered = html(
    {
      supported: true,
      items: [
        { kind: "skill", name: "loaded", tokens: 900 },
        { kind: "tool", name: "retained", tokens: 800 },
        { kind: "skill", name: "outside", tokens: 300 },
      ],
    },
    snapshot(
      [row("l", "skill", "loaded", 100)],
      [row("r", "tool", "retained", 200)],
    ),
    1_000,
  );

  assert.match(rendered, /1 item: about 300 tokens/);
  assert.match(rendered, /about 30%/);
  assert.doesNotMatch(rendered, /skill loaded|tool retained/);
});

test("unknown sizes make the known fraction a lower bound", () => {
  const rendered = html(
    {
      supported: true,
      items: [
        { kind: "skill", name: "known", tokens: 250 },
        { kind: "tool", name: "unknown", tokens: null },
      ],
    },
    snapshot(),
    1_000,
  );

  assert.match(rendered, /At least about 25%/i);
  assert.match(rendered, /1 item of unknown size/);
});

test("omits the fraction for an unknown or zero total window", () => {
  const report = {
    supported: true,
    items: [{ kind: "skill", name: "outside", tokens: 50 }],
  };
  for (const totalWindow of [null, 0]) {
    const rendered = html(report, snapshot(), totalWindow);
    assert.doesNotMatch(rendered, /share of the reported total window: about/);
  }
});

test("does not cap estimates larger than the total window", () => {
  const rendered = html(
    {
      supported: true,
      items: [{ kind: "skill", name: "outside", tokens: 1_500 }],
    },
    snapshot(),
    1_000,
  );
  assert.match(rendered, /about 150%/);
});

test("a changed other-items report does not change the load score", () => {
  const current = snapshot([row("loaded", "tool", "active", 300)]);
  const score = calculateLoadScore({
    items: [{ kind: "tool", tokens: 300, loaded: true }],
    totalContext: 10_000,
  });
  const before = html(
    {
      supported: true,
      items: [{ kind: "skill", name: "outside", tokens: 100 }],
    },
    current,
    10_000,
  );
  const after = html(
    {
      supported: true,
      items: [{ kind: "skill", name: "outside", tokens: 900 }],
    },
    current,
    10_000,
  );

  assert.notEqual(before, after);
  assert.deepEqual(
    calculateLoadScore({
      items: [{ kind: "tool", tokens: 300, loaded: true }],
      totalContext: 10_000,
    }),
    score,
  );
});
