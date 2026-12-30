import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";

test("counts identical text from distinct skill parts and repeats each part once", () => {
  const text = "abcd";
  const events = [
    {
      kind: "skill",
      name: "guide",
      event: "loaded",
      text,
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text,
      textMode: "additional",
      part: "references/one.md",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text,
      textMode: "additional",
      part: "references/one.md",
    },
  ];

  const usage = contextUsage({ events });
  assert.equal(usage.items[0].tokens, 2);
  assert.equal(JSON.stringify(usage).includes(text), false);
});

test("rounds combined Unicode part text once and preserves unkeyed deduplication", () => {
  const usage = contextUsage({
    events: [
      {
        kind: "skill",
        name: "unicode",
        event: "loaded",
        text: "🧭",
        textMode: "additional",
        part: "SKILL.md",
      },
      {
        kind: "skill",
        name: "unicode",
        event: "instructions-read",
        text: "🧭",
        textMode: "additional",
        part: "references/compass.md",
      },
      {
        kind: "skill",
        name: "unkeyed",
        event: "loaded",
        text: "abcd",
      },
      {
        kind: "skill",
        name: "unkeyed",
        event: "instructions-read",
        text: "abcd",
      },
    ],
  });

  assert.deepEqual(
    usage.items.map(({ name, tokens }) => [name, tokens]),
    [
      ["unicode", 1],
      ["unkeyed", 1],
    ],
  );
});

test("resident measurements, complete snapshots, and explicit clearing remain consistent", () => {
  const usage = contextUsage({
    events: [
      {
        kind: "skill",
        name: "guide",
        event: "loaded",
        text: "abcd",
        textMode: "additional",
        part: "SKILL.md",
        resident: true,
      },
      {
        kind: "skill",
        name: "guide",
        event: "instructions-read",
        text: "abcd",
        textMode: "additional",
        part: "references/one.md",
      },
      {
        kind: "skill",
        name: "guide",
        event: "instructions-read",
        text: "abcdefgh",
        textMode: "current",
      },
      {
        kind: "skill",
        name: "guide",
        event: "instructions-read",
        text: "abcd",
        textMode: "additional",
        part: "SKILL.md",
      },
      {
        kind: "skill",
        name: "guide",
        event: "unloaded",
        text: "",
        textMode: "current",
      },
    ],
  });

  assert.equal(usage.items[0].residentTokens, 1);
  assert.equal(usage.items[0].tokens, 0);
  assert.equal(usage.items[0].inContext, false);
  assert.equal(JSON.stringify(usage).includes("abcdefgh"), false);
});
