import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimatePartReleaseAttribution } from "../packages/core/src/estimate-part-release-attribution.ts";
import { usagePartResetBoundaries } from "../packages/core/src/usage-part-reset-boundaries.ts";

const estimate = (text) => Math.ceil([...text].length / 4);

function currentSkillTokens(events, name) {
  return (
    contextUsage({ events }).items.find(
      (item) => item.kind === "skill" && item.name === name,
    )?.tokens ?? 0
  );
}

function expectedSkillSteps(events, name) {
  let currentText = "";
  const represented = new Set();
  let previousTokens = 0;
  const steps = [];
  for (const event of events) {
    if (event.kind !== "skill" || event.name !== name) continue;
    if (event.textMode === "current" && event.text !== undefined) {
      currentText = event.text;
      represented.clear();
      represented.add(event.text);
    } else if (event.text !== undefined && !represented.has(event.text)) {
      currentText += event.text;
      represented.add(event.text);
    }
    const totalTokens = estimate(currentText);
    steps.push({
      deltaTokens: totalTokens - previousTokens,
      totalTokens,
      part: event.textMode === "current" ? undefined : event.part,
    });
    previousTokens = totalTokens;
  }
  return steps;
}

test("replacement epochs reconcile per-skill rounded costs and reset attribution", () => {
  const events = [
    {
      kind: "skill",
      name: "alpha",
      event: "loaded",
      part: "shared.md",
      text: "prior😀",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "beta",
      event: "loaded",
      part: "shared.md",
      text: "β",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      part: "shared.md",
      text: "old",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "x",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "beta",
      event: "instructions-read",
      part: "shared.md",
      text: "😀uv",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      part: "shared.md",
      text: "e\u0301z",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      part: "four.md",
      text: "abcd",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "tail",
      textMode: "additional",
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
      name: "beta",
      event: "instructions-read",
      part: "β.md",
      text: "12345",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      part: "shared.md",
      text: "e\u0301z",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      part: "shared.md",
      text: "e\u0301z",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "qrs",
      textMode: "additional",
    },
  ];

  const boundaries = usagePartResetBoundaries(events);
  const attribution = estimatePartReleaseAttribution(events);
  const alphaBoundary = boundaries.find(({ name }) => name === "alpha");
  const betaBoundary = boundaries.find(({ name }) => name === "beta");
  const alpha = attribution.find(({ name }) => name === "alpha");
  const beta = attribution.find(({ name }) => name === "beta");
  assert.ok(alphaBoundary);
  assert.ok(betaBoundary);
  assert.ok(alpha);
  assert.ok(beta);

  // Prefixes independently establish each rounded total and signed change.
  for (const [name, result] of [
    ["alpha", alpha],
    ["beta", beta],
  ]) {
    const expectedSteps = expectedSkillSteps(events, name);
    assert.deepEqual(
      result.steps.map(({ deltaTokens, totalTokens }) => ({
        deltaTokens,
        totalTokens,
      })),
      expectedSteps.map(({ deltaTokens, totalTokens }) => ({
        deltaTokens,
        totalTokens,
      })),
    );
    assert.equal(result.totalTokens, expectedSteps.at(-1).totalTokens);
    assert.equal(
      result.initialSummaryTokens +
        Object.values(result.parts).reduce((sum, tokens) => sum + tokens, 0) +
        result.unattributedTokens,
      result.totalTokens,
    );
  }

  assert.deepEqual(alphaBoundary.lastReset, {
    eventIndex: 8,
    empty: true,
    deltaTokens: -3,
    totalTokens: 0,
  });
  assert.equal(alphaBoundary.beforeReplacementTokens, 3);
  assert.deepEqual(alphaBoundary.subsequentParts, { "shared.md": 1 });
  assert.equal(alphaBoundary.subsequentUnattributedTokens, 1);
  assert.equal(alphaBoundary.totalTokens, estimate("e\u0301zqrs"));
  assert.deepEqual(alpha.parts, { "shared.md": 1 });
  assert.equal(alpha.initialSummaryTokens, 0);
  assert.equal(alpha.unattributedTokens, 1);

  // The named part is charged on its first post-reset read, then its identical
  // reread costs zero. The pre-reset uses of both shared names stay isolated.
  assert.deepEqual(
    alpha.steps.map(({ deltaTokens, totalTokens }) => [
      deltaTokens,
      totalTokens,
    ]),
    [
      [2, 2],
      [1, 3],
      [-2, 1],
      [0, 1],
      [1, 2],
      [1, 3],
      [-3, 0],
      [1, 1],
      [0, 1],
      [1, 2],
    ],
  );
  assert.deepEqual(
    beta.steps.map(({ deltaTokens, totalTokens }) => [
      deltaTokens,
      totalTokens,
    ]),
    [
      [1, 1],
      [0, 1],
      [2, 3],
    ],
  );
  assert.equal(alpha.steps.at(-2).part, "shared.md");
  assert.equal(alpha.steps.at(-1).part, undefined);
  assert.equal(JSON.stringify(attribution).includes("prior😀"), false);
  assert.equal(JSON.stringify(attribution).includes("e\u0301z"), false);
  assert.equal(contextUsage({ events }).basis, "estimated");
});
