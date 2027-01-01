import assert from "node:assert/strict";
import test from "node:test";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { usagePartResetBoundaries } from "../packages/core/src/usage-part-reset-boundaries.ts";

function prefixOracle(events) {
  const result = new Map();
  const changesBySkill = new Map();
  for (let eventIndex = 0; eventIndex < events.length; eventIndex += 1) {
    const event = events[eventIndex];
    if (event.kind !== "skill") continue;
    let skill = result.get(event.name);
    if (skill === undefined) {
      skill = {
        name: event.name,
        beforeReplacementTokens: 0,
        subsequentParts: {},
        subsequentUnattributedTokens: 0,
        totalTokens: 0,
        steps: [],
      };
      result.set(event.name, skill);
      changesBySkill.set(event.name, new Map());
    }
    if (event.text === undefined && event.event !== "instructions-read")
      continue;
    const totalTokens =
      contextUsage({ events: events.slice(0, eventIndex + 1) }).items.find(
        (item) => item.kind === "skill" && item.name === event.name,
      )?.tokens ?? 0;
    const deltaTokens = totalTokens - skill.totalTokens;
    if (event.text !== undefined && event.textMode === "current") {
      skill.beforeReplacementTokens = skill.totalTokens;
      skill.lastReset = {
        eventIndex,
        empty: event.text.length === 0,
        deltaTokens,
        totalTokens,
      };
      skill.subsequentParts = {};
      skill.subsequentUnattributedTokens = 0;
      changesBySkill.set(event.name, new Map());
    } else if (
      event.text !== undefined &&
      skill.lastReset !== undefined &&
      event.textMode !== "current"
    ) {
      if (event.part === undefined) {
        skill.subsequentUnattributedTokens += deltaTokens;
      } else {
        const changes = changesBySkill.get(event.name);
        changes.set(event.part, (changes.get(event.part) ?? 0) + deltaTokens);
        skill.subsequentParts = Object.fromEntries(changes);
      }
    }
    skill.totalTokens = totalTokens;
    skill.steps.push({ eventIndex, deltaTokens, totalTokens });
  }
  return [...result.values()];
}

test("reuses one trace and matches prefix estimates across interleaved histories", () => {
  const events = [
    {
      kind: "skill",
      name: "雪🙂",
      event: "loaded",
      text: "base🙂",
      textMode: "additional",
      part: "shared/🧭.md",
    },
    {
      kind: "tool",
      serverId: "local",
      name: "雪🙂",
      event: "definition-shown",
      text: "tool text",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "é",
      event: "loaded",
      text: "beta text",
      textMode: "additional",
      part: "shared/🧭.md",
    },
    {
      kind: "skill",
      name: "雪🙂",
      event: "instructions-read",
      text: "🧭fragment",
      textMode: "additional",
      part: "shared/🧭.md",
    },
    {
      kind: "skill",
      name: "é",
      event: "instructions-read",
      text: "reset",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "雪🙂",
      event: "instructions-read",
      text: "reset🙂",
      textMode: "current",
    },
    {
      kind: "tool",
      serverId: "local",
      name: "雪🙂",
      event: "called",
      text: "other",
    },
    {
      kind: "skill",
      name: "é",
      event: "instructions-read",
      text: "abcd",
      textMode: "additional",
      part: "shared/🧭.md",
    },
    {
      kind: "skill",
      name: "雪🙂",
      event: "instructions-read",
      text: "reset🙂",
      textMode: "additional",
      part: "shared/🧭.md",
    },
    {
      kind: "skill",
      name: "é",
      event: "instructions-read",
      text: "abcd",
      textMode: "additional",
      part: "shared/🧭.md",
    },
    {
      kind: "skill",
      name: "雪🙂",
      event: "instructions-read",
    },
    {
      kind: "skill",
      name: "雪🙂",
      event: "instructions-read",
      text: "qrstuvwxyz",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "雪🙂",
      event: "instructions-read",
      text: "z",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "é",
      event: "instructions-read",
      text: "",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "é",
      event: "instructions-read",
      text: "q🙂",
      textMode: "additional",
      part: "shared/🧭.md",
    },
    { kind: "skill", name: "雪🙂", event: "unloaded" },
  ];
  assert.deepEqual(usagePartResetBoundaries(events), prefixOracle(events));
});

test("event work grows linearly for a long growing history", () => {
  let reads = 0;
  const events = Array.from(
    { length: 1200 },
    (_, index) =>
      new Proxy(
        {
          kind: index % 5 === 0 ? "tool" : "skill",
          ...(index % 5 === 0 ? { serverId: "srv" } : {}),
          name: `item-${index % 7}`,
          event: index % 17 === 0 ? "unloaded" : "instructions-read",
          ...(index % 17 === 0
            ? {}
            : {
                text: `fragment-${index % 11}`,
                textMode: "additional",
                part: `part-${index % 13}`,
              }),
        },
        {
          get(target, property, receiver) {
            reads += 1;
            return Reflect.get(target, property, receiver);
          },
        },
      ),
  );
  usagePartResetBoundaries(events);
  assert.ok(
    reads < events.length * 40,
    `expected linear event reads, got ${reads}`,
  );
});
