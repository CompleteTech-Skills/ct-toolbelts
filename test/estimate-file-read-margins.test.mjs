import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimateFileReadMargins } from "../packages/core/src/estimate-file-read-margins.ts";

function skillTokens(events, name) {
  return (
    contextUsage({ events }).items.find(
      (item) => item.kind === "skill" && item.name === name,
    )?.tokens ?? 0
  );
}

function assertReconciled(result, events) {
  for (const skill of result) {
    const summed = skill.steps.reduce((sum, step) => sum + step.deltaTokens, 0);
    const standaloneSum = skill.steps.reduce(
      (sum, step) => sum + step.standaloneTokens,
      0,
    );
    assert.equal(skill.sumDeltaTokens, summed);
    assert.equal(skill.sumDeltaTokens, skill.totalTokens);
    assert.equal(skill.standaloneTotalTokens, standaloneSum);
    assert.equal(
      skill.totalMarginTokens,
      skill.standaloneTotalTokens - skill.sumDeltaTokens,
    );
    assert.equal(skill.totalTokens, skillTokens(events, skill.name));
    for (const step of skill.steps) {
      assert.equal(
        step.roundingMarginTokens,
        step.standaloneTokens - step.deltaTokens,
      );
      assert.equal(
        step.totalTokens,
        skillTokens(events.slice(0, step.eventIndex + 1), skill.name),
      );
    }
  }
}

test("returns empty array for empty event list and rejects invalid input", () => {
  assert.deepEqual(estimateFileReadMargins([]), []);
  assert.throws(() => estimateFileReadMargins(null), TypeError);
  assert.throws(
    () =>
      estimateFileReadMargins([
        { kind: "unknown", name: "bad", event: "loaded" },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      estimateFileReadMargins([
        {
          kind: "skill",
          name: "bad-mode",
          event: "loaded",
          text: "abc",
          textMode: "replace",
        },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      estimateFileReadMargins([
        {
          kind: "skill",
          name: "bad-part",
          event: "instructions-read",
          text: "abc",
          part: "",
        },
      ]),
    TypeError,
  );
});

test("handles interleaved skills and equal text in distinct parts without leaking text", () => {
  const secretBody = "DISTINCT_PART_TEXT_123";
  const events = [
    {
      kind: "skill",
      name: "alpha",
      event: "loaded",
      text: "a",
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "tool",
      serverId: "srv",
      name: "helper",
      event: "loaded",
      text: "ignored tool text",
    },
    {
      kind: "skill",
      name: "beta",
      event: "loaded",
      text: "abcd",
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: secretBody,
      textMode: "additional",
      part: "refs/one.md",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: secretBody,
      textMode: "additional",
      part: "refs/two.md",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: secretBody,
      textMode: "additional",
      part: "refs/one.md",
    },
  ];

  const result = estimateFileReadMargins(events);
  assert.deepEqual(
    result.map((entry) => entry.name),
    ["alpha", "beta"],
  );
  const alpha = result[0];
  assert.deepEqual(
    alpha.steps.map((step) => ({
      eventIndex: step.eventIndex,
      part: step.part,
      classification: step.classification,
      standaloneTokens: step.standaloneTokens,
      deltaTokens: step.deltaTokens,
      roundingMarginTokens: step.roundingMarginTokens,
      totalTokens: step.totalTokens,
    })),
    [
      {
        eventIndex: 0,
        part: "SKILL.md",
        classification: "expanded",
        standaloneTokens: 1,
        deltaTokens: 1,
        roundingMarginTokens: 0,
        totalTokens: 1,
      },
      {
        eventIndex: 3,
        part: "refs/one.md",
        classification: "expanded",
        standaloneTokens: 6,
        deltaTokens: 5,
        roundingMarginTokens: 1,
        totalTokens: 6,
      },
      {
        eventIndex: 4,
        part: "refs/two.md",
        classification: "expanded",
        standaloneTokens: 6,
        deltaTokens: 6,
        roundingMarginTokens: 0,
        totalTokens: 12,
      },
      {
        eventIndex: 5,
        part: "refs/one.md",
        classification: "repeated",
        standaloneTokens: 6,
        deltaTokens: 0,
        roundingMarginTokens: 6,
        totalTokens: 12,
      },
    ],
  );
  assert.deepEqual(alpha.repeatedEventIndices, [5]);
  assert.deepEqual(alpha.absorbedEventIndices, []);
  assert.deepEqual(alpha.shrunkEventIndices, []);
  assert.equal(JSON.stringify(result).includes(secretBody), false);
  assert.equal(JSON.stringify(result).includes("ignored tool text"), false);
  assertReconciled(result, events);
});

test("identifies absorbed reads, repeated observations, and no-text reads", () => {
  const events = [
    {
      kind: "skill",
      name: "summary-expand",
      event: "loaded",
      text: "a",
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "skill",
      name: "summary-expand",
      event: "instructions-read",
      text: "bc",
      textMode: "additional",
      part: "refs/small-1.md",
    },
    {
      kind: "skill",
      name: "summary-expand",
      event: "instructions-read",
      text: "d",
      textMode: "additional",
      part: "refs/small-2.md",
    },
    {
      kind: "skill",
      name: "summary-expand",
      event: "instructions-read",
      text: "bc",
      textMode: "additional",
      part: "refs/small-1.md",
    },
    {
      kind: "skill",
      name: "summary-expand",
      event: "instructions-read",
      part: "refs/empty.md",
    },
    {
      kind: "skill",
      name: "summary-expand",
      event: "instructions-read",
      text: "efghi",
      textMode: "additional",
      part: "refs/body.md",
    },
  ];

  const [skill] = estimateFileReadMargins(events);
  assert.deepEqual(
    skill.steps.map((step) => step.classification),
    ["expanded", "absorbed", "absorbed", "repeated", "unchanged", "expanded"],
  );
  assert.deepEqual(skill.absorbedEventIndices, [1, 2]);
  assert.deepEqual(skill.repeatedEventIndices, [3]);
  assert.deepEqual(skill.shrunkEventIndices, []);
  assert.deepEqual(
    skill.steps.map((step) => step.codePointDelta),
    [1, 2, 1, 0, 0, 5],
  );
  assert.equal(skill.standaloneTotalTokens, 6);
  assert.equal(skill.totalTokens, 3);
  assert.equal(skill.totalMarginTokens, 3);
  assertReconciled([skill], events);
});

test("counts Unicode code points and surrogate pairs split across reads", () => {
  const events = [
    {
      kind: "skill",
      name: "unicode",
      event: "loaded",
      text: "😀😀",
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "skill",
      name: "unicode",
      event: "instructions-read",
      text: "😀🚀",
      textMode: "additional",
      part: "refs/emoji.md",
    },
    {
      kind: "skill",
      name: "unicode",
      event: "instructions-read",
      text: "\uD83D",
      textMode: "additional",
      part: "refs/high.md",
    },
    {
      kind: "skill",
      name: "unicode",
      event: "instructions-read",
      text: "\uDE00",
      textMode: "additional",
      part: "refs/low.md",
    },
    {
      kind: "skill",
      name: "unicode",
      event: "instructions-read",
      text: "é漢字",
      textMode: "additional",
      part: "refs/cjk.md",
    },
  ];

  const [skill] = estimateFileReadMargins(events);
  assert.deepEqual(
    skill.steps.map((step) => ({
      codePointDelta: step.codePointDelta,
      classification: step.classification,
      standaloneTokens: step.standaloneTokens,
      deltaTokens: step.deltaTokens,
      totalTokens: step.totalTokens,
    })),
    [
      {
        codePointDelta: 2,
        classification: "expanded",
        standaloneTokens: 1,
        deltaTokens: 1,
        totalTokens: 1,
      },
      {
        codePointDelta: 2,
        classification: "absorbed",
        standaloneTokens: 1,
        deltaTokens: 0,
        totalTokens: 1,
      },
      {
        codePointDelta: 1,
        classification: "expanded",
        standaloneTokens: 1,
        deltaTokens: 1,
        totalTokens: 2,
      },
      {
        codePointDelta: 0,
        classification: "unchanged",
        standaloneTokens: 1,
        deltaTokens: 0,
        totalTokens: 2,
      },
      {
        codePointDelta: 3,
        classification: "absorbed",
        standaloneTokens: 1,
        deltaTokens: 0,
        totalTokens: 2,
      },
    ],
  );
  assert.deepEqual(skill.absorbedEventIndices, [1, 4]);
  assertReconciled([skill], events);
});

test("tracks full current replacements that shrink, clear, and retain prior fragments", () => {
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
      text: "reference body text",
      textMode: "additional",
      part: "refs/a.md",
    },
    {
      kind: "skill",
      name: "replace",
      event: "instructions-read",
      text: "summary!",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "replace",
      event: "instructions-read",
      text: "summary",
      textMode: "additional",
      part: "SKILL.md",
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
      text: "summary",
      textMode: "additional",
      part: "SKILL.md",
    },
  ];

  const [skill] = estimateFileReadMargins(events);
  assert.deepEqual(
    skill.steps.map((step) => ({
      eventIndex: step.eventIndex,
      mode: step.mode,
      part: step.part,
      classification: step.classification,
      deltaTokens: step.deltaTokens,
      totalTokens: step.totalTokens,
    })),
    [
      {
        eventIndex: 0,
        mode: "additional",
        part: "SKILL.md",
        classification: "expanded",
        deltaTokens: 2,
        totalTokens: 2,
      },
      {
        eventIndex: 1,
        mode: "additional",
        part: "refs/a.md",
        classification: "expanded",
        deltaTokens: 5,
        totalTokens: 7,
      },
      {
        eventIndex: 2,
        mode: "current",
        part: undefined,
        classification: "shrunk",
        deltaTokens: -5,
        totalTokens: 2,
      },
      {
        eventIndex: 3,
        mode: "additional",
        part: "SKILL.md",
        classification: "repeated",
        deltaTokens: 0,
        totalTokens: 2,
      },
      {
        eventIndex: 4,
        mode: "current",
        part: undefined,
        classification: "shrunk",
        deltaTokens: -2,
        totalTokens: 0,
      },
      {
        eventIndex: 5,
        mode: "additional",
        part: "SKILL.md",
        classification: "expanded",
        deltaTokens: 2,
        totalTokens: 2,
      },
    ],
  );
  assert.deepEqual(skill.shrunkEventIndices, [2, 4]);
  assert.deepEqual(skill.repeatedEventIndices, [3]);
  assert.equal(skill.totalTokens, 2);
  assertReconciled([skill], events);
});
