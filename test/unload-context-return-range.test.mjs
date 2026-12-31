import test from "node:test";
import assert from "node:assert/strict";
import { sortBySize } from "../packages/picker/src/loaded-items.ts";
import { unloadContextReturnRanges } from "../packages/picker/src/unload-context-return-range.ts";

test("keeps expanded resident skill credit in capacity for both possibilities", () => {
  const [range] = unloadContextReturnRanges(
    [{ id: "skill:expanded", tokens: 40 }],
    {
      freeContext: 100,
      items: [
        {
          kind: "skill",
          tokens: 40,
          loaded: true,
          inContext: true,
          resident: true,
          residentTokens: 10,
        },
      ],
    },
    new Map([["skill:expanded", 0]]),
  );

  assert.equal(range.ifTextStays.contextCapacity, 110);
  assert.equal(range.ifFullyReleased.contextCapacity, 110);
  assert.equal(range.ifTextStays.tokensUsed, 40);
  assert.equal(range.ifFullyReleased.tokensUsed, 0);
  assert.equal(range.ifFullyReleased.itemCount, 0);
});

test("keeps implicit measured resident credit when the item is released", () => {
  const [range] = unloadContextReturnRanges(
    [{ id: "skill:resident", tokens: 40 }],
    {
      freeContext: 100,
      items: [
        {
          kind: "skill",
          tokens: 40,
          loaded: true,
          inContext: true,
          resident: true,
        },
        { kind: "skill", tokens: 20, loaded: true, inContext: true },
      ],
    },
    new Map([["skill:resident", 0]]),
  );

  assert.equal(range.ifTextStays.contextCapacity, 140);
  assert.equal(range.ifFullyReleased.contextCapacity, 140);
  assert.equal(range.ifTextStays.tokensUsed, 60);
  assert.equal(range.ifFullyReleased.tokensUsed, 20);
  assert.equal(range.ifFullyReleased.display, "36.2");
  assert.equal(range.ifFullyReleased.level, "warning");
});

test("does not credit an absent code-mode tool when it is released", () => {
  const [range] = unloadContextReturnRanges(
    [{ id: "tool:code-mode", tokens: 40 }],
    {
      freeContext: 100,
      items: [
        {
          kind: "tool",
          tokens: 40,
          loaded: true,
          inContext: true,
          resident: true,
          definitionInContext: false,
        },
        { kind: "skill", tokens: 20, loaded: true, inContext: true },
      ],
    },
    new Map([["tool:code-mode", 0]]),
  );

  assert.equal(range.ifTextStays.contextCapacity, 100);
  assert.equal(range.ifFullyReleased.contextCapacity, 100);
  assert.equal(range.ifTextStays.display, "50.5");
  assert.equal(range.ifFullyReleased.display, "50.5");
  assert.equal(range.ifTextStays.level, "slow-down");
  assert.equal(range.ifFullyReleased.level, "slow-down");
});

test("keeps implicit measured resident credit for a released resident outside context", () => {
  const [range] = unloadContextReturnRanges(
    [{ id: "skill:outside", tokens: 40 }],
    {
      freeContext: 100,
      items: [
        {
          kind: "skill",
          tokens: 40,
          loaded: false,
          inContext: false,
          resident: true,
        },
        { kind: "skill", tokens: 20, loaded: true, inContext: true },
      ],
    },
    new Map([["skill:outside", 0]]),
  );

  assert.equal(range.ifTextStays.contextCapacity, 140);
  assert.equal(range.ifFullyReleased.contextCapacity, 140);
  assert.equal(range.ifTextStays.tokensUsed, 60);
  assert.equal(range.ifFullyReleased.tokensUsed, 20);
});

test("counts a visible tool while retaining unrelated background text", () => {
  const [range] = unloadContextReturnRanges(
    [{ id: "tool:docs/read", tokens: 30 }],
    {
      totalContext: 100,
      items: [
        {
          kind: "tool",
          tokens: 30,
          loaded: true,
          inContext: true,
          definitionInContext: true,
        },
        { kind: "skill", tokens: 20, loaded: false, inContext: true },
      ],
    },
    new Map([["tool:docs/read", 0]]),
  );

  assert.equal(range.ifTextStays.itemCount, 2);
  assert.equal(range.ifTextStays.tokensUsed, 50);
  assert.equal(range.ifFullyReleased.itemCount, 1);
  assert.equal(range.ifFullyReleased.tokensUsed, 20);
});

test("reports both outcomes as possibilities when capacity is unknown", () => {
  const [range] = unloadContextReturnRanges(
    [{ id: "skill:guide", tokens: 12 }],
    { items: [{ kind: "skill", tokens: 12, loaded: true }] },
    new Map([["skill:guide", 0]]),
  );

  assert.equal(range.ifTextStays.display, "unknown");
  assert.equal(range.ifFullyReleased.display, "unknown");
  assert.match(
    range.explanation,
    /Possible score if text stays in context: unknown/,
  );
  assert.match(range.explanation, /Possible score if fully released: unknown/);
  assert.match(
    range.explanation,
    /observed post-unload score is authoritative/,
  );
});

test("explicit mapping distinguishes equal-size rows by identity", () => {
  const rows = [
    { id: "skill:first", tokens: 25 },
    { id: "tool:second", tokens: 25 },
  ];
  const ranges = unloadContextReturnRanges(
    rows,
    {
      totalContext: 100,
      items: [
        { kind: "skill", tokens: 25, loaded: true, inContext: true },
        {
          kind: "tool",
          tokens: 25,
          loaded: true,
          inContext: true,
          definitionInContext: true,
        },
      ],
    },
    new Map([
      ["skill:first", 0],
      ["tool:second", 1],
    ]),
  );

  assert.deepEqual(
    ranges.map(({ rowId }) => rowId),
    ["skill:first", "tool:second"],
  );
  assert.equal(ranges[0].ifFullyReleased.itemCount, 1);
  assert.equal(ranges[1].ifFullyReleased.itemCount, 1);
  assert.equal(ranges[0].ifFullyReleased.tokensUsed, 25);
  assert.equal(ranges[1].ifFullyReleased.tokensUsed, 25);
});

test("rejects missing mappings and leaves largest-first row ordering available", () => {
  assert.throws(
    () =>
      unloadContextReturnRanges(
        [{ id: "unmapped", tokens: 10 }],
        { totalContext: 100, items: [] },
        new Map(),
      ),
    /No valid score item mapping/,
  );
  assert.deepEqual(
    sortBySize([
      { id: "small", kind: "skill", name: "Small", tokens: 10 },
      { id: "large", kind: "tool", name: "Large", tokens: 20 },
    ]).map(({ id }) => id),
    ["large", "small"],
  );
});
