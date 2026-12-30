import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import {
  estimateItemSize,
  estimateItemsSize,
} from "../packages/core/src/item-size.ts";

function identity(item) {
  return `${item.kind}:${item.serverId ?? ""}:${item.name}`;
}

test("partial current replacement retains matching file once and recounts removed files when replayed", () => {
  // Synthetic unequal Unicode fragments; astral-plane code points make UTF-16 length differ from code-point count.
  const summary = "🧭"; // 1 code point (UTF-16 length 2) -> ceil(1/4) = 1
  const retainedFile = "Ωbcde"; // 5 code points -> ceil(5/4) = 2
  const removedFile = "café-🧪!xy"; // 9 code points (UTF-16 length 10) -> ceil(9/4) = 3
  const toolDef = "αβ"; // 2 code points -> ceil(2/4) = 1

  assert.equal(Array.from(summary).length, 1);
  assert.notEqual(summary.length, Array.from(summary).length);
  assert.equal(Array.from(retainedFile).length, 5);
  assert.equal(Array.from(removedFile).length, 9);
  assert.notEqual(removedFile.length, Array.from(removedFile).length);
  assert.equal(Array.from(toolDef).length, 2);

  // Confirm fragments are unequal.
  assert.notEqual(Array.from(summary).length, Array.from(retainedFile).length);
  assert.notEqual(
    Array.from(retainedFile).length,
    Array.from(removedFile).length,
  );
  assert.notEqual(Array.from(summary).length, Array.from(removedFile).length);

  // Confirm combined rounding differs from per-fragment and global rounding.
  assert.equal(estimateItemSize(summary + retainedFile + removedFile), 4);
  assert.notEqual(
    estimateItemSize(summary + retainedFile + removedFile),
    estimateItemSize(summary) +
      estimateItemSize(retainedFile) +
      estimateItemSize(removedFile),
  );
  assert.equal(estimateItemSize(retainedFile) + estimateItemSize(toolDef), 3);
  assert.notEqual(
    estimateItemSize(retainedFile) + estimateItemSize(toolDef),
    estimateItemSize(retainedFile + toolDef),
  );

  const skillId = "skill::atlas";
  const toolId = "tool:docs:lookup";

  const stages = [
    {
      label: "read skill summary",
      event: {
        kind: "skill",
        name: "atlas",
        event: "loaded",
        text: summary,
        textMode: "additional",
        part: "SKILL.md",
      },
      expected: [
        {
          id: skillId,
          context: summary,
          loaded: true,
          inContext: true,
          resident: false,
          residentTokens: undefined,
        },
      ],
    },
    {
      label: "read retained reference file",
      event: {
        kind: "skill",
        name: "atlas",
        event: "instructions-read",
        text: retainedFile,
        textMode: "additional",
        part: "references/keep.md",
      },
      expected: [
        {
          id: skillId,
          context: summary + retainedFile,
          loaded: true,
          inContext: true,
          resident: false,
          residentTokens: undefined,
        },
      ],
    },
    {
      label: "read removed reference file and snapshot resident measurement",
      event: {
        kind: "skill",
        name: "atlas",
        event: "instructions-read",
        text: removedFile,
        textMode: "additional",
        part: "references/drop.md",
        resident: true,
      },
      expected: [
        {
          id: skillId,
          context: summary + retainedFile + removedFile,
          loaded: true,
          inContext: true,
          resident: true,
          residentTokens: estimateItemSize(
            summary + retainedFile + removedFile,
          ),
        },
      ],
    },
    {
      label: "observe second independent item",
      event: {
        kind: "tool",
        serverId: "docs",
        name: "lookup",
        event: "definition-shown",
        text: toolDef,
        textMode: "additional",
        part: "definition",
        resident: true,
      },
      expected: [
        {
          id: skillId,
          context: summary + retainedFile + removedFile,
          loaded: true,
          inContext: true,
          resident: true,
          residentTokens: estimateItemSize(
            summary + retainedFile + removedFile,
          ),
        },
        {
          id: toolId,
          context: toolDef,
          loaded: false,
          inContext: true,
          definitionInContext: true,
          resident: true,
          residentTokens: estimateItemSize(toolDef),
        },
      ],
    },
    {
      label: "shrink skill current text to only the retained file",
      event: {
        kind: "skill",
        name: "atlas",
        event: "instructions-read",
        text: retainedFile,
        textMode: "current",
      },
      expected: [
        {
          id: skillId,
          context: retainedFile,
          loaded: true,
          inContext: true,
          resident: true,
          residentTokens: estimateItemSize(
            summary + retainedFile + removedFile,
          ),
        },
        {
          id: toolId,
          context: toolDef,
          loaded: false,
          inContext: true,
          definitionInContext: true,
          resident: true,
          residentTokens: estimateItemSize(toolDef),
        },
      ],
    },
    {
      label: "replay retained file — must remain counted once",
      event: {
        kind: "skill",
        name: "atlas",
        event: "instructions-read",
        text: retainedFile,
        textMode: "additional",
        part: "references/keep.md",
      },
      expected: [
        {
          id: skillId,
          context: retainedFile,
          loaded: true,
          inContext: true,
          resident: true,
          residentTokens: estimateItemSize(
            summary + retainedFile + removedFile,
          ),
        },
        {
          id: toolId,
          context: toolDef,
          loaded: false,
          inContext: true,
          definitionInContext: true,
          resident: true,
          residentTokens: estimateItemSize(toolDef),
        },
      ],
    },
    {
      label: "replay removed summary — must be counted again",
      event: {
        kind: "skill",
        name: "atlas",
        event: "instructions-read",
        text: summary,
        textMode: "additional",
        part: "SKILL.md",
      },
      expected: [
        {
          id: skillId,
          context: retainedFile + summary,
          loaded: true,
          inContext: true,
          resident: true,
          residentTokens: estimateItemSize(
            summary + retainedFile + removedFile,
          ),
        },
        {
          id: toolId,
          context: toolDef,
          loaded: false,
          inContext: true,
          definitionInContext: true,
          resident: true,
          residentTokens: estimateItemSize(toolDef),
        },
      ],
    },
    {
      label: "replay removed reference file — must be counted again",
      event: {
        kind: "skill",
        name: "atlas",
        event: "instructions-read",
        text: removedFile,
        textMode: "additional",
        part: "references/drop.md",
      },
      expected: [
        {
          id: skillId,
          context: retainedFile + summary + removedFile,
          loaded: true,
          inContext: true,
          resident: true,
          residentTokens: estimateItemSize(
            summary + retainedFile + removedFile,
          ),
        },
        {
          id: toolId,
          context: toolDef,
          loaded: false,
          inContext: true,
          definitionInContext: true,
          resident: true,
          residentTokens: estimateItemSize(toolDef),
        },
      ],
    },
    {
      label: "replay re-added reference file again — must not double count",
      event: {
        kind: "skill",
        name: "atlas",
        event: "instructions-read",
        text: removedFile,
        textMode: "additional",
        part: "references/drop.md",
      },
      expected: [
        {
          id: skillId,
          context: retainedFile + summary + removedFile,
          loaded: true,
          inContext: true,
          resident: true,
          residentTokens: estimateItemSize(
            summary + retainedFile + removedFile,
          ),
        },
        {
          id: toolId,
          context: toolDef,
          loaded: false,
          inContext: true,
          definitionInContext: true,
          resident: true,
          residentTokens: estimateItemSize(toolDef),
        },
      ],
    },
  ];

  const events = stages.map((stage) => stage.event);

  for (let i = 0; i < stages.length; i += 1) {
    const stage = stages[i];
    const usage = contextUsage({ events: events.slice(0, i + 1) });
    assert.equal(usage.basis, "estimated", `stage ${i + 1} (${stage.label})`);
    assert.equal(
      usage.items.length,
      stage.expected.length,
      `stage ${i + 1} (${stage.label}) item count`,
    );

    const byId = new Map(usage.items.map((item) => [identity(item), item]));
    for (const want of stage.expected) {
      const actual = byId.get(want.id);
      assert.ok(actual, `stage ${i + 1} (${stage.label}) missing ${want.id}`);
      assert.equal(
        actual.tokens,
        estimateItemSize(want.context),
        `stage ${i + 1} (${stage.label}) ${want.id} tokens`,
      );
      assert.equal(
        actual.loaded,
        want.loaded,
        `stage ${i + 1} (${stage.label}) ${want.id} loaded`,
      );
      assert.equal(
        actual.inContext,
        want.inContext,
        `stage ${i + 1} (${stage.label}) ${want.id} inContext`,
      );
      assert.equal(
        actual.resident,
        want.resident,
        `stage ${i + 1} (${stage.label}) ${want.id} resident`,
      );
      assert.equal(
        actual.residentTokens,
        want.residentTokens,
        `stage ${i + 1} (${stage.label}) ${want.id} residentTokens`,
      );
      if (want.definitionInContext !== undefined) {
        assert.equal(
          actual.definitionInContext,
          want.definitionInContext,
          `stage ${i + 1} (${stage.label}) ${want.id} definitionInContext`,
        );
      }
    }

    const totalFromUsage = usage.items.reduce(
      (sum, item) => sum + item.tokens,
      0,
    );
    const totalFromExplicitCurrent = estimateItemsSize(
      stage.expected.map((want) => ({ id: want.id, context: want.context })),
    );
    assert.equal(
      totalFromUsage,
      totalFromExplicitCurrent,
      `stage ${i + 1} (${stage.label}) total vs estimateItemsSize`,
    );

    const serialized = JSON.stringify(usage);
    assert.equal(serialized.includes(summary), false);
    assert.equal(serialized.includes(retainedFile), false);
    assert.equal(serialized.includes(removedFile), false);
    assert.equal(serialized.includes(toolDef), false);
  }
});

test("unkeyed replay after partial current replacement deduplicates retained text and recounts removed text", () => {
  const firstFile = "λ1"; // 2 code points -> ceil(2/4) = 1
  const keptFile = "🗺️abc"; // 5 code points (🗺 + VS16 + a + b + c) -> ceil(5/4) = 2
  const otherSkill = "βγδ"; // 3 code points -> ceil(3/4) = 1

  const initialResidentTokens = estimateItemSize(firstFile + keptFile); // 7 cp -> 2

  const stages = [
    {
      label: "read first file",
      event: {
        kind: "skill",
        name: "notes",
        event: "loaded",
        text: firstFile,
      },
      expected: [
        { id: "skill::notes", context: firstFile, residentTokens: undefined },
      ],
    },
    {
      label: "read kept file and mark resident",
      event: {
        kind: "skill",
        name: "notes",
        event: "instructions-read",
        text: keptFile,
        resident: true,
      },
      expected: [
        {
          id: "skill::notes",
          context: firstFile + keptFile,
          residentTokens: initialResidentTokens,
        },
      ],
    },
    {
      label: "add second independent skill with overlapping-free text",
      event: {
        kind: "skill",
        name: "other",
        event: "loaded",
        text: otherSkill,
        resident: true,
      },
      expected: [
        {
          id: "skill::notes",
          context: firstFile + keptFile,
          residentTokens: initialResidentTokens,
        },
        {
          id: "skill::other",
          context: otherSkill,
          residentTokens: estimateItemSize(otherSkill),
        },
      ],
    },
    {
      label: "shrink notes to kept file only",
      event: {
        kind: "skill",
        name: "notes",
        event: "instructions-read",
        text: keptFile,
        textMode: "current",
      },
      expected: [
        {
          id: "skill::notes",
          context: keptFile,
          residentTokens: initialResidentTokens,
        },
        {
          id: "skill::other",
          context: otherSkill,
          residentTokens: estimateItemSize(otherSkill),
        },
      ],
    },
    {
      label: "unkeyed replay of kept file stays counted once",
      event: {
        kind: "skill",
        name: "notes",
        event: "instructions-read",
        text: keptFile,
      },
      expected: [
        {
          id: "skill::notes",
          context: keptFile,
          residentTokens: initialResidentTokens,
        },
        {
          id: "skill::other",
          context: otherSkill,
          residentTokens: estimateItemSize(otherSkill),
        },
      ],
    },
    {
      label: "unkeyed replay of removed file counts again",
      event: {
        kind: "skill",
        name: "notes",
        event: "instructions-read",
        text: firstFile,
      },
      expected: [
        {
          id: "skill::notes",
          context: keptFile + firstFile,
          residentTokens: initialResidentTokens,
        },
        {
          id: "skill::other",
          context: otherSkill,
          residentTokens: estimateItemSize(otherSkill),
        },
      ],
    },
  ];

  const events = stages.map((stage) => stage.event);
  for (let i = 0; i < stages.length; i += 1) {
    const stage = stages[i];
    const usage = contextUsage({ events: events.slice(0, i + 1) });
    assert.equal(usage.basis, "estimated", `stage ${i + 1} (${stage.label})`);

    const byId = new Map(usage.items.map((item) => [identity(item), item]));
    for (const want of stage.expected) {
      const actual = byId.get(want.id);
      assert.ok(actual, `stage ${i + 1} (${stage.label}) missing ${want.id}`);
      assert.equal(actual.tokens, estimateItemSize(want.context));
      assert.equal(actual.residentTokens, want.residentTokens);
    }

    assert.equal(
      usage.items.reduce((sum, item) => sum + item.tokens, 0),
      estimateItemsSize(
        stage.expected.map((want) => ({ id: want.id, context: want.context })),
      ),
      `stage ${i + 1} (${stage.label}) total vs estimateItemsSize`,
    );
  }
});
