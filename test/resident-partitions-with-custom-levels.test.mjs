import test from "node:test";
import assert from "node:assert/strict";
import { scoreWithSettings } from "../packages/core/src/score-settings.ts";

const unchanged = [
  { id: "small-skill", kind: "skill", tokens: 1_000 },
  { id: "medium-tool", kind: "tool", tokens: 3_000 },
  { id: "large-skill", kind: "skill", tokens: 5_000 },
];
const expanded = {
  id: "expanding-skill",
  kind: "skill",
  before: 7_000,
  after: 11_000,
};
const added = { id: "new-tool", kind: "tool", tokens: 2_000 };
const settings = {
  warning: 29.9,
  slowDown: 30,
  strongWarning: 30.1,
  multiplier: 2.5,
};
const capacity = 100_000;

function expectedScore({ count, tokens, capacity, settings }) {
  const multiplierTenths = Math.round(settings.multiplier * 10);
  const numerator = 10 * count * capacity + 100 * multiplierTenths * tokens;
  const denominator = 2 * capacity;
  const displayedTenths = Math.floor(
    (numerator + denominator / 2) / denominator,
  );
  const whole = Math.floor(displayedTenths / 10);
  const decimal = displayedTenths % 10;
  const display = decimal === 0 ? `${whole}` : `${whole}.${decimal}`;
  const level =
    displayedTenths >= settings.strongWarning * 10
      ? "strong-warning"
      : displayedTenths >= settings.slowDown * 10
        ? "slow-down"
        : displayedTenths >= settings.warning * 10
          ? "warning"
          : "good";

  return {
    itemCount: count,
    tokensUsed: tokens,
    contextCapacity: capacity,
    percentUsed: (tokens / capacity) * 100,
    rawScore: (count + settings.multiplier * ((tokens / capacity) * 100)) / 2,
    display,
    level,
  };
}

function item(kind, tokens, extra = {}) {
  return { kind, tokens, loaded: true, ...extra };
}

function partitions(items) {
  return Array.from({ length: 2 ** items.length }, (_, mask) => {
    const explicit = items.filter((_, index) => (mask & (1 << index)) !== 0);
    const aggregate = items.filter((_, index) => (mask & (1 << index)) === 0);
    return { explicit, aggregate };
  });
}

test("scoreWithSettings is invariant across explicit and aggregate resident partitions", () => {
  const expected = expectedScore({
    count: unchanged.length + 2,
    tokens:
      unchanged.reduce((sum, entry) => sum + entry.tokens, 0) +
      expanded.after +
      added.tokens,
    capacity,
    settings,
  });
  assert.equal(expected.display, "30");
  assert.equal(expected.level, "slow-down");

  for (const { explicit, aggregate } of partitions(unchanged)) {
    const explicitItems = explicit.map(({ kind, tokens }) =>
      item(kind, tokens, { resident: true, residentTokens: tokens }),
    );
    const aggregateFields = aggregate.length
      ? {
          residentTokens: aggregate.reduce(
            (sum, entry) => sum + entry.tokens,
            0,
          ),
          residentCount: aggregate.length,
        }
      : {};
    const input = {
      items: [
        ...explicitItems,
        item(expanded.kind, expanded.after, {
          resident: true,
          residentTokens: expanded.before,
        }),
        item(added.kind, added.tokens),
      ],
      freeContext:
        capacity -
        unchanged.reduce((sum, entry) => sum + entry.tokens, 0) -
        expanded.before,
      ...aggregateFields,
    };

    assert.deepEqual(
      scoreWithSettings(input, settings),
      expected,
      `partition ${explicit.map((entry) => entry.id).join(",") || "none"}`,
    );
  }
});

test("a fresh measurement after expansion keeps every partition equivalent", () => {
  const allMeasuredResidents = [
    ...unchanged,
    { kind: expanded.kind, tokens: expanded.after },
    { kind: added.kind, tokens: added.tokens },
  ];
  const expected = expectedScore({
    count: allMeasuredResidents.length,
    tokens: allMeasuredResidents.reduce((sum, entry) => sum + entry.tokens, 0),
    capacity,
    settings,
  });

  for (const { explicit, aggregate } of partitions(unchanged)) {
    const explicitItems = [
      ...explicit,
      { kind: expanded.kind, tokens: expanded.after },
      { kind: added.kind, tokens: added.tokens },
    ].map(({ kind, tokens }) =>
      item(kind, tokens, { resident: true, residentTokens: tokens }),
    );
    const aggregateFields = aggregate.length
      ? {
          residentTokens: aggregate.reduce(
            (sum, entry) => sum + entry.tokens,
            0,
          ),
          residentCount: aggregate.length,
        }
      : {};

    assert.deepEqual(
      scoreWithSettings(
        {
          items: explicitItems,
          freeContext:
            capacity -
            allMeasuredResidents.reduce((sum, entry) => sum + entry.tokens, 0),
          ...aggregateFields,
        },
        settings,
      ),
      expected,
      `fresh measurement partition ${explicit.map((entry) => entry.id).join(",") || "none"}`,
    );
  }
});

test("rejects an incomplete aggregate resident pair", () => {
  assert.throws(
    () =>
      scoreWithSettings(
        {
          items: [
            item("skill", expanded.after, {
              resident: true,
              residentTokens: expanded.before,
            }),
          ],
          freeContext: capacity - expanded.before,
          residentTokens: unchanged[0].tokens,
        },
        settings,
      ),
    /residentTokens and residentCount must be given together/,
  );
});
