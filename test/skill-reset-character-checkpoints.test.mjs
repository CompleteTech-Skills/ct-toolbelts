import assert from "node:assert/strict";
import test from "node:test";
import { accountUsageText } from "../packages/core/src/usage-text-accounting.ts";
import { usagePartResetBoundaries } from "../packages/core/src/usage-part-reset-boundaries.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";

test("skill resets retain only current fragments and restart character checkpoints", () => {
  const events = [
    {
      kind: "skill",
      name: "guide",
      event: "loaded",
      text: "base",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "KEEP",
      textMode: "additional",
      part: "keep.md",
    },
    {
      kind: "skill",
      name: "side",
      event: "loaded",
      text: "SIDE",
      textMode: "current",
    },
    {
      kind: "tool",
      serverId: "remote",
      name: "guide",
      event: "definition-shown",
      text: "TOOL",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "DROP",
      textMode: "additional",
      part: "drop.md",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "KEEPbase",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "KEEP",
      textMode: "additional",
      part: "keep.md",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "DROP",
      textMode: "additional",
      part: "drop.md",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "😀ab",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "c",
      textMode: "additional",
      part: "edge.md",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "d",
      textMode: "additional",
      part: "edge.md",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "😀abc",
      textMode: "additional",
      part: "tail.md",
    },
    {
      kind: "skill",
      name: "side",
      event: "instructions-read",
      text: "SIDE+",
      textMode: "current",
    },
    {
      kind: "tool",
      serverId: "remote",
      name: "guide",
      event: "called",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "d",
      textMode: "additional",
      part: "tail.md",
    },
  ];

  const expectedByPosition = [
    { kind: "skill", name: "guide", text: "base" },
    { kind: "skill", name: "guide", text: "baseKEEP" },
    { kind: "skill", name: "side", text: "SIDE" },
    { kind: "tool", serverId: "remote", name: "guide", text: "TOOL" },
    { kind: "skill", name: "guide", text: "baseKEEPDROP" },
    { kind: "skill", name: "guide", text: "KEEPbase" },
    { kind: "skill", name: "guide", text: "KEEPbase" },
    { kind: "skill", name: "guide", text: "KEEPbaseDROP" },
    { kind: "skill", name: "guide", text: "😀ab" },
    { kind: "skill", name: "guide", text: "😀abc" },
    { kind: "skill", name: "guide", text: "😀abcd" },
    { kind: "skill", name: "guide", text: "" },
    { kind: "skill", name: "guide", text: "😀abc" },
    { kind: "skill", name: "side", text: "SIDE+" },
    { kind: "tool", serverId: "remote", name: "guide", text: "TOOL" },
    { kind: "skill", name: "guide", text: "😀abcd" },
  ];
  const accounting = accountUsageText(events);
  assert.equal(accounting.checkpoints.length, expectedByPosition.length);
  for (const [position, expected] of expectedByPosition.entries()) {
    const checkpoint = accounting.checkpoints[position];
    assert.equal(checkpoint.position, position);
    assert.equal(checkpoint.kind, expected.kind);
    assert.equal(checkpoint.name, expected.name);
    if (expected.kind === "tool") {
      assert.equal(checkpoint.serverId, expected.serverId);
    }
    assert.equal(
      checkpoint.estimatedTokens,
      estimateItemSize(expected.text),
      `estimated tokens at global position ${position}`,
    );
    assert.equal(
      checkpoint.estimatedCodePoints,
      [...expected.text].length,
      `estimated code points at global position ${position}`,
    );
  }

  const [guide] = usagePartResetBoundaries(events);
  assert.equal(guide.name, "guide");
  assert.deepEqual(guide.steps, [
    { eventIndex: 0, deltaTokens: 1, totalTokens: 1 },
    { eventIndex: 1, deltaTokens: 1, totalTokens: 2 },
    { eventIndex: 4, deltaTokens: 1, totalTokens: 3 },
    { eventIndex: 5, deltaTokens: -1, totalTokens: 2 },
    { eventIndex: 6, deltaTokens: 0, totalTokens: 2 },
    { eventIndex: 7, deltaTokens: 1, totalTokens: 3 },
    { eventIndex: 8, deltaTokens: -2, totalTokens: 1 },
    { eventIndex: 9, deltaTokens: 0, totalTokens: 1 },
    { eventIndex: 10, deltaTokens: 1, totalTokens: 2 },
    { eventIndex: 11, deltaTokens: -2, totalTokens: 0 },
    { eventIndex: 12, deltaTokens: 1, totalTokens: 1 },
    { eventIndex: 15, deltaTokens: 1, totalTokens: 2 },
  ]);
  assert.equal(guide.beforeReplacementTokens, 2);
  assert.deepEqual(guide.lastReset, {
    eventIndex: 11,
    empty: true,
    deltaTokens: -2,
    totalTokens: 0,
  });
  assert.deepEqual(guide.subsequentParts, { "tail.md": 2 });
  assert.equal(guide.subsequentUnattributedTokens, 0);
  assert.equal(guide.totalTokens, estimateItemSize("😀abcd"));
});
