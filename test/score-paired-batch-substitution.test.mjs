import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

function tools(count, tokens) {
  return Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
  }));
}

function expectedLevel(display) {
  const tenths = Math.round(Number(display) * 10);
  if (tenths >= 750) return "strong-warning";
  if (tenths >= 500) return "slow-down";
  if (tenths >= 250) return "warning";
  return "good";
}

function expectedScore(items, capacity) {
  const present = items.filter((item) => item.present);
  const itemCount = present.length;
  const tokensUsed = present.reduce((sum, item) => sum + item.tokens, 0);
  const rawScore = (itemCount + 5 * (tokensUsed / capacity) * 100) / 2;
  // Inputs in this test are chosen as exact tenths or half-up ties.
  const tenths = Math.floor(rawScore * 10 + 0.5);
  const display =
    tenths % 10
      ? `${Math.floor(tenths / 10)}.${tenths % 10}`
      : `${tenths / 10}`;
  return {
    itemCount,
    tokensUsed,
    contextCapacity: capacity,
    display,
    level: expectedLevel(display),
  };
}

function scoreInventory(inventory, freeContext) {
  return calculateLoadScore({
    items: inventory.map((item) => ({
      kind: item.kind ?? "tool",
      tokens: item.tokens,
      loaded: item.present,
      resident: true,
      inContext: item.present,
      residentTokens: item.measuredTokens ?? item.tokens,
    })),
    freeContext,
  });
}

function assertMatchesInventory(actual, inventory, capacity, label) {
  const expected = expectedScore(inventory, capacity);
  assert.equal(actual.itemCount, expected.itemCount, `${label} count`);
  assert.equal(
    actual.tokensUsed,
    expected.tokensUsed,
    `${label} occupied space`,
  );
  assert.equal(
    actual.contextCapacity,
    expected.contextCapacity,
    `${label} capacity`,
  );
  assert.equal(actual.display, expected.display, `${label} display`);
  assert.equal(actual.level, expected.level, `${label} level`);
}

function applyBatch(inventory, changes) {
  const byId = new Map(inventory.map((item) => [item.id, { ...item }]));
  for (const change of changes) {
    const item = byId.get(change.id);
    assert.ok(item, `batch item ${change.id} exists`);
    if (change.tokens !== undefined) item.tokens = change.tokens;
    if (change.present !== undefined) item.present = change.present;
  }
  return [...byId.values()];
}

test("paired mixed expansions and releases equal one whole-set replacement", async (t) => {
  const examples = [
    {
      name: "20x900 at 1M total",
      items: tools(20, 900),
      capacity: 1_000_000,
      display: "14.5",
    },
    {
      name: "20x300 at 200K total",
      items: tools(20, 300),
      capacity: 200_000,
      display: "17.5",
    },
    {
      name: "20x900 at 200K total",
      items: tools(20, 900),
      capacity: 200_000,
      display: "32.5",
    },
    {
      name: "20x300 at 32K free",
      items: tools(20, 300),
      capacity: 32_000,
      display: "56.9",
    },
    {
      name: "20x900 at 60K free",
      items: tools(20, 900),
      capacity: 60_000,
      display: "85",
    },
  ];

  for (const example of examples) {
    await t.test(example.name, () => {
      const inventory = example.items.map((item, index) => ({
        id: `baseline-${index}`,
        kind: item.kind,
        tokens: item.tokens,
        measuredTokens: item.tokens,
        present: true,
      }));
      const starting = scoreInventory(
        inventory,
        example.capacity -
          inventory.reduce((sum, item) => sum + item.tokens, 0),
      );
      assert.equal(starting.display, example.display);
      assertMatchesInventory(
        starting,
        inventory,
        example.capacity,
        example.name,
      );
    });
  }

  // Each final inventory has the same +200 token delta from six 1,000-token
  // baseline items, but keeps a different number of items. Shrinks, growths,
  // and complete removals are spread over several measurement-relative batches.
  const cases = [
    { survivors: 3, finalTokens: [700, 2_700, 2_800] },
    { survivors: 4, finalTokens: [700, 1_600, 1_900, 2_000] },
    { survivors: 5, finalTokens: [700, 1_200, 1_300, 1_400, 1_600] },
  ];
  for (const scenario of cases) {
    await t.test(
      `${scenario.survivors} survivors at the same net token change`,
      () => {
        const freeContext = 20_000;
        const baseline = Array.from({ length: 6 }, (_, index) => ({
          id: `item-${index}`,
          tokens: 1_000,
          measuredTokens: 1_000,
          present: true,
        }));
        const measuredTokens = baseline.reduce(
          (sum, item) => sum + item.tokens,
          0,
        );
        const capacity = freeContext + measuredTokens;
        let current = baseline;
        const final = baseline.map((item, index) => ({
          ...item,
          present: index < scenario.survivors,
          tokens:
            index < scenario.survivors
              ? scenario.finalTokens[index]
              : item.tokens,
        }));

        const batches = [
          [
            { id: "item-0", tokens: scenario.finalTokens[0] },
            ...(scenario.survivors < 6
              ? [{ id: `item-${scenario.survivors}`, present: false }]
              : []),
          ],
          [
            { id: "item-1", tokens: scenario.finalTokens[1] },
            ...(scenario.survivors + 1 < 6
              ? [{ id: `item-${scenario.survivors + 1}`, present: false }]
              : []),
          ],
          [
            ...scenario.finalTokens.slice(2).map((tokens, index) => ({
              id: `item-${index + 2}`,
              tokens,
            })),
            ...Array.from(
              { length: Math.max(0, 6 - Math.max(scenario.survivors + 2, 0)) },
              (_, index) => ({
                id: `item-${Math.max(scenario.survivors + 2, 0) + index}`,
                present: false,
              }),
            ),
          ],
        ];

        assertMatchesInventory(
          scoreInventory(current, freeContext),
          current,
          capacity,
          "baseline",
        );
        for (const [index, batch] of batches.entries()) {
          current = applyBatch(current, batch);
          const successive = scoreInventory(current, freeContext);
          assertMatchesInventory(
            successive,
            current,
            capacity,
            `batch ${index + 1}`,
          );
        }

        const oneReplacement = scoreInventory(final, freeContext);
        assertMatchesInventory(
          oneReplacement,
          final,
          capacity,
          "whole replacement",
        );
        const finalSuccessive = scoreInventory(current, freeContext);
        assert.deepEqual(
          [
            finalSuccessive.itemCount,
            finalSuccessive.tokensUsed,
            finalSuccessive.display,
            finalSuccessive.level,
          ],
          [
            oneReplacement.itemCount,
            oneReplacement.tokensUsed,
            oneReplacement.display,
            oneReplacement.level,
          ],
        );
        assert.equal(
          oneReplacement.tokensUsed - measuredTokens,
          200,
          "net token change stays fixed",
        );
      },
    );
  }
});

test("half-up level changes at each displayed-score cutoff", () => {
  const cases = [
    { tokens: 977, display: "24.9", level: "good" },
    { tokens: 978, display: "25", level: "warning" },
    { tokens: 1_977, display: "49.9", level: "warning" },
    { tokens: 1_978, display: "50", level: "slow-down" },
    { tokens: 2_977, display: "74.9", level: "slow-down" },
    { tokens: 2_978, display: "75", level: "strong-warning" },
  ];
  for (const boundary of cases) {
    const freeContext = 8_000;
    const measuredTokens = 2_000;
    const item = {
      kind: "skill",
      tokens: boundary.tokens,
      loaded: false,
      resident: true,
      inContext: true,
      residentTokens: measuredTokens,
    };
    const actual = calculateLoadScore({ items: [item], freeContext });
    assert.equal(actual.itemCount, 1);
    assert.equal(actual.tokensUsed, boundary.tokens);
    assert.equal(actual.contextCapacity, freeContext + measuredTokens);
    assert.equal(actual.display, boundary.display);
    assert.equal(actual.level, boundary.level);
  }
});
