import assert from "node:assert/strict";
import test from "node:test";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { accountUsageText } from "../packages/core/src/usage-text-accounting.ts";

function verify(events, expectedCodePoints) {
  const result = accountUsageText(events);
  assert.equal(result.basis, "estimated");
  assert.deepEqual(
    result.checkpoints.map((checkpoint) => checkpoint.estimatedCodePoints),
    expectedCodePoints,
  );
  for (const [index, checkpoint] of result.checkpoints.entries()) {
    assert.equal(
      checkpoint.estimatedTokens,
      Math.ceil(expectedCodePoints[index] / 4),
    );
    assert.equal(
      checkpoint.estimatedCharactersUntilNextToken,
      4 * Math.ceil(expectedCodePoints[index] / 4) -
        expectedCodePoints[index] +
        1,
    );
  }
  return result;
}

test("growing current instruction snapshots match independent counts at every checkpoint", () => {
  const events = [
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "abc",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "abcdef",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "abcdefghij",
      textMode: "current",
    },
  ];
  verify(events, [3, 6, 10]);
});

test("a Unicode pair split at the previous snapshot boundary counts once", () => {
  const events = [
    {
      kind: "skill",
      name: "unicode",
      event: "instructions-read",
      text: "ab\ud83d",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "unicode",
      event: "instructions-read",
      text: "ab\ud83d\ude42x",
      textMode: "current",
    },
  ];
  verify(events, [3, 4]);
});

test("replacement and intervening additions retain full replacement and replay behavior", () => {
  const events = [
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "prefix",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "prefix extended",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "side",
      part: "extra",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "prefix extended further",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "tiny",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "tiny again",
      textMode: "current",
    },
  ];
  verify(events, [6, 15, 19, 23, 4, 10]);
});

test("identical named parts deduplicate and resident measurements stay at their checkpoint", () => {
  const events = [
    {
      kind: "skill",
      name: "guide",
      event: "loaded",
      text: "head",
      resident: true,
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "body",
      part: "same",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "body",
      part: "same",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "head and body grow",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "head and body grow again",
      textMode: "current",
      resident: true,
    },
  ];
  const result = verify(events, [4, 8, 8, 18, 24]);
  assert.deepEqual(
    result.checkpoints.map(
      (checkpoint) => checkpoint.residentEstimatedCodePoints,
    ),
    [4, 4, 4, 4, 24],
  );
});

test("a long deterministic prefix series agrees with the estimator trace through replacement and replay", () => {
  const events = [];
  let snapshot = "seed";
  for (let index = 0; index < 160; index += 1) {
    snapshot += `-${index.toString(36).padStart(3, "0")}`;
    events.push({
      kind: "skill",
      name: "series",
      event: "instructions-read",
      text: snapshot,
      textMode: "current",
      ...(index === 20 ? { resident: true } : {}),
    });
  }
  events.push(
    {
      kind: "skill",
      name: "series",
      event: "instructions-read",
      text: "replacement",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "series",
      event: "instructions-read",
      text: "replacement-and-growth",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "series",
      event: "instructions-read",
      text: "replay",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "series",
      event: "instructions-read",
      text: "replacement-and-growth",
      textMode: "current",
    },
  );

  const expected = events.map((event, index) => {
    if (index < 160) return [...snapshotPrefixes][index].length;
    return [11, 22, 6, 22][index - 160];
  });
  const checkpoints = verify(events, expected).checkpoints;
  const trace = contextUsage({ events, trace: true }).eventTrace;
  assert.deepEqual(
    checkpoints.map((checkpoint) => checkpoint.estimatedTokens),
    trace.map((entry) => entry.afterTokens),
  );
});

const snapshotPrefixes = (() => {
  const prefixes = [];
  let snapshot = "seed";
  for (let index = 0; index < 160; index += 1) {
    snapshot += `-${index.toString(36).padStart(3, "0")}`;
    prefixes.push(snapshot);
  }
  return prefixes;
})();
