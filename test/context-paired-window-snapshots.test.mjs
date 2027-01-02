import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  applyUsageContext,
  startUsageContext,
} from "../packages/core/src/usage-context-bridge.ts";

const TOTAL_WINDOW = 10_000;
const skillBase = "b".repeat(40); // 10 tokens
const skillExpanded = "e".repeat(120); // 30 tokens
const toolDefinition = "t".repeat(80); // 20 tokens

const startMeasure = () => ({
  phase: "start",
  report: { totalWindow: TOTAL_WINDOW, freeSpace: null },
  userSetting: null,
});
const midMeasure = (freeSpace) => ({
  phase: "mid-session",
  report: { totalWindow: TOTAL_WINDOW, freeSpace },
  userSetting: null,
});

const loadSkill = {
  kind: "skill",
  name: "guide",
  event: "loaded",
  text: skillBase,
  resident: true,
};
const expandSkill = {
  kind: "skill",
  name: "guide",
  event: "instructions-read",
  text: skillExpanded,
  textMode: "current",
  resident: true,
};

function measuredSnapshot(events, freeSpace) {
  return applyUsageContext(
    startUsageContext(startMeasure()),
    { events },
    midMeasure(freeSpace),
  );
}

test("paired free-space snapshots preserve their own window through identical later events", () => {
  // The first window is measured before expansion: 9,990 free + 10 resident.
  const beforeExpansion = measuredSnapshot([loadSkill], 9_990);
  assert.equal(beforeExpansion.context.available.tokens, TOTAL_WINDOW);
  assert.equal(beforeExpansion.context.measurement.freeSpace, 9_990);

  // The independent second window is measured after expansion: 9,970 free + 30 resident.
  const afterExpansion = measuredSnapshot([loadSkill, expandSkill], 9_970);
  assert.equal(afterExpansion.context.available.tokens, TOTAL_WINDOW);
  assert.equal(afterExpansion.context.measurement.freeSpace, 9_970);

  const expandedBefore = applyUsageContext(
    beforeExpansion,
    { events: [loadSkill, expandSkill] },
    midMeasure(9_970),
  );
  // The reading during expansion still reconstructs from the pre-expansion
  // resident snapshot. The next reading captures the expanded resident text.
  assert.equal(expandedBefore.context.available.tokens, 9_980);
  assert.equal(expandedBefore.context.measurement.residentItems[0].tokens, 10);
  assert.equal(afterExpansion.context.measurement.residentItems[0].tokens, 30);

  const retainedUnload = {
    kind: "skill",
    name: "guide",
    event: "unloaded",
  };
  const withUnloadEvents = [loadSkill, expandSkill, retainedUnload];
  const beforeUnload = applyUsageContext(
    expandedBefore,
    { events: withUnloadEvents },
    midMeasure(9_970),
  );
  const afterUnload = applyUsageContext(
    afterExpansion,
    { events: withUnloadEvents },
    midMeasure(9_970),
  );
  assert.equal(beforeUnload.context.items[0].tokens, 30);
  assert.equal(beforeUnload.items[0].inContext, true);
  assert.equal(beforeUnload.context.available.tokens, TOTAL_WINDOW);
  assert.equal(afterUnload.context.available.tokens, TOTAL_WINDOW);

  const firstToolDefinition = {
    kind: "tool",
    serverId: "docs",
    name: "lookup",
    event: "definition-shown",
    text: toolDefinition,
    resident: true,
  };
  const withToolEvents = [...withUnloadEvents, firstToolDefinition];
  const beforeTool = applyUsageContext(
    beforeUnload,
    { events: withToolEvents },
    midMeasure(9_950),
  );
  const afterTool = applyUsageContext(
    afterUnload,
    { events: withToolEvents },
    midMeasure(9_950),
  );
  assert.equal(
    beforeTool.context.items.find((item) => item.kind === "tool").tokens,
    20,
  );
  assert.equal(beforeTool.context.available.tokens, TOTAL_WINDOW);
  assert.equal(afterTool.context.available.tokens, TOTAL_WINDOW);

  const removeSkillText = {
    kind: "skill",
    name: "guide",
    event: "instructions-read",
    text: "",
    textMode: "current",
  };
  const finalEvents = [...withToolEvents, removeSkillText];
  const beforeFinal = applyUsageContext(
    beforeTool,
    { events: finalEvents },
    midMeasure(9_980),
  );
  const afterFinal = applyUsageContext(
    afterTool,
    { events: finalEvents },
    midMeasure(9_980),
  );

  assert.deepEqual(
    beforeFinal.items.map(({ id, tokens, loaded, inContext }) => ({
      id,
      tokens,
      loaded,
      inContext,
    })),
    afterFinal.items.map(({ id, tokens, loaded, inContext }) => ({
      id,
      tokens,
      loaded,
      inContext,
    })),
  );
  assert.equal(beforeFinal.context.available.tokens, 10_030);
  assert.equal(afterFinal.context.available.tokens, 10_030);
  assert.deepEqual(
    calculateLoadScore(beforeFinal.scoreInput),
    calculateLoadScore(afterFinal.scoreInput),
  );
});

test("chat consumption changes the measured basis only after a new reading", () => {
  const initial = measuredSnapshot([loadSkill, expandSkill], 9_970);
  assert.equal(initial.context.available.tokens, TOTAL_WINDOW);

  // Unreported chat consumed 1,000 tokens; the unchanged skill history is now
  // measured against less free space.
  const afterChatMeasurement = measuredSnapshot(
    [loadSkill, expandSkill],
    8_970,
  );
  assert.equal(afterChatMeasurement.context.measurement.freeSpace, 8_970);
  assert.equal(afterChatMeasurement.context.available.tokens, 9_000);
  assert.notEqual(
    afterChatMeasurement.context.available.tokens,
    initial.context.available.tokens,
  );
});
