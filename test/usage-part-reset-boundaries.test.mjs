import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { usagePartResetBoundaries } from "../packages/core/src/usage-part-reset-boundaries.ts";

function skillTokens(events, name) {
  return (
    contextUsage({ events }).items.find(
      (item) => item.kind === "skill" && item.name === name,
    )?.tokens ?? 0
  );
}

test("reports the latest reset and subsequent rounded part changes", () => {
  const events = [
    {
      kind: "skill",
      name: "alpha",
      event: "loaded",
      text: "abcdefgh",
      textMode: "additional",
      part: "same.md",
    },
    {
      kind: "skill",
      name: "beta",
      event: "loaded",
      text: "B",
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "oldref",
      textMode: "additional",
      part: "same.md",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "newbase",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "beta",
      event: "instructions-read",
      text: "cd",
      textMode: "additional",
      part: "ref.md",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "newbase",
      textMode: "additional",
      part: "same.md",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "tail",
      textMode: "additional",
      part: "same.md",
    },
    {
      kind: "tool",
      serverId: "server",
      name: "alpha",
      event: "definition-shown",
      text: "tool context",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "abcd",
      textMode: "additional",
      part: "same.md",
    },
    { kind: "skill", name: "alpha", event: "unloaded" },
  ];

  const result = usagePartResetBoundaries(events);
  const alpha = result.find(({ name }) => name === "alpha");
  const beta = result.find(({ name }) => name === "beta");
  assert.ok(alpha);
  assert.ok(beta);
  assert.deepEqual(alpha.lastReset, {
    eventIndex: 8,
    empty: true,
    deltaTokens: -5,
    totalTokens: 0,
  });
  assert.equal(alpha.beforeReplacementTokens, 5);
  assert.deepEqual(alpha.subsequentParts, { "same.md": 1 });
  assert.equal(alpha.totalTokens, 1);
  assert.equal(beta.lastReset, undefined);
  assert.equal(beta.totalTokens, skillTokens(events, "beta"));

  for (const summary of result) {
    for (
      let prefixLength = 0;
      prefixLength <= events.length;
      prefixLength += 1
    ) {
      assert.equal(
        skillTokens(events.slice(0, prefixLength), summary.name),
        prefixLength === 0
          ? 0
          : (summary.steps.findLast((step) => step.eventIndex < prefixLength)
              ?.totalTokens ?? 0),
      );
    }
    for (const step of summary.steps) {
      assert.equal(
        step.totalTokens,
        skillTokens(events.slice(0, step.eventIndex + 1), summary.name),
      );
    }
  }
  assert.equal(JSON.stringify(result).includes("newbase"), false);
  assert.equal(JSON.stringify(result).includes("tool context"), false);
});

test("preserves retained instructions on unload and honors four-character rounding", () => {
  const events = [
    {
      kind: "skill",
      name: "round",
      event: "loaded",
      text: "abc",
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "skill",
      name: "round",
      event: "instructions-read",
      text: "d",
      textMode: "additional",
      part: "ref.md",
    },
    {
      kind: "skill",
      name: "round",
      event: "instructions-read",
      text: "efgh",
      textMode: "additional",
      part: "ref.md",
    },
    {
      kind: "skill",
      name: "round",
      event: "instructions-read",
      text: "ijkl",
      textMode: "additional",
      part: "ref.md",
    },
    {
      kind: "skill",
      name: "round",
      event: "instructions-read",
      text: "mnop",
      textMode: "additional",
      part: "other.md",
    },
    { kind: "skill", name: "round", event: "unloaded" },
  ];
  const result = usagePartResetBoundaries(events)[0];
  assert.equal(result.totalTokens, 4);
  assert.equal(result.steps.at(-1).totalTokens, 4);
  const usageAfterUnload = contextUsage({ events });
  assert.equal(usageAfterUnload.items[0].loaded, false);
  assert.equal(usageAfterUnload.items[0].inContext, true);
  assert.equal(result.lastReset, undefined);
  assert.deepEqual(result.subsequentParts, {});
  for (const step of result.steps) {
    assert.equal(
      step.totalTokens,
      skillTokens(events.slice(0, step.eventIndex + 1), "round"),
    );
  }
});

test("includes ordinary additive attribution after a nonempty replacement", () => {
  const events = [
    {
      kind: "skill",
      name: "replace",
      event: "loaded",
      text: "abcdefgh",
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "skill",
      name: "replace",
      event: "instructions-read",
      text: "xy",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "replace",
      event: "instructions-read",
      text: "z",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "replace",
      event: "instructions-read",
      text: "1234",
      textMode: "additional",
      part: "ref.md",
    },
  ];
  const result = usagePartResetBoundaries(events)[0];
  assert.deepEqual(result.lastReset, {
    eventIndex: 1,
    empty: false,
    deltaTokens: -1,
    totalTokens: 1,
  });
  assert.deepEqual(result.subsequentParts, { "ref.md": 1 });
  assert.equal(result.subsequentUnattributedTokens, 0);
  assert.equal(result.totalTokens, 2);
});
