import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

function tools(count, tokens, extra = {}) {
  return Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
    ...extra,
  }));
}

function expected({ count, tokens, capacity }) {
  const percentUsed = (tokens / capacity) * 100;
  const rawScore = (count + 5 * percentUsed) / 2;
  const tenths = Math.floor(rawScore * 10 + 0.5);
  const whole = Math.floor(tenths / 10);
  const fraction = tenths % 10;
  return {
    itemCount: count,
    tokensUsed: tokens,
    contextCapacity: capacity,
    percentUsed,
    rawScore,
    display: fraction === 0 ? `${whole}` : `${whole}.${fraction}`,
    level:
      tenths >= 750
        ? "strong-warning"
        : tenths >= 500
          ? "slow-down"
          : tenths >= 250
            ? "warning"
            : "good",
  };
}

function assertScore(input, wanted, label) {
  const actual = calculateLoadScore(input);
  assert.deepEqual(actual, wanted, label);
}

test("the five documented examples keep their independently expected scores", () => {
  const examples = [
    {
      label: "20 tools of 900 tokens at 1M",
      items: tools(20, 900),
      context: { totalContext: 1_000_000 },
      want: [20, 18_000, 1_000_000, "14.5", "good"],
    },
    {
      label: "20 tools of 300 tokens at 200K",
      items: tools(20, 300),
      context: { totalContext: 200_000 },
      want: [20, 6_000, 200_000, "17.5", "good"],
    },
    {
      label: "20 tools of 900 tokens at 200K",
      items: tools(20, 900),
      context: { totalContext: 200_000 },
      want: [20, 18_000, 200_000, "32.5", "warning"],
    },
    {
      label: "20 tools of 300 tokens at 32K free",
      items: tools(20, 300),
      context: { freeContext: 32_000 },
      want: [20, 6_000, 32_000, "56.9", "slow-down"],
    },
    {
      label: "20 tools of 900 tokens at 60K free later",
      items: tools(20, 900),
      context: { freeContext: 60_000 },
      want: [20, 18_000, 60_000, "85", "strong-warning"],
    },
  ];

  for (const example of examples) {
    const [count, tokens, capacity, display, level] = example.want;
    const want = expected({ count, tokens, capacity });
    assert.equal(
      want.display,
      display,
      `${example.label}: independent display`,
    );
    assert.equal(want.level, level, `${example.label}: independent level`);
    assertScore(
      { items: example.items, ...example.context },
      want,
      example.label,
    );
  }
});

test("splitting one counted tool adds exactly half a point per extra item", () => {
  const baseline = { items: tools(20, 900), totalContext: 200_000 };
  const splitItems = [...tools(19, 900), ...tools(3, 300)];
  const baselineWant = expected({
    count: 20,
    tokens: 18_000,
    capacity: 200_000,
  });
  const splitWant = expected({ count: 22, tokens: 18_000, capacity: 200_000 });

  assertScore(baseline, baselineWant, "unsplit tools");
  assertScore(
    { items: splitItems, totalContext: 200_000 },
    splitWant,
    "one tool split into three visible tools",
  );
  assert.equal(splitWant.percentUsed, baselineWant.percentUsed);
  assert.equal(splitWant.rawScore - baselineWant.rawScore, 1);
  assert.equal((splitWant.rawScore - baselineWant.rawScore) / 2, 0.5);
  assert.equal(splitWant.display, "33.5");
  assert.equal(splitWant.level, "warning");
});

test("recombining the same tokens as one skill restores one counted item", () => {
  const items = [
    ...tools(19, 900),
    { kind: "skill", tokens: 900, loaded: true },
  ];
  const want = expected({ count: 20, tokens: 18_000, capacity: 200_000 });

  assertScore({ items, totalContext: 200_000 }, want, "recombined skill");
  assert.equal(want.display, "32.5");
  assert.equal(want.level, "warning");
});

test("retained text counts while definitions outside context do not", () => {
  const items = [
    ...tools(19, 900),
    { kind: "tool", tokens: 900, loaded: false, inContext: true },
    { kind: "tool", tokens: 4_000, loaded: true, definitionInContext: false },
    {
      kind: "tool",
      tokens: 3_000,
      loaded: false,
      inContext: true,
      definitionInContext: false,
    },
  ];
  const want = expected({ count: 20, tokens: 18_000, capacity: 60_000 });

  assertScore(
    { items, totalContext: 60_000 },
    want,
    "retained and absent items",
  );
  assert.equal(want.display, "85");
  assert.equal(want.level, "strong-warning");
});

test("resident tokens keep measured capacity fixed and unknown capacity stays unscored", () => {
  const residentItems = [
    ...tools(19, 900),
    { kind: "tool", tokens: 900, loaded: false, resident: true },
  ];
  const residentWant = expected({
    count: 20,
    tokens: 18_000,
    capacity: 60_000,
  });
  assertScore(
    { items: residentItems, freeContext: 59_100 },
    residentWant,
    "resident item included in fixed measured capacity",
  );

  const unknown = calculateLoadScore({ items: tools(20, 900) });
  assert.equal(unknown.itemCount, 20);
  assert.equal(unknown.tokensUsed, 18_000);
  assert.equal(unknown.contextCapacity, null);
  assert.equal(unknown.percentUsed, null);
  assert.equal(unknown.rawScore, null);
  assert.equal(unknown.display, "unknown");
  assert.equal(unknown.level, null);
});
