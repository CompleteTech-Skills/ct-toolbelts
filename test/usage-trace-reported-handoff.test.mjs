import assert from "node:assert/strict";
import test from "node:test";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";

const events = [
  {
    kind: "skill",
    name: "guide",
    event: "loaded",
    text: "abc",
    textMode: "current",
  },
  {
    kind: "skill",
    name: "guide",
    event: "instructions-read",
    text: "de",
    textMode: "additional",
    part: "first.md",
  },
  {
    kind: "skill",
    name: "guide",
    event: "instructions-read",
    text: "fgh",
    textMode: "additional",
    part: "second.md",
  },
  {
    kind: "skill",
    name: "guide",
    event: "instructions-read",
    text: "fgh",
    textMode: "additional",
    part: "second.md",
  },
  {
    kind: "tool",
    serverId: "server-a",
    name: "search",
    event: "definition-shown",
    text: "ijkl",
  },
  {
    kind: "tool",
    serverId: "server-b",
    name: "search",
    event: "definition-shown",
    text: "mnopq",
  },
];

const item = (kind, name, tokens, serverId) => ({
  kind,
  ...(serverId === undefined ? {} : { serverId }),
  name,
  tokens,
  loaded: true,
  resident: false,
  inContext: true,
});

const identityKey = ({ kind, name, serverId }) =>
  JSON.stringify([kind, serverId ?? null, name]);

test("event traces resume correctly after complete reported usage snapshots", () => {
  const reports = [
    item("skill", "guide", 91),
    item("tool", "search", 37, "server-a"),
    item("tool", "search", 52, "server-b"),
  ];
  const earlierSnapshots = [];

  for (let length = 0; length <= events.length; length += 1) {
    const prefix = events.slice(0, length);
    const estimated = contextUsage({ events: prefix, trace: true });
    assert.equal(estimated.basis, "estimated");
    assert.equal(estimated.eventTrace.length, length);

    const expectedTexts = new Map();
    for (const event of prefix) {
      const key = identityKey(event);
      if (event.text === undefined) continue;
      if (event.textMode === "current") {
        expectedTexts.set(key, event.text);
      } else if (event.part === undefined) {
        const current = expectedTexts.get(key) ?? "";
        if (!current.includes(event.text))
          expectedTexts.set(key, current + event.text);
      } else {
        const parts = expectedTexts.get(`${key}:parts`) ?? new Map();
        if (!parts.has(event.part)) parts.set(event.part, event.text);
        expectedTexts.set(`${key}:parts`, parts);
      }
    }

    const expectedIdentities = [...new Set(prefix.map(identityKey))].sort();
    const estimatedIdentities = estimated.items.map(identityKey).sort();
    assert.deepEqual(estimatedIdentities, expectedIdentities);

    for (const current of estimated.items) {
      const key = identityKey(current);
      const summary = expectedTexts.get(key) ?? "";
      const parts = expectedTexts.get(`${key}:parts`) ?? new Map();
      const deliveredText = summary + [...parts.values()].join("");
      const independentCharacters = [...deliveredText].length;
      assert.equal(current.tokens, Math.ceil(independentCharacters / 4));

      const tracedDelta = estimated.eventTrace
        .filter((row) => identityKey(row) === key)
        .reduce((total, row) => total + row.tokenDelta, 0);
      assert.equal(tracedDelta, current.tokens);
    }

    // Every prefix can also be requested with a complete report. An empty
    // report is a supplied measurement and must not fall back to event estimates.
    const reported = contextUsage({
      events: prefix,
      reported: length === 2 ? [] : reports,
      trace: true,
    });
    assert.equal(reported.basis, "reported");
    assert.deepEqual(reported.eventTrace, []);
    assert.deepEqual(
      reported.items.map((entry) => [
        entry.kind,
        entry.serverId,
        entry.name,
        entry.tokens,
      ]),
      length === 2
        ? []
        : [
            ["skill", undefined, "guide", 91],
            ["tool", "server-a", "search", 37],
            ["tool", "server-b", "search", 52],
          ],
    );

    if (length === 1 || length === 3) {
      earlierSnapshots.push({
        estimated,
        reported,
        serialized: JSON.stringify({ estimated, reported }),
      });
    }
  }

  assert.deepEqual(
    earlierSnapshots[0].estimated.items.map((entry) => [
      entry.name,
      entry.tokens,
    ]),
    [["guide", 1]],
  );
  assert.deepEqual(earlierSnapshots[0].reported.eventTrace, []);
  assert.deepEqual(
    earlierSnapshots[1].estimated.items.map((entry) => [
      entry.name,
      entry.tokens,
    ]),
    [["guide", 2]],
  );
  assert.deepEqual(earlierSnapshots[1].reported.eventTrace, []);
  for (const snapshot of earlierSnapshots) {
    assert.equal(
      JSON.stringify({
        estimated: snapshot.estimated,
        reported: snapshot.reported,
      }),
      snapshot.serialized,
    );
  }

  const finalTrace = contextUsage({ events, trace: true }).eventTrace;
  assert.equal(finalTrace[3].contentEffect, "repeated");
  assert.deepEqual(
    finalTrace.slice(-2).map((row) => [row.serverId, row.name]),
    [
      ["server-a", "search"],
      ["server-b", "search"],
    ],
  );
});
