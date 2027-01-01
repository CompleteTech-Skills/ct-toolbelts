import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const ITEMS = [
  { id: "skill-a", kind: "skill", initialTokens: 120 },
  { id: "tool-b", kind: "tool", initialTokens: 80 },
  { id: "tool-c", kind: "tool", initialTokens: 60 },
];
const TOTAL_CAPACITY = 1_000;

function emptyState() {
  return {
    items: new Map(
      ITEMS.map((item) => [
        item.id,
        { ...item, tokens: item.initialTokens, loaded: false, present: false },
      ]),
    ),
    measured: null,
  };
}

function applyEvent(state, event) {
  if (event.type === "measure") {
    state.measured = new Map(
      [...state.items.values()]
        .filter((item) => item.present)
        .map((item) => [item.id, item.tokens]),
    );
    return;
  }

  const item = state.items.get(event.id);
  if (event.type === "reveal") {
    item.loaded = true;
    item.present = true;
  } else if (event.type === "expand") {
    item.tokens += event.by;
  } else if (event.type === "unload") {
    item.loaded = false;
    item.present = event.retain;
  }
}

function oracle(state) {
  const present = [...state.items.values()].filter((item) => item.present);
  const itemCount = present.length;
  const tokensUsed = present.reduce((sum, item) => sum + item.tokens, 0);
  const measuredTokens = state.measured
    ? [...state.measured.values()].reduce((sum, tokens) => sum + tokens, 0)
    : 0;
  const contextCapacity = state.measured ? TOTAL_CAPACITY : TOTAL_CAPACITY;
  const freeAtMeasurement = state.measured
    ? TOTAL_CAPACITY - measuredTokens
    : null;
  const capacity = state.measured
    ? freeAtMeasurement + measuredTokens
    : contextCapacity;

  // Keep the expected display independent of the calculator's floating point
  // and formatting code. All model inputs are integers.
  const scoreTimesTenNumerator =
    5n * (BigInt(itemCount) * BigInt(capacity) + 500n * BigInt(tokensUsed));
  const scoreTimesTen =
    (2n * scoreTimesTenNumerator + BigInt(capacity)) / (2n * BigInt(capacity));
  const whole = scoreTimesTen / 10n;
  const tenths = scoreTimesTen % 10n;
  const display = `${whole}${tenths === 0n ? "" : `.${tenths}`}`;
  const level =
    scoreTimesTen >= 750n
      ? "strong-warning"
      : scoreTimesTen >= 500n
        ? "slow-down"
        : scoreTimesTen >= 250n
          ? "warning"
          : "good";

  return { itemCount, tokensUsed, capacity, display, level };
}

function calculatorInput(state) {
  const items = [...state.items.values()].map((item) => {
    const measured = state.measured?.get(item.id);
    return {
      kind: item.kind,
      tokens: item.tokens,
      loaded: item.loaded,
      inContext: item.present,
      ...(measured === undefined
        ? {}
        : { resident: true, residentTokens: measured }),
    };
  });

  if (!state.measured) return { items, totalContext: TOTAL_CAPACITY };
  const measuredTokens = [...state.measured.values()].reduce(
    (sum, tokens) => sum + tokens,
    0,
  );
  return {
    items,
    freeContext: TOTAL_CAPACITY - measuredTokens,
  };
}

function runSequence(events) {
  const state = emptyState();
  for (const event of events) applyEvent(state, event);
  const expected = oracle(state);
  const actual = calculateLoadScore(calculatorInput(state));
  assert.deepEqual(
    {
      itemCount: actual.itemCount,
      tokensUsed: actual.tokensUsed,
      contextCapacity: actual.contextCapacity,
      display: actual.display,
      level: actual.level,
    },
    {
      itemCount: expected.itemCount,
      tokensUsed: expected.tokensUsed,
      contextCapacity: expected.capacity,
      display: expected.display,
      level: expected.level,
    },
    `event sequence: ${JSON.stringify(events)}`,
  );
}

const DOCUMENTED_EXAMPLES = [
  {
    count: 20,
    tokens: 900,
    capacity: 1_000_000,
    display: "14.5",
    level: "good",
  },
  { count: 20, tokens: 300, capacity: 200_000, display: "17.5", level: "good" },
  {
    count: 20,
    tokens: 900,
    capacity: 200_000,
    display: "32.5",
    level: "warning",
  },
  {
    count: 20,
    tokens: 300,
    capacity: 32_000,
    display: "56.9",
    level: "slow-down",
  },
  {
    count: 20,
    tokens: 900,
    capacity: 60_000,
    display: "85",
    level: "strong-warning",
  },
];

test("independent integer oracle matches the five documented examples", () => {
  for (const example of DOCUMENTED_EXAMPLES) {
    const items = Array.from({ length: example.count }, () => ({
      kind: "tool",
      tokens: example.tokens,
      loaded: true,
    }));
    const actual = calculateLoadScore({
      items,
      ...(example.capacity === 32_000 || example.capacity === 60_000
        ? { freeContext: example.capacity }
        : { totalContext: example.capacity }),
    });
    const tokensUsed = example.count * example.tokens;
    const n =
      5n *
      (BigInt(example.count) * BigInt(example.capacity) +
        500n * BigInt(tokensUsed));
    const d = BigInt(example.capacity);
    const tenths = (2n * n + d) / (2n * d);
    const display = `${tenths / 10n}${tenths % 10n ? `.${tenths % 10n}` : ""}`;
    assert.deepEqual(
      [
        actual.itemCount,
        actual.tokensUsed,
        actual.contextCapacity,
        actual.display,
        actual.level,
      ],
      [example.count, tokensUsed, example.capacity, display, example.level],
      `documented example: ${JSON.stringify(example)}`,
    );
  }
});

test("model-based short residency sequences match the independent oracle", () => {
  const events = [
    ...ITEMS.flatMap((item) => [
      { type: "reveal", id: item.id },
      { type: "expand", id: item.id, by: 40 },
      { type: "unload", id: item.id, retain: true },
      { type: "unload", id: item.id, retain: false },
    ]),
    { type: "measure" },
  ];

  runSequence([]);
  for (const first of events) {
    runSequence([first]);
    for (const second of events) {
      runSequence([first, second]);
      for (const third of events) runSequence([first, second, third]);
    }
  }

  const simultaneousReleaseAndExpansionAtTie = [
    { type: "reveal", id: "skill-a" },
    { type: "reveal", id: "tool-b" },
    { type: "measure" },
    { type: "unload", id: "skill-a", retain: false },
    { type: "expand", id: "tool-b", by: 100 },
  ];
  runSequence(simultaneousReleaseAndExpansionAtTie);
});
