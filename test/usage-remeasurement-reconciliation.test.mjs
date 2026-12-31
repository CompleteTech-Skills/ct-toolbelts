import test from "node:test";
import assert from "node:assert/strict";
import { reconcileUsageRemeasurement } from "../packages/core/src/usage-remeasurement-reconciliation.ts";

// Every token count below is synthetic fixture data; estimates are estimates.
const reportItem = (kind, name, tokens, serverId) => ({
  kind,
  ...(serverId === undefined ? {} : { serverId }),
  name,
  tokens,
  loaded: true,
  resident: false,
});

test("separates opposite per-item corrections when their total cancels", () => {
  const result = reconcileUsageRemeasurement({
    events: [
      { kind: "skill", name: "guide", event: "loaded", text: "guide text" },
      {
        kind: "tool",
        serverId: "server-a",
        name: "lookup",
        event: "loaded",
        text: "tool text",
      },
    ],
    previous: [
      reportItem("skill", "guide", 3),
      reportItem("tool", "lookup", 7, "server-a"),
    ],
    current: [
      reportItem("skill", "guide", 5),
      reportItem("tool", "lookup", 5, "server-a"),
    ],
  });

  assert.equal(result.status, "available");
  assert.equal(result.totalSizeChange, 0);
  assert.deepEqual(
    result.sizeChanges.map(({ identity, changeTokens }) => [
      identity.kind,
      identity.name,
      changeTokens,
    ]),
    [
      ["skill", "guide", 2],
      ["tool", "lookup", -2],
    ],
  );
  assert.equal(result.sizeChanges[0].estimatedTokens, 3);
});

test("matches tools by server and keeps a same-named skill distinct", () => {
  const result = reconcileUsageRemeasurement({
    events: [],
    previous: [
      reportItem("tool", "search", 4, "a"),
      reportItem("skill", "search", 2),
      reportItem("tool", "search", 8, "b"),
    ],
    current: [
      reportItem("tool", "search", 6, "a"),
      reportItem("skill", "search", 2),
      reportItem("tool", "search", 9, "c"),
    ],
  });

  assert.deepEqual(
    result.sizeChanges.map((entry) => [
      entry.identity.kind,
      entry.identity.serverId,
      entry.changeTokens,
    ]),
    [
      ["tool", "a", 2],
      ["skill", undefined, 0],
    ],
  );
  assert.deepEqual(
    result.newlyReported.map((item) => [item.kind, item.serverId]),
    [["tool", "c"]],
  );
  assert.deepEqual(
    result.noLongerReported.map((item) => [item.kind, item.serverId]),
    [["tool", "b"]],
  );
});

test("keeps unavailable reports unknown and treats an empty report as available", () => {
  const unavailable = reconcileUsageRemeasurement({
    events: [],
    previous: null,
    current: [],
  });
  assert.equal(unavailable.status, "unknown");
  assert.deepEqual(unavailable.sizeChanges, []);

  const empty = reconcileUsageRemeasurement({
    events: [],
    previous: [],
    current: [],
  });
  assert.equal(empty.status, "available");
  assert.deepEqual(empty.newlyReported, []);
  assert.deepEqual(empty.noLongerReported, []);
});

test("repeated lookups of unchanged text keep the shared estimate unchanged", () => {
  const events = [
    { kind: "skill", name: "guide", event: "loaded", text: "same text" },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "same text",
    },
  ];
  const report = [reportItem("skill", "guide", 3)];
  const result = reconcileUsageRemeasurement({
    events,
    previous: report,
    current: report,
  });
  assert.equal(result.sizeChanges[0].estimatedTokens, 3);
  assert.equal(result.sizeChanges[0].changeTokens, 0);
  assert.equal(result.sizeChanges[0].previousDifferenceTokens, 0);
  assert.equal(result.sizeChanges[0].currentDifferenceTokens, 0);
});

test("uses the shared estimate after current text replaces earlier context", () => {
  const result = reconcileUsageRemeasurement({
    events: [
      { kind: "skill", name: "guide", event: "loaded", text: "AAAAAAAA" },
      {
        kind: "skill",
        name: "guide",
        event: "loaded",
        text: "BBBBBBBB",
        textMode: "current",
      },
    ],
    previous: [reportItem("skill", "guide", 2)],
    current: [reportItem("skill", "guide", 3)],
  });

  assert.deepEqual(result.sizeChanges[0], {
    identity: { kind: "skill", name: "guide" },
    previousTokens: 2,
    currentTokens: 3,
    changeTokens: 1,
    estimatedTokens: 2,
    previousDifferenceTokens: 0,
    currentDifferenceTokens: 1,
  });
});

test("keeps same text in distinct parts in the shared estimate", () => {
  const result = reconcileUsageRemeasurement({
    events: [
      {
        kind: "skill",
        name: "guide",
        event: "loaded",
        text: "abcd",
        part: "a.md",
      },
      {
        kind: "skill",
        name: "guide",
        event: "instructions-read",
        text: "abcd",
        part: "b.md",
      },
    ],
    previous: [reportItem("skill", "guide", 2)],
    current: [reportItem("skill", "guide", 4)],
  });

  assert.equal(result.sizeChanges[0].estimatedTokens, 2);
  assert.equal(result.sizeChanges[0].previousDifferenceTokens, 0);
  assert.equal(result.sizeChanges[0].currentDifferenceTokens, 2);
});
