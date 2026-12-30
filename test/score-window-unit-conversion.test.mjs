import assert from "node:assert/strict";
import test from "node:test";
import { projectSessionLoad } from "../packages/server/src/project-session-load.ts";
import { scoreSession } from "../packages/server/src/session-score-input.ts";
import { itemKey } from "../packages/server/src/unload-plan.ts";

const tool = (name, tokens) => ({
  kind: "tool",
  server: "window-test",
  name,
  shown: "x".repeat(tokens * 4),
});

function loadState(items) {
  return {
    loads: { measured: items },
    inContext: Object.fromEntries(
      items.map((item) => [
        itemKey(item),
        {
          kind: item.kind,
          name: `${item.server}/${item.name}`,
          tokens: item.shown.length / 4,
        },
      ]),
    ),
  };
}

function expectedScore(count, tokens, capacity) {
  // multiplier 5: raw = (count * capacity + 500 * tokens) / (2 * capacity).
  const numerator = BigInt(count * capacity + 500 * tokens);
  const denominator = BigInt(2 * capacity);
  const tenths = (20n * numerator + denominator) / (2n * denominator);
  const decimal = tenths % 10n;
  const display = `${tenths / 10n}${decimal === 0n ? "" : `.${decimal}`}`;
  const shownScore = Number(tenths) / 10;
  return {
    itemCount: count,
    tokensUsed: tokens,
    contextCapacity: capacity,
    percentUsed: (100 * tokens) / capacity,
    rawScore: Number(numerator) / Number(denominator),
    display,
    level:
      shownScore >= 75
        ? "strong-warning"
        : shownScore >= 50
          ? "slow-down"
          : shownScore >= 25
            ? "warning"
            : "good",
  };
}

function assertScore(actual, expected, message) {
  assert.equal(actual.itemCount, expected.itemCount, `${message}: count`);
  assert.equal(actual.tokensUsed, expected.tokensUsed, `${message}: tokens`);
  assert.equal(
    actual.contextCapacity,
    expected.contextCapacity,
    `${message}: capacity`,
  );
  assert.ok(
    Math.abs(actual.percentUsed - expected.percentUsed) < 1e-12,
    `${message}: percentage`,
  );
  assert.ok(
    Math.abs(actual.rawScore - expected.rawScore) < 1e-12,
    `${message}: raw score`,
  );
  assert.equal(actual.display, expected.display, `${message}: display`);
  assert.equal(actual.level, expected.level, `${message}: level`);
}

test("unknown windows convert to equivalent total and free-space scores for all five decisions examples", () => {
  const examples = [
    {
      label: "20 tools of 900 tokens at 1M",
      each: 900,
      capacity: 1_000_000,
      display: "14.5",
    },
    {
      label: "20 tools of 300 tokens at 200K",
      each: 300,
      capacity: 200_000,
      display: "17.5",
    },
    {
      label: "20 tools of 900 tokens at 200K",
      each: 900,
      capacity: 200_000,
      display: "32.5",
    },
    {
      label: "20 tools of 300 tokens at 32K",
      each: 300,
      capacity: 32_000,
      display: "56.9",
    },
    {
      label: "20 tools of 900 tokens at 60K free later",
      each: 900,
      capacity: 60_000,
      display: "85",
    },
  ];

  for (const [exampleIndex, example] of examples.entries()) {
    const items = Array.from({ length: 20 }, (_, i) =>
      tool(`item-${i + 1}`, example.each),
    );
    const state = loadState(items);
    const expected = expectedScore(20, 20 * example.each, example.capacity);
    assert.equal(
      expected.display,
      example.display,
      `${example.label}: oracle anchor`,
    );

    const unknown = scoreSession(state);
    assert.equal(
      unknown.contextCapacity,
      null,
      `${example.label}: starts unknown`,
    );
    assert.equal(unknown.rawScore, null, `${example.label}: unknown raw score`);
    assert.equal(
      unknown.display,
      "unknown",
      `${example.label}: unknown display`,
    );

    const total = scoreSession(state, { totalContext: example.capacity });
    const residentCount = [1, 7, 13, 20, 4][exampleIndex];
    const residentTokens = Object.fromEntries(
      items
        .slice(0, residentCount)
        .map((item) => [itemKey(item), example.each]),
    );
    const free = scoreSession(state, {
      freeContext: example.capacity - residentCount * example.each,
      residentTokens,
    });

    assertScore(total, expected, `${example.label}: total capacity`);
    assertScore(free, expected, `${example.label}: explicit residents`);
    assert.deepEqual(
      free,
      total,
      `${example.label}: conversion paths agree exactly`,
    );
  }
});

test("free-space denominator survives expansion and unload while retained text still counts", () => {
  const items = Array.from({ length: 20 }, (_, i) =>
    tool(`item-${i + 1}`, 900),
  );
  const baseline = loadState(items);
  const measuredResidents = [...items.slice(0, 6), ...items.slice(18)];
  const residentTokens = Object.fromEntries(
    measuredResidents.map((item) => [itemKey(item), 900]),
  );
  const context = {
    freeContext: 52_800,
    residentTokens,
  };
  const capacity = 60_000;
  assertScore(
    scoreSession(baseline, context),
    expectedScore(20, 18_000, capacity),
    "baseline",
  );

  const expanded = tool("item-1", 1_200);
  const retained = items[18];
  const removed = items[19];
  const after = {
    loads: { measured: items.slice(0, 18) },
    inContext: {
      ...Object.fromEntries(
        items
          .slice(0, 19)
          .map((item) => [
            itemKey(item),
            { kind: "tool", name: `${item.server}/${item.name}`, tokens: 900 },
          ]),
      ),
    },
  };
  // item-19 was unloaded but its text remains; item-20 was fully removed.
  const result = projectSessionLoad(after, [expanded], {
    ...context,
    capacityOnlyResidents: [{ key: itemKey(removed), kind: "tool" }],
  });
  assert.equal(
    result.before.contextCapacity,
    capacity,
    "before keeps measured capacity",
  );
  assert.equal(
    result.after.contextCapacity,
    capacity,
    "after keeps measured capacity",
  );
  assert.equal(
    result.before.itemCount,
    19,
    "retained text remains counted before expansion",
  );
  assert.equal(
    result.after.itemCount,
    19,
    "one removed item offsets expansion count",
  );
  assert.equal(
    result.after.tokensUsed,
    17_400,
    "expanded text replaces old size and retained text counts",
  );
  assertScore(
    result.after,
    expectedScore(19, 17_400, capacity),
    "expanded and unloaded load",
  );
  assert.equal(retained.name, "item-19");
});

test("half-up boundary levels use the displayed score and unseen tool definitions do not count", () => {
  const boundaries = [
    { tokens: 978, display: "25", level: "warning" },
    { tokens: 1_978, display: "50", level: "slow-down" },
    { tokens: 2_978, display: "75", level: "strong-warning" },
  ];
  for (const boundary of boundaries) {
    const item = {
      kind: "skill",
      name: "boundary",
      shown: "x".repeat(boundary.tokens * 4),
    };
    const state = {
      loads: { measured: [item] },
      inContext: {
        [itemKey(item)]: {
          kind: "skill",
          name: item.name,
          tokens: boundary.tokens,
        },
      },
    };
    const expected = expectedScore(1, boundary.tokens, 10_000);
    assert.equal(expected.display, boundary.display);
    assert.equal(expected.level, boundary.level);
    assertScore(
      scoreSession(state, { totalContext: 10_000 }),
      expected,
      `${boundary.display} boundary`,
    );
  }

  const visibleSkill = {
    kind: "skill",
    name: "retained-note",
    shown: "n".repeat(400),
  };
  const visibleTool = tool("visible", 100);
  const unseenTool = tool("unseen", 500);
  const state = {
    loads: { measured: [visibleTool, unseenTool] },
    inContext: {
      [itemKey(visibleSkill)]: {
        kind: "skill",
        name: visibleSkill.name,
        tokens: 100,
      },
      [itemKey(visibleTool)]: {
        kind: "tool",
        name: "window-test/visible",
        tokens: 100,
      },
    },
  };
  const score = scoreSession(state, { totalContext: 10_000, codeMode: true });
  assertScore(
    score,
    expectedScore(2, 200, 10_000),
    "retained text plus visible definition",
  );
});
