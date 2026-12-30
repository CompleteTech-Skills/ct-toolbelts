import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import {
  estimateItemSize,
  estimateItemsSize,
} from "../packages/core/src/item-size.ts";

test("current and incremental observations estimate the same item contexts", () => {
  const skillDescription = "guide name and summary";
  const skillInstructions = " complete instructions for the guide";
  const replacement = "replacement guide text";
  const addedPart = " plus the newly read reference";
  const firstTool = "first server search definition";
  const secondTool = "second server search definition";
  const clearedText = "temporary context before clear";

  const histories = {
    current: [
      {
        kind: "tool",
        serverId: "server-one",
        name: "search",
        event: "definition-shown",
        text: firstTool,
        textMode: "current",
      },
      {
        kind: "tool",
        serverId: "server-one",
        name: "search",
        event: "called",
        text: firstTool,
        textMode: "current",
      },
      {
        kind: "tool",
        serverId: "server-two",
        name: "search",
        event: "definition-shown",
        text: secondTool,
        textMode: "current",
      },
      {
        kind: "skill",
        name: "guide",
        event: "loaded",
        text: skillDescription,
        textMode: "current",
      },
      {
        kind: "skill",
        name: "guide",
        event: "instructions-read",
        text: skillDescription + skillInstructions,
        textMode: "current",
      },
      {
        kind: "skill",
        name: "guide",
        event: "instructions-read",
        text: skillDescription + skillInstructions,
        textMode: "current",
      },
      {
        kind: "skill",
        name: "guide",
        event: "instructions-read",
        text: replacement,
        textMode: "current",
      },
      {
        kind: "skill",
        name: "guide",
        event: "instructions-read",
        text: replacement + addedPart,
        textMode: "current",
      },
      {
        kind: "skill",
        name: "cleared",
        event: "loaded",
        text: clearedText,
        textMode: "current",
      },
      {
        kind: "skill",
        name: "cleared",
        event: "unloaded",
        text: "",
        textMode: "current",
      },
    ],
    incremental: [
      {
        kind: "tool",
        serverId: "server-one",
        name: "search",
        event: "definition-shown",
        text: firstTool,
        textMode: "additional",
        part: "definition",
      },
      {
        kind: "tool",
        serverId: "server-one",
        name: "search",
        event: "called",
        text: firstTool,
        textMode: "additional",
        part: "definition",
      },
      {
        kind: "tool",
        serverId: "server-two",
        name: "search",
        event: "definition-shown",
        text: secondTool,
        textMode: "additional",
        part: "definition",
      },
      {
        kind: "skill",
        name: "guide",
        event: "loaded",
        text: skillDescription,
        textMode: "additional",
        part: "SKILL.md",
      },
      {
        kind: "skill",
        name: "guide",
        event: "instructions-read",
        text: skillInstructions,
        textMode: "additional",
        part: "SKILL.md",
      },
      {
        kind: "skill",
        name: "guide",
        event: "instructions-read",
        text: skillInstructions,
        textMode: "additional",
        part: "SKILL.md",
      },
      {
        kind: "skill",
        name: "guide",
        event: "instructions-read",
        text: replacement,
        textMode: "current",
      },
      {
        kind: "skill",
        name: "guide",
        event: "instructions-read",
        text: addedPart,
        textMode: "additional",
        part: "reference.md",
      },
      {
        kind: "skill",
        name: "cleared",
        event: "loaded",
        text: clearedText,
        textMode: "additional",
        part: "SKILL.md",
      },
      {
        kind: "skill",
        name: "cleared",
        event: "unloaded",
        text: "",
        textMode: "current",
      },
    ],
  };

  const currentUsage = contextUsage({ events: histories.current });
  const incrementalUsage = contextUsage({ events: histories.incremental });
  const expected = [
    {
      kind: "tool",
      serverId: "server-one",
      name: "search",
      context: firstTool,
    },
    {
      kind: "tool",
      serverId: "server-two",
      name: "search",
      context: secondTool,
    },
    {
      kind: "skill",
      name: "guide",
      context: replacement + addedPart,
    },
    { kind: "skill", name: "cleared", context: "" },
  ];
  const identity = ({ kind, serverId, name }) =>
    `${kind}:${serverId ?? ""}:${name}`;
  const expectedById = new Map(expected.map((item) => [identity(item), item]));

  assert.equal(currentUsage.basis, "estimated");
  assert.equal(incrementalUsage.basis, "estimated");
  for (const usage of [currentUsage, incrementalUsage]) {
    assert.equal(usage.items.length, expected.length);
    for (const item of usage.items) {
      const current = expectedById.get(identity(item));
      assert.ok(current, `unexpected item ${identity(item)}`);
      assert.equal(item.tokens, estimateItemSize(current.context));
    }
    assert.equal(
      usage.items.reduce((total, item) => total + item.tokens, 0),
      estimateItemsSize(
        expected.map((item) => ({
          id: identity(item),
          context: item.context,
        })),
      ),
    );
  }
  assert.deepEqual(
    currentUsage.items.map((item) => [identity(item), item.tokens]),
    incrementalUsage.items.map((item) => [identity(item), item.tokens]),
  );
});
