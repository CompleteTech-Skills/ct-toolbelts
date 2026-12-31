import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const examples = [
  {
    name: "1M example",
    count: 20,
    each: 900,
    capacity: 1_000_000,
    display: "14.5",
    level: "good",
  },
  {
    name: "200K small example",
    count: 20,
    each: 300,
    capacity: 200_000,
    display: "17.5",
    level: "good",
  },
  {
    name: "200K large example",
    count: 20,
    each: 900,
    capacity: 200_000,
    display: "32.5",
    level: "warning",
  },
  {
    name: "32K free-space example",
    count: 20,
    each: 300,
    capacity: 32_000,
    display: "56.9",
    level: "slow-down",
    free: true,
  },
  {
    name: "60K free-space example",
    count: 20,
    each: 900,
    capacity: 60_000,
    display: "85",
    level: "strong-warning",
    free: true,
  },
];

function scoreFullLedger(items, capacity) {
  const present = items.filter((item) => item.present);
  const tokensUsed = present.reduce((sum, item) => sum + item.tokens, 0);
  return calculateLoadScore({
    items: present.map((item) => ({
      kind: item.kind,
      tokens: item.tokens,
      loaded: true,
    })),
    totalContext: capacity,
  });
}

function assertMixedEqualsLedger({
  name,
  current,
  measurement,
  capacity,
  compressedIds,
}) {
  const measuredTokens = measurement.reduce(
    (sum, item) => sum + item.tokens,
    0,
  );
  const measuredById = new Map(
    measurement.map((item) => [item.id, item.tokens]),
  );
  const compressed = current.filter((item) => compressedIds.has(item.id));
  assert.ok(
    compressed.every((item) => item.present),
    `${name}: compressed items remain present`,
  );
  assert.ok(
    compressed.every((item) => measuredById.has(item.id)),
    `${name}: compressed items were measured`,
  );
  assert.ok(
    compressed.every((item) => item.tokens === measuredById.get(item.id)),
    `${name}: compressed items are unchanged`,
  );

  const explicit = current.filter((item) => !compressedIds.has(item.id));
  const result = calculateLoadScore({
    items: explicit.map((item) => {
      const measured = measuredById.get(item.id);
      return {
        kind: item.kind,
        tokens: item.tokens,
        loaded: item.present,
        inContext: item.present,
        ...(measured === undefined
          ? {}
          : { resident: true, residentTokens: measured }),
      };
    }),
    freeContext: capacity - measuredTokens,
    residentCount: compressed.length,
    residentTokens: compressed.reduce((sum, item) => sum + item.tokens, 0),
  });
  const ledger = scoreFullLedger(current, capacity);
  assert.deepEqual(result, ledger, name);
}

function initialItems(example) {
  return Array.from({ length: example.count }, (_, index) => ({
    id: `tool-${index}`,
    kind: "tool",
    tokens: example.each,
    present: true,
  }));
}

test("mixed measurements compress only unchanged resident items for all five examples", async (t) => {
  for (const example of examples) {
    await t.test(example.name, async (t) => {
      const original = initialItems(example);
      const expected = calculateLoadScore({
        items: original.map(({ kind, tokens }) => ({
          kind,
          tokens,
          loaded: true,
        })),
        ...(example.free
          ? { freeContext: example.capacity }
          : { totalContext: example.capacity }),
      });
      assert.equal(expected.display, example.display);
      assert.equal(expected.level, example.level);

      // First measurement includes the full original mixed load.
      const measurement1 = original.map(({ id, tokens }) => ({ id, tokens }));
      assertMixedEqualsLedger({
        name: `${example.name}: first measurement`,
        current: original,
        measurement: measurement1,
        capacity: example.capacity,
        compressedIds: new Set(),
      });

      // Expand one definition, release another, and make a new one visible.
      // Those three must remain explicit; only the other unchanged residents compress.
      const current2 = original.map((item, index) => ({
        ...item,
        tokens: index === 0 ? item.tokens + 75 : item.tokens,
        present: index !== 1,
      }));
      current2.push({
        id: "new-tool-1",
        kind: "tool",
        tokens: 125,
        present: true,
      });
      assertMixedEqualsLedger({
        name: `${example.name}: expand, release, and add`,
        current: current2,
        measurement: measurement1,
        capacity: example.capacity,
        compressedIds: new Set(original.slice(2).map(({ id }) => id)),
      });

      // A later observation measures the changed live load. On the next step,
      // only items identical to that observation may move into the aggregate.
      const measurement2 = current2
        .filter((item) => item.present)
        .map(({ id, tokens }) => ({ id, tokens }));
      const current3 = current2.map((item) => ({
        ...item,
        tokens: item.id === "new-tool-1" ? item.tokens + 50 : item.tokens,
      }));
      current3.push({
        id: "new-tool-2",
        kind: "skill",
        tokens: 200,
        present: true,
      });
      assertMixedEqualsLedger({
        name: `${example.name}: later measurement and expansion`,
        current: current3,
        measurement: measurement2,
        capacity: example.capacity,
        compressedIds: new Set(
          current2
            .filter((item) => item.present && item.id !== "new-tool-1")
            .map(({ id }) => id),
        ),
      });
    });
  }
});

test("equal aggregate measurements do not let one release history reuse another's stale residents", () => {
  const capacity = 10_000;
  const first = [
    { id: "a", kind: "skill", tokens: 300, present: true },
    { id: "b", kind: "tool", tokens: 500, present: true },
    { id: "c", kind: "tool", tokens: 700, present: true },
  ];
  const measurement = first.map(({ id, tokens }) => ({ id, tokens }));
  const historyA = first.map((item) => ({ ...item, present: item.id !== "a" }));
  const historyB = first.map((item) => ({ ...item, present: item.id !== "c" }));
  assert.equal(
    measurement.reduce((sum, item) => sum + item.tokens, 0),
    1_500,
  );
  assertMixedEqualsLedger({
    name: "release a",
    current: historyA,
    measurement,
    capacity,
    compressedIds: new Set(["b", "c"]),
  });
  assertMixedEqualsLedger({
    name: "release c",
    current: historyB,
    measurement,
    capacity,
    compressedIds: new Set(["a", "b"]),
  });
  assert.notDeepEqual(
    scoreFullLedger(historyA, capacity),
    scoreFullLedger(historyB, capacity),
  );
});

test("half-up display chooses the level, and unknown capacity stays unknown", () => {
  const tie = calculateLoadScore({
    items: [
      { kind: "tool", tokens: 916, loaded: true },
      { kind: "tool", tokens: 1_000, loaded: true },
    ],
    totalContext: 10_000,
    multiplier: 2.5,
  });
  assert.equal(tie.display, "25");
  assert.equal(tie.level, "warning");

  const unknown = calculateLoadScore({
    items: [{ kind: "skill", tokens: 300, loaded: true }],
    residentCount: 1,
    residentTokens: 200,
  });
  assert.equal(unknown.contextCapacity, null);
  assert.equal(unknown.display, "unknown");
  assert.equal(unknown.level, null);
});
