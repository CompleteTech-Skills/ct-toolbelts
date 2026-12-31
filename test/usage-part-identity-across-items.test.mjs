import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";

function estimate(text) {
  return Math.ceil([...text].length / 4);
}

function key(item) {
  return item.kind === "skill"
    ? `skill:${item.name}`
    : `tool:${item.serverId}:${item.name}`;
}

test("interleaved part histories stay attached to their item identities", () => {
  const shared = "A😀😀😀"; // 4 Unicode code points (7 UTF-16 units) -> 1 token per item.
  const alphaCurrent = "xyz"; // 3 code points -> 1 token.
  const alphaOther = "12345"; // 5 code points -> 2 tokens.
  const toolVisible = "abcdef"; // 6 code points -> 2 tokens.
  const toolHidden = "q"; // 1 code point -> 1 token.

  const observations = [
    {
      key: "skill:alpha",
      event: {
        kind: "skill",
        name: "alpha",
        event: "instructions-read",
        part: "rules.md",
        text: shared,
        resident: true,
      },
    },
    {
      key: "skill:beta",
      event: {
        kind: "skill",
        name: "beta",
        event: "instructions-read",
        part: "rules.md",
        text: shared,
      },
    },
    {
      key: "tool:one:lookup",
      event: {
        kind: "tool",
        serverId: "one",
        name: "lookup",
        event: "definition-shown",
        text: toolVisible,
        resident: true,
      },
    },
    {
      key: "skill:alpha",
      event: {
        kind: "skill",
        name: "alpha",
        event: "instructions-read",
        part: "rules.md",
        text: shared,
        resident: false,
      },
    },
    {
      key: "tool:two:lookup",
      event: {
        kind: "tool",
        serverId: "two",
        name: "lookup",
        event: "called",
        text: toolHidden,
        resident: false,
      },
    },
    {
      key: "skill:alpha",
      event: {
        kind: "skill",
        name: "alpha",
        event: "instructions-read",
        part: "notes.md",
        text: shared,
        resident: true,
      },
    },
    {
      key: "skill:beta",
      event: {
        kind: "skill",
        name: "beta",
        event: "instructions-read",
        part: "notes.md",
        text: alphaOther,
        resident: true,
      },
    },
    {
      key: "skill:alpha",
      event: {
        kind: "skill",
        name: "alpha",
        event: "loaded",
        text: alphaCurrent,
        textMode: "current",
        resident: true,
      },
    },
    {
      key: "tool:two:lookup",
      event: {
        kind: "tool",
        serverId: "two",
        name: "lookup",
        event: "called",
      },
    },
    {
      key: "skill:alpha",
      event: {
        kind: "skill",
        name: "alpha",
        event: "instructions-read",
        part: "rules.md",
        text: shared,
      },
    },
    {
      key: "tool:one:lookup",
      event: {
        kind: "tool",
        serverId: "one",
        name: "lookup",
        event: "called",
      },
    },
  ];

  const events = observations.map(({ event }) => event);
  for (let end = 1; end <= observations.length; end += 1) {
    const prefix = observations.slice(0, end);
    const usage = contextUsage({ events: prefix.map(({ event }) => event) });
    assert.equal(usage.basis, "estimated");

    const expectedOrder = [
      ...new Set(prefix.map(({ key: itemKey }) => itemKey)),
    ];
    assert.deepEqual(usage.items.map(key), expectedOrder);

    const isolated = new Map();
    for (const itemKey of expectedOrder) {
      const history = prefix
        .filter(({ key: observedKey }) => observedKey === itemKey)
        .map(({ event }) => event);
      isolated.set(itemKey, contextUsage({ events: history }).items[0]);
    }

    for (const item of usage.items) {
      const expected = isolated.get(key(item));
      assert.deepEqual(item, expected, `stage ${end}: ${key(item)}`);
    }
  }

  const final = contextUsage({ events });
  const byKey = new Map(final.items.map((item) => [key(item), item]));
  assert.deepEqual(
    Object.fromEntries(
      [...byKey].map(([itemKey, item]) => [itemKey, item.tokens]),
    ),
    {
      "skill:alpha": estimate(alphaCurrent + shared),
      "skill:beta": estimate(shared + alphaOther),
      "tool:one:lookup": estimate(toolVisible),
      "tool:two:lookup": estimate(toolHidden),
    },
  );
  assert.equal(byKey.get("skill:alpha").residentTokens, estimate(alphaCurrent));
  assert.equal(
    byKey.get("skill:beta").residentTokens,
    estimate(shared + alphaOther),
  );
  assert.equal(
    byKey.get("tool:one:lookup").residentTokens,
    estimate(toolVisible),
  );
  assert.equal(byKey.get("tool:two:lookup").resident, false);
  assert.equal("residentTokens" in byKey.get("tool:two:lookup"), false);
  assert.equal(byKey.get("tool:one:lookup").definitionInContext, true);
  assert.equal(byKey.get("tool:two:lookup").definitionInContext, false);
});
