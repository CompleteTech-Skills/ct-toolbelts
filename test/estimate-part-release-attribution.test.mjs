import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimatePartReleaseAttribution } from "../packages/core/src/estimate-part-release-attribution.ts";

function itemTokens(events, name) {
  return (
    contextUsage({ events }).items.find(
      (item) => item.kind === "skill" && item.name === name,
    )?.tokens ?? 0
  );
}

test("reports interleaved skill summaries and distinct identical file reads", () => {
  const events = [
    {
      kind: "skill",
      name: "one",
      event: "loaded",
      text: "a",
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "skill",
      name: "two",
      event: "loaded",
      text: "abcd",
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "skill",
      name: "one",
      event: "instructions-read",
      text: "same",
      textMode: "additional",
      part: "refs/a.md",
    },
    {
      kind: "skill",
      name: "one",
      event: "instructions-read",
      text: "same",
      textMode: "additional",
      part: "refs/b.md",
    },
    {
      kind: "skill",
      name: "one",
      event: "instructions-read",
      text: "same",
      textMode: "additional",
      part: "refs/a.md",
    },
  ];
  const result = estimatePartReleaseAttribution(events);
  assert.deepEqual(
    result.map(({ name }) => name),
    ["one", "two"],
  );
  assert.deepEqual(
    result[0].steps.map(({ deltaTokens, totalTokens }) => [
      deltaTokens,
      totalTokens,
    ]),
    [
      [1, 1],
      [1, 2],
      [1, 3],
      [0, 3],
    ],
  );
  assert.deepEqual(result[0].parts, { "refs/a.md": 1, "refs/b.md": 1 });
  assert.equal(result[0].initialSummaryTokens, 1);
  assert.equal(result[0].totalTokens, 3);
  assert.equal(JSON.stringify(result).includes("same"), false);
});

test("rounds over combined parts and reconciles each prefix", () => {
  const events = [
    {
      kind: "skill",
      name: "round",
      event: "loaded",
      text: "a",
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "skill",
      name: "round",
      event: "instructions-read",
      text: "bcd",
      textMode: "additional",
      part: "refs/one.md",
    },
    {
      kind: "skill",
      name: "round",
      event: "instructions-read",
      text: "e",
      textMode: "additional",
      part: "refs/two.md",
    },
    {
      kind: "skill",
      name: "round",
      event: "instructions-read",
      text: "e",
      textMode: "additional",
      part: "refs/two.md",
    },
    {
      kind: "skill",
      name: "round",
      event: "instructions-read",
      part: "refs/empty.md",
    },
  ];
  const result = estimatePartReleaseAttribution(events)[0];
  assert.deepEqual(
    result.steps.map(({ deltaTokens }) => deltaTokens),
    [1, 0, 1, 0, 0],
  );
  for (let index = 0; index < events.length; index += 1) {
    assert.equal(
      result.steps[index].totalTokens,
      itemTokens(events.slice(0, index + 1), "round"),
    );
  }
});

test("attributes additive reads after an initial current snapshot", () => {
  const events = [
    {
      kind: "skill",
      name: "snapshot-first",
      event: "loaded",
      text: "summary",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "snapshot-first",
      event: "instructions-read",
      text: "reference text",
      textMode: "additional",
      part: "refs/a.md",
    },
  ];
  const result = estimatePartReleaseAttribution(events)[0];
  assert.equal(result.initialSummaryTokens, 0);
  assert.deepEqual(result.parts, { "refs/a.md": 4 });
  assert.equal(result.totalTokens, 6);
});

test("tracks part names that match inherited object properties", () => {
  const events = [
    {
      kind: "skill",
      name: "prototype-parts",
      event: "loaded",
      text: "a",
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "skill",
      name: "prototype-parts",
      event: "instructions-read",
      text: "bcdefghijk",
      textMode: "additional",
      part: "constructor",
    },
    {
      kind: "skill",
      name: "prototype-parts",
      event: "instructions-read",
      text: "xyzw",
      textMode: "additional",
      part: "__proto__",
    },
    {
      kind: "skill",
      name: "prototype-parts",
      event: "instructions-read",
      text: "12345678",
      textMode: "additional",
      part: "toString",
    },
    {
      kind: "skill",
      name: "prototype-parts",
      event: "instructions-read",
      text: "new snapshot",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "prototype-parts",
      event: "instructions-read",
      text: "abcd",
      textMode: "additional",
      part: "__proto__",
    },
  ];
  const result = estimatePartReleaseAttribution(events)[0];
  assert.deepEqual(result.parts, Object.fromEntries([["__proto__", 1]]));
  assert.equal(result.totalTokens, 4);
  assert.equal(result.unattributedTokens, 3);
  assert.equal(
    result.initialSummaryTokens +
      Object.values(result.parts).reduce((sum, tokens) => sum + tokens, 0) +
      result.unattributedTokens,
    result.totalTokens,
  );
});

test("combined current replacements drop file attribution and preserve signed corrections, clears, and rereads", () => {
  const events = [
    {
      kind: "skill",
      name: "replace",
      event: "loaded",
      text: "summary",
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "skill",
      name: "replace",
      event: "instructions-read",
      text: "reference text",
      textMode: "additional",
      part: "refs/a.md",
    },
    {
      kind: "skill",
      name: "replace",
      event: "instructions-read",
      text: "new",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "replace",
      event: "unloaded",
      text: "",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "replace",
      event: "loaded",
      text: "reread",
      textMode: "additional",
      part: "SKILL.md",
    },
  ];
  const result = estimatePartReleaseAttribution(events)[0];
  assert.ok(result.steps[2].deltaTokens < 0);
  assert.equal(result.steps[2].part, undefined);
  assert.deepEqual(result.parts, { "SKILL.md": 2 });
  assert.deepEqual(
    result.steps.map(({ totalTokens }) => totalTokens),
    events.map((_, index) => itemTokens(events.slice(0, index + 1), "replace")),
  );
  assert.equal(result.totalTokens, 2);
});
