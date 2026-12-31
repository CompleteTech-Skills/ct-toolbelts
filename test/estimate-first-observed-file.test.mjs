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

test("attributes first observed reads after textless loads and interleaved skills", () => {
  const events = [
    { kind: "skill", name: "one", event: "loaded" },
    { kind: "skill", name: "two", event: "loaded" },
    { kind: "skill", name: "one", event: "instructions-read" },
    {
      kind: "skill",
      name: "one",
      event: "instructions-read",
      text: "unknown text",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "two",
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
      part: "refs/a.md",
    },
    {
      kind: "skill",
      name: "two",
      event: "instructions-read",
      text: "same",
      textMode: "additional",
      part: "refs/b.md",
    },
  ];
  const results = estimatePartReleaseAttribution(events);
  const one = results.find(({ name }) => name === "one");
  const two = results.find(({ name }) => name === "two");

  assert.ok(one);
  assert.ok(two);
  assert.equal(one.initialSummaryTokens, 0);
  assert.deepEqual(one.parts, { "refs/a.md": 1 });
  assert.equal(
    one.steps.find(({ eventIndex }) => eventIndex === 3)?.part,
    undefined,
  );
  assert.equal(
    one.steps.find(({ eventIndex }) => eventIndex === 5)?.part,
    "refs/a.md",
  );
  assert.equal(two.initialSummaryTokens, 0);
  assert.deepEqual(two.parts, { "refs/a.md": 1, "refs/b.md": 1 });

  for (const result of results) {
    for (const step of result.steps) {
      assert.equal(
        step.totalTokens,
        itemTokens(events.slice(0, step.eventIndex + 1), result.name),
      );
    }
  }
  assert.equal(JSON.stringify(results).includes("unknown text"), false);
  assert.equal(JSON.stringify(results).includes("same"), false);
});

test("keeps a real summary and preserves replacement and empty reset handling", () => {
  const events = [
    {
      kind: "skill",
      name: "summary",
      event: "loaded",
      text: "summary text",
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "skill",
      name: "summary",
      event: "instructions-read",
      text: "reference",
      textMode: "additional",
      part: "refs/a.md",
    },
    {
      kind: "skill",
      name: "summary",
      event: "instructions-read",
      text: "replacement",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "summary",
      event: "unloaded",
      text: "",
      textMode: "current",
    },
  ];
  const result = estimatePartReleaseAttribution(events)[0];
  assert.equal(result.initialSummaryTokens, 0);
  assert.deepEqual(result.parts, {});
  assert.equal(result.unattributedTokens, 0);
  assert.deepEqual(
    result.steps.map(({ totalTokens }) => totalTokens),
    events.map((_, index) => itemTokens(events.slice(0, index + 1), "summary")),
  );
  assert.equal(JSON.stringify(result).includes("replacement"), false);
});

test("charges the first loaded text observation to the initial summary", () => {
  const events = [
    {
      kind: "skill",
      name: "loaded-summary",
      event: "loaded",
      text: "summary text",
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "skill",
      name: "loaded-summary",
      event: "instructions-read",
      text: "reference",
      textMode: "additional",
      part: "refs/a.md",
    },
  ];
  const result = estimatePartReleaseAttribution(events)[0];
  assert.equal(result.initialSummaryTokens, 3);
  assert.deepEqual(result.parts, { "refs/a.md": 3 });
  assert.equal(result.totalTokens, itemTokens(events, "loaded-summary"));
});
