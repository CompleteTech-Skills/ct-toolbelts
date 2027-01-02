import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";

function withoutDistances(items) {
  const strip = ({
    charactersUntilNextToken: _charactersUntilNextToken,
    trailingCharactersToRemoveForOneToken:
      _trailingCharactersToRemoveForOneToken,
    ...item
  }) => item;
  return Array.isArray(items) ? items.map(strip) : strip(items);
}

const skillHistory = [
  {
    kind: "skill",
    name: "guide",
    event: "loaded",
    text: "α😀",
    textMode: "current",
    resident: true,
  },
  {
    kind: "skill",
    name: "guide",
    event: "instructions-read",
    part: "guide.md",
    text: "β😀",
    textMode: "additional",
  },
  {
    kind: "skill",
    name: "guide",
    event: "instructions-read",
    part: "guide.md",
    text: "β😀",
    textMode: "additional",
  },
  {
    kind: "skill",
    name: "guide",
    event: "instructions-read",
    part: "notes.md",
    text: "β😀",
    textMode: "additional",
  },
  {
    kind: "skill",
    name: "guide",
    event: "instructions-read",
    text: "🧭abcdefgh",
    textMode: "current",
  },
  {
    kind: "skill",
    name: "guide",
    event: "unloaded",
  },
];

const toolHistory = [
  {
    kind: "tool",
    serverId: "docs",
    name: "lookup",
    event: "loaded",
    codeMode: true,
  },
  {
    kind: "tool",
    serverId: "docs",
    name: "lookup",
    event: "called",
    codeMode: true,
  },
  {
    kind: "tool",
    serverId: "docs",
    name: "lookup",
    event: "definition-shown",
    text: "🚀!",
    textMode: "current",
    resident: true,
    codeMode: true,
  },
  {
    kind: "tool",
    serverId: "docs",
    name: "lookup",
    event: "unloaded",
  },
];

function itemKey(event) {
  return event.kind === "skill"
    ? `skill:${event.name}`
    : `tool:${event.serverId}:${event.name}`;
}

function assembleExpected(events) {
  const state = new Map();

  for (const event of events) {
    const key = itemKey(event);
    let entry = state.get(key);
    if (!entry) {
      entry = {
        kind: event.kind,
        ...(event.kind === "tool" ? { serverId: event.serverId } : {}),
        name: event.name,
        text: "",
        loaded: false,
        resident: false,
        inContext: false,
        ...(event.kind === "tool" ? { definitionInContext: false } : {}),
        codeMode: false,
        represented: new Set(),
        parts: new Map(),
      };
      state.set(key, entry);
    }

    if (event.codeMode !== undefined) entry.codeMode = event.codeMode;
    if (event.resident !== undefined) entry.resident = event.resident;

    if (event.event === "loaded") {
      entry.loaded = true;
      entry.inContext = true;
    }
    if (event.kind === "tool") {
      if (
        event.event === "definition-shown" ||
        (event.event === "loaded" &&
          (!entry.codeMode || event.text !== undefined))
      ) {
        entry.definitionInContext = true;
      }
    }
    if (
      event.event === "instructions-read" ||
      event.event === "definition-shown"
    ) {
      entry.inContext = true;
    }
    if (event.event === "unloaded") {
      entry.loaded = false;
    }

    if (event.text !== undefined) {
      if (event.textMode === "current") {
        entry.text = event.text;
        entry.represented = new Set([event.text]);
        entry.parts.clear();
        entry.inContext = event.text.length > 0;
        if (event.kind === "tool" && event.text.length === 0) {
          entry.definitionInContext = false;
        }
      } else if (event.part !== undefined) {
        let fragments = entry.parts.get(event.part);
        if (!fragments) {
          fragments = new Set();
          entry.parts.set(event.part, fragments);
        }
        if (!fragments.has(event.text)) {
          entry.text += event.text;
          fragments.add(event.text);
          entry.represented.add(event.text);
        }
      } else if (!entry.represented.has(event.text)) {
        entry.text += event.text;
        entry.represented.add(event.text);
      }
    }

    const tokens = estimateItemSize(entry.text);
    if (event.resident === true) {
      entry.residentTokens = tokens;
    } else if (event.resident === false) {
      delete entry.residentTokens;
    }
  }

  return [...state.values()].map((entry) => {
    const item = {
      kind: entry.kind,
      ...(entry.kind === "tool" ? { serverId: entry.serverId } : {}),
      name: entry.name,
      tokens: estimateItemSize(entry.text),
      loaded: entry.loaded,
      resident: entry.resident,
      inContext: entry.inContext,
      ...(entry.kind === "tool"
        ? { definitionInContext: entry.definitionInContext }
        : {}),
    };
    if (entry.residentTokens !== undefined) {
      item.residentTokens = entry.residentTokens;
    }
    return { key: itemKey(item), text: entry.text, item };
  });
}

function allInterleavings(left, right) {
  const results = [];
  const current = [];

  function walk(i, j) {
    if (i === left.length && j === right.length) {
      results.push(current.slice());
      return;
    }
    if (i < left.length) {
      current.push(left[i]);
      walk(i + 1, j);
      current.pop();
    }
    if (j < right.length) {
      current.push(right[j]);
      walk(i, j + 1);
      current.pop();
    }
  }

  walk(0, 0);
  return results;
}

test("pausing an instruction read for a tool lookup matches grouped delivery across all interleavings", () => {
  const skillFirst = [...skillHistory, ...toolHistory];
  const toolFirst = [...toolHistory, ...skillHistory];
  const interleavings = allInterleavings(skillHistory, toolHistory);

  // C(6 + 4, 4) = 210 order-preserving interleavings.
  assert.equal(interleavings.length, 210);

  const groupedSkill = contextUsage({ events: skillFirst });
  const groupedTool = contextUsage({ events: toolFirst });
  const groupedByKey = new Map(
    groupedSkill.items.map((item) => [itemKey(item), item]),
  );

  assert.equal(groupedSkill.basis, "estimated");
  assert.equal(groupedTool.basis, "estimated");
  assert.deepEqual(
    new Map(groupedTool.items.map((item) => [itemKey(item), item])),
    groupedByKey,
  );

  for (let s = 0; s < interleavings.length; s += 1) {
    const schedule = interleavings[s];
    for (let end = 1; end <= schedule.length; end += 1) {
      const prefix = schedule.slice(0, end);
      const expected = assembleExpected(prefix);
      const usage = contextUsage({ events: prefix });

      assert.equal(usage.basis, "estimated", `schedule ${s} prefix ${end}`);
      assert.deepEqual(
        usage.items.map(itemKey),
        expected.map((entry) => entry.key),
        `schedule ${s} prefix ${end}: item order`,
      );

      for (let idx = 0; idx < expected.length; idx += 1) {
        assert.deepEqual(
          withoutDistances(usage.items[idx]),
          expected[idx].item,
          `schedule ${s} prefix ${end}: ${expected[idx].key}`,
        );
      }
    }

    const finalUsage = contextUsage({ events: schedule });
    assert.equal(finalUsage.basis, "estimated", `schedule ${s} final basis`);
    assert.deepEqual(
      new Map(finalUsage.items.map((item) => [itemKey(item), item])),
      groupedByKey,
      `schedule ${s} final items`,
    );
  }
});

test("per-item code point rounding, resident measurements, and estimated label hold after unload", () => {
  const paused = [
    skillHistory[0],
    skillHistory[1],
    toolHistory[0],
    toolHistory[1],
    toolHistory[2],
    skillHistory[2],
    skillHistory[3],
    skillHistory[4],
    skillHistory[5],
    toolHistory[3],
  ];

  // After skill notes.md read (6 code points) and before replacement, the tool
  // definition (2 code points) is already resident.
  const beforeReplacement = contextUsage({ events: paused.slice(0, 7) });
  const preSkill = beforeReplacement.items.find(
    (item) => item.kind === "skill",
  );
  const preTool = beforeReplacement.items.find((item) => item.kind === "tool");
  assert.equal(beforeReplacement.basis, "estimated");
  assert.equal(preSkill.tokens, estimateItemSize("α😀β😀β😀"));
  assert.equal(preSkill.tokens, 2);
  assert.equal(preSkill.resident, true);
  assert.equal(preSkill.residentTokens, 1);
  assert.equal(preTool.tokens, estimateItemSize("🚀!"));
  assert.equal(preTool.tokens, 1);
  assert.equal(preTool.resident, true);
  assert.equal(preTool.residentTokens, 1);
  assert.equal(preTool.definitionInContext, true);

  // Replacement updates the skill while the tool stays resident.
  const afterReplacement = contextUsage({ events: paused.slice(0, 8) });
  const postSkill = afterReplacement.items.find(
    (item) => item.kind === "skill",
  );
  const postTool = afterReplacement.items.find((item) => item.kind === "tool");
  assert.equal(postSkill.tokens, estimateItemSize("🧭abcdefgh"));
  assert.equal(postSkill.tokens, 3);
  assert.equal(postSkill.resident, true);
  assert.equal(postSkill.residentTokens, 1);
  assert.equal(postTool.tokens, 1);
  assert.equal(postTool.resident, true);
  assert.equal(postTool.residentTokens, 1);

  // Per-item rounding exceeds rounding the concatenated text across items,
  // and Unicode code points are counted instead of UTF-16 code units.
  const combinedText = "🧭abcdefgh🚀!";
  assert.equal(postSkill.tokens + postTool.tokens, 4);
  assert.equal(estimateItemSize(combinedText), 3);
  assert.ok(
    postSkill.tokens + postTool.tokens > estimateItemSize(combinedText),
  );
  assert.ok("🧭abcdefgh".length > [..."🧭abcdefgh"].length);

  // After unloading both used items, usage remains labelled as estimated and
  // retains each item's current and measured resident sizes.
  const afterUnload = contextUsage({ events: paused });
  const unloadedSkill = afterUnload.items.find((item) => item.kind === "skill");
  const unloadedTool = afterUnload.items.find((item) => item.kind === "tool");
  assert.equal(afterUnload.basis, "estimated");
  assert.equal(unloadedSkill.loaded, false);
  assert.equal(unloadedSkill.inContext, true);
  assert.equal(unloadedSkill.resident, true);
  assert.equal(unloadedSkill.tokens, 3);
  assert.equal(unloadedSkill.residentTokens, 1);
  assert.equal(unloadedTool.loaded, false);
  assert.equal(unloadedTool.inContext, true);
  assert.equal(unloadedTool.definitionInContext, true);
  assert.equal(unloadedTool.resident, true);
  assert.equal(unloadedTool.tokens, 1);
  assert.equal(unloadedTool.residentTokens, 1);
});
