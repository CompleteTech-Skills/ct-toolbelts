import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { toLoadScoreInput } from "../packages/core/src/available-context.ts";
import {
  scoreSession,
  toSessionScoreInput,
} from "../packages/server/src/session-score-input.ts";
import { itemKey } from "../packages/server/src/unload-plan.ts";

const skill = (name, shown = name) => ({ kind: "skill", name, shown });
const tool = (server, name, shown = `${server}/${name}`) => ({
  kind: "tool",
  server,
  name,
  shown,
});

test("removed residents preserve measured capacity, but not current usage", async (t) => {
  await t.test("partial removal matches core conversion", () => {
    const retained = skill("guide", "g".repeat(1200));
    const removed = tool("docs", "search", "s".repeat(800));
    const retainedKey = itemKey(retained);
    const removedKey = itemKey(removed);
    const state = {
      loads: { active: [retained] },
      inContext: {
        [retainedKey]: { kind: "skill", name: "guide", tokens: 300 },
      },
    };
    const context = {
      freeContext: 4600,
      residentTokens: { [retainedKey]: 300, [removedKey]: 200 },
      capacityOnlyResidents: [{ key: removedKey, kind: "tool" }],
    };
    const coreInput = toLoadScoreInput({
      items: [{ id: retainedKey, kind: "skill", tokens: 300 }],
      available: { tokens: 5100, basis: "free-space", estimate: false },
      measurement: {
        freeSpace: 4600,
        residentItems: [
          { id: retainedKey, kind: "skill", tokens: 300 },
          { id: removedKey, kind: "tool", tokens: 200 },
        ],
      },
    });

    const input = toSessionScoreInput(state, context);
    assert.equal(input.items.length, 2);
    assert.equal(input.items[1].loaded, false);
    assert.equal(input.items[1].inContext, false);
    assert.equal(input.items[1].residentTokens, 200);
    assert.deepEqual(
      scoreSession(state, context),
      calculateLoadScore(coreInput),
    );
    assert.equal(scoreSession(state, context).itemCount, 1);
    assert.equal(scoreSession(state, context).tokensUsed, 300);
    assert.equal(scoreSession(state, context).contextCapacity, 5100);
  });

  await t.test("full removal and zero free space retain capacity only", () => {
    const removedSkill = skill("old-guide");
    const removedTool = tool("docs", "lookup");
    const skillKey = itemKey(removedSkill);
    const toolKey = itemKey(removedTool);
    const state = { loads: {}, inContext: {} };
    const context = {
      freeContext: 0,
      residentTokens: { [skillKey]: 120, [toolKey]: 80 },
      capacityOnlyResidents: [
        { key: skillKey, kind: "skill" },
        { key: toolKey, kind: "tool" },
      ],
    };
    const score = scoreSession(state, context);

    assert.equal(score.itemCount, 0);
    assert.equal(score.tokensUsed, 0);
    assert.equal(score.contextCapacity, 200);
    assert.deepEqual(
      score,
      calculateLoadScore({
        freeContext: 0,
        items: [
          {
            kind: "skill",
            tokens: 120,
            loaded: false,
            inContext: false,
            resident: true,
            residentTokens: 120,
          },
          {
            kind: "tool",
            tokens: 80,
            loaded: false,
            inContext: false,
            resident: true,
            residentTokens: 80,
          },
        ],
      }),
    );
  });

  await t.test("retained instructions remain usage and capacity", () => {
    const retained = skill("instructions");
    const removed = tool("docs", "search");
    const retainedKey = itemKey(retained);
    const removedKey = itemKey(removed);
    const state = {
      loads: {},
      inContext: {
        [retainedKey]: {
          kind: "skill",
          name: "instructions",
          tokens: 400,
        },
      },
    };
    const context = {
      freeContext: 900,
      residentTokens: { [retainedKey]: 400, [removedKey]: 100 },
      capacityOnlyResidents: [{ key: removedKey, kind: "tool" }],
    };
    const score = scoreSession(state, context);

    assert.equal(score.itemCount, 1);
    assert.equal(score.tokensUsed, 400);
    assert.equal(score.contextCapacity, 1400);
    assert.deepEqual(
      score,
      calculateLoadScore({
        freeContext: 900,
        items: [
          {
            kind: "skill",
            tokens: 400,
            loaded: false,
            inContext: true,
            resident: true,
            residentTokens: 400,
          },
          {
            kind: "tool",
            tokens: 100,
            loaded: false,
            inContext: false,
            resident: true,
            residentTokens: 100,
          },
        ],
      }),
    );
  });

  await t.test(
    "subsequent measurement drops formerly removed residents",
    () => {
      const retained = skill("guide");
      const removed = tool("docs", "search");
      const retainedKey = itemKey(retained);
      const removedKey = itemKey(removed);
      const state = {
        loads: { active: [retained] },
        inContext: {
          [retainedKey]: { kind: "skill", name: "guide", tokens: 300 },
        },
      };
      const context = {
        freeContext: 4500,
        residentTokens: { [retainedKey]: 300 },
      };
      const score = scoreSession(state, context);

      assert.equal(removedKey in context.residentTokens, false);
      assert.equal(score.itemCount, 1);
      assert.equal(score.tokensUsed, 300);
      assert.equal(score.contextCapacity, 4800);
    },
  );

  await t.test("total-window fallback ignores measurement residents", () => {
    const removed = skill("old-guide");
    const key = itemKey(removed);
    const state = { loads: {}, inContext: {} };
    const input = toSessionScoreInput(state, {
      totalContext: 20_000,
      residentTokens: { [key]: 300 },
      capacityOnlyResidents: [{ key, kind: "skill" }],
    });

    assert.deepEqual(input, { items: [], totalContext: 20_000 });
    assert.equal(
      scoreSession(state, { totalContext: 20_000 }).contextCapacity,
      20_000,
    );
  });
});
