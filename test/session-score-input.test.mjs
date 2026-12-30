import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { openSession } from "../packages/server/src/session-state.ts";
import { itemKey } from "../packages/server/src/unload-plan.ts";
import {
  scoreSession,
  toSessionScoreInput,
} from "../packages/server/src/session-score-input.ts";

const skill = (name, shown = name) => ({ kind: "skill", name, shown });
const tool = (server, name, shown = `${server}/${name}`) => ({
  kind: "tool",
  server,
  name,
  shown,
});

function twentyTools(tokens = 300) {
  const shown = "x".repeat(tokens * 4);
  const loads = {
    suite: Array.from({ length: 20 }, (_, i) =>
      tool("toolkit", `tool_${i + 1}`, shown),
    ),
  };
  const inContext = Object.fromEntries(
    loads.suite.map((item) => [
      itemKey(item),
      { kind: "tool", name: `${item.server}/${item.name}`, tokens },
    ]),
  );
  return { loads, inContext };
}

test("fresh session scores 0 with a known window", () => {
  const state = { loads: {}, inContext: {} };
  const input = toSessionScoreInput(state, { totalContext: 200_000 });

  assert.deepEqual(input, { items: [], totalContext: 200_000 });
  assert.equal("freeContext" in input, false);

  const score = scoreSession(state, { totalContext: 200_000 });
  assert.equal(score.itemCount, 0);
  assert.equal(score.tokensUsed, 0);
  assert.equal(score.contextCapacity, 200_000);
  assert.equal(score.percentUsed, 0);
  assert.equal(score.rawScore, 0);
  assert.equal(score.display, "0");
  assert.equal(score.level, "good");
});

test("unknown window reports unknown score while counting items and tokens", () => {
  const state = {
    loads: { writing: [skill("notes")] },
    inContext: {
      "skill:notes": { kind: "skill", name: "notes", tokens: 400 },
    },
  };

  for (const context of [
    undefined,
    {},
    { totalContext: null, freeContext: null },
  ]) {
    const input = toSessionScoreInput(state, context);
    assert.equal("totalContext" in input, false);
    assert.equal("freeContext" in input, false);

    const score = scoreSession(state, context);
    assert.equal(score.itemCount, 1);
    assert.equal(score.tokensUsed, 400);
    assert.equal(score.contextCapacity, null);
    assert.equal(score.percentUsed, null);
    assert.equal(score.rawScore, null);
    assert.equal(score.display, "unknown");
    assert.equal(score.level, null);
  }
});

test("reopened snapshot from openSession produces the same score", async (t) => {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "ct-toolbelts-session-score-")),
  );
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const session = await openSession(dir, "snapshot-session");
  const docsTool = tool("docs", "search", "s".repeat(1200));
  const notesSkill = skill("notes", "n".repeat(400));
  session.state.loads.research = [notesSkill, docsTool];
  session.state.inContext[itemKey(notesSkill)] = {
    kind: "skill",
    name: "notes",
    tokens: 100,
  };
  session.state.inContext[itemKey(docsTool)] = {
    kind: "tool",
    name: "docs/search",
    tokens: 300,
  };
  await session.save();

  const reopened = await openSession(dir, "snapshot-session");
  const before = scoreSession(session.state, { totalContext: 200_000 });
  const after = scoreSession(reopened.state, { totalContext: 200_000 });

  assert.deepEqual(after, before);
  assert.equal(after.itemCount, 2);
  assert.equal(after.tokensUsed, 400);
  assert.equal(after.contextCapacity, 200_000);
});

test("two overlapping belts count shared items once", () => {
  const sharedSkill = skill("shared-guide", "g".repeat(800));
  const sharedTool = tool("docs", "fetch", "f".repeat(400));
  const alphaOnly = skill("alpha-notes", "a".repeat(200));
  const betaOnly = tool("git", "status", "t".repeat(100));

  const state = {
    loads: {
      alpha: [sharedSkill, sharedTool, alphaOnly, sharedSkill],
      beta: [sharedSkill, sharedTool, betaOnly],
    },
    inContext: {
      [itemKey(sharedSkill)]: {
        kind: "skill",
        name: "shared-guide",
        tokens: 200,
      },
      [itemKey(sharedTool)]: {
        kind: "tool",
        name: "docs/fetch",
        tokens: 100,
      },
      [itemKey(alphaOnly)]: {
        kind: "skill",
        name: "alpha-notes",
        tokens: 50,
      },
      [itemKey(betaOnly)]: {
        kind: "tool",
        name: "git/status",
        tokens: 25,
      },
    },
  };

  const input = toSessionScoreInput(state, { totalContext: 200_000 });
  assert.equal(input.items.length, 4);

  const score = calculateLoadScore(input);
  assert.equal(score.itemCount, 4);
  assert.equal(score.tokensUsed, 375);
});

test("unloaded retained skill stays in the score", () => {
  const state = {
    loads: {
      current: [skill("active")],
    },
    inContext: {
      "skill:active": { kind: "skill", name: "active", tokens: 100 },
      "skill:retired": { kind: "skill", name: "retired", tokens: 500 },
    },
  };

  const input = toSessionScoreInput(state, { totalContext: 100_000 });
  assert.equal(input.items.length, 2);

  const retained = input.items.find((item) => item.tokens === 500);
  assert.ok(retained);
  assert.equal(retained.kind, "skill");
  assert.equal(retained.loaded, false);
  assert.equal(retained.inContext, true);

  const score = calculateLoadScore(input);
  assert.equal(score.itemCount, 2);
  assert.equal(score.tokensUsed, 600);
});

test("server-qualified identities stay distinct", () => {
  const serverATool = tool("server-a", "search", "a".repeat(400));
  const serverBTool = tool("server-b", "search", "b".repeat(800));
  const sameNameSkill = skill("search", "c".repeat(200));

  const state = {
    loads: {
      mixed: [serverATool, serverBTool, sameNameSkill],
    },
    inContext: {
      [itemKey(serverATool)]: {
        kind: "tool",
        name: "server-a/search",
        tokens: 100,
      },
      [itemKey(serverBTool)]: {
        kind: "tool",
        name: "server-b/search",
        tokens: 200,
      },
      [itemKey(sameNameSkill)]: {
        kind: "skill",
        name: "search",
        tokens: 50,
      },
    },
  };

  const score = scoreSession(state, { totalContext: 200_000 });
  assert.equal(score.itemCount, 3);
  assert.equal(score.tokensUsed, 350);
});

test("ordinary tools count without inContext; code-mode tools wait for definitions", () => {
  const unloadedDefTool = tool("docs", "lookup", "d".repeat(400));
  const loadedDefTool = tool("docs", "read", "r".repeat(800));
  const loadedSkill = skill("guide", "g".repeat(200));

  const state = {
    loads: {
      docs: [unloadedDefTool, loadedDefTool, loadedSkill],
    },
    inContext: {
      [itemKey(loadedDefTool)]: {
        kind: "tool",
        name: "docs/read",
        tokens: 200,
      },
    },
  };

  const ordinaryScore = scoreSession(state, {
    totalContext: 200_000,
    codeMode: false,
  });
  assert.equal(ordinaryScore.itemCount, 3);
  assert.equal(ordinaryScore.tokensUsed, 350);

  const codeModeInput = toSessionScoreInput(state, {
    totalContext: 200_000,
    codeMode: true,
    residentTokens: {
      [itemKey(unloadedDefTool)]: 100,
    },
  });
  const absentTool = codeModeInput.items.find(
    (item) => item.kind === "tool" && item.definitionInContext === false,
  );
  assert.ok(absentTool);
  assert.equal(absentTool.resident, undefined);

  const codeModeScore = scoreSession(state, {
    freeContext: 100_000,
    codeMode: true,
    residentTokens: {
      [itemKey(unloadedDefTool)]: 100,
    },
  });
  assert.equal(codeModeScore.itemCount, 2);
  assert.equal(codeModeScore.tokensUsed, 250);
  assert.equal(codeModeScore.contextCapacity, 100_100);
});

test("repeated capacity-only keys restore measured tokens just once", () => {
  const resident = { key: "tool:docs/lookup", kind: "tool" };
  const score = scoreSession(
    { loads: {}, inContext: {} },
    {
      freeContext: 900,
      residentTokens: { [resident.key]: 100 },
      capacityOnlyResidents: [resident, resident],
    },
  );

  assert.equal(score.contextCapacity, 1_000);
  assert.equal(score.itemCount, 0);
  assert.equal(score.tokensUsed, 0);
});

test("32K example with 26K free and 6K resident scores 56.9", () => {
  const state = twentyTools(300);
  const residentTokens = Object.fromEntries(
    state.loads.suite.map((item) => [itemKey(item), 300]),
  );

  const input = toSessionScoreInput(state, {
    freeContext: 26_000,
    totalContext: 200_000,
    residentTokens,
  });
  assert.equal(input.freeContext, 26_000);
  assert.equal("totalContext" in input, false);

  const score = calculateLoadScore(input);
  assert.equal(score.itemCount, 20);
  assert.equal(score.tokensUsed, 6_000);
  assert.equal(score.contextCapacity, 32_000);
  assert.equal(score.rawScore, 56.875);
  assert.equal(score.display, "56.9");
  assert.equal(score.level, "slow-down");
});

test("uses freeContext or totalContext, never both, and keeps measured residentTokens", () => {
  const state = {
    loads: { writing: [skill("notes")] },
    inContext: {
      "skill:notes": { kind: "skill", name: "notes", tokens: 500 },
    },
  };

  const withFree = toSessionScoreInput(state, {
    freeContext: 10_000,
    totalContext: 200_000,
    residentTokens: { "skill:notes": 100 },
  });
  assert.equal(withFree.freeContext, 10_000);
  assert.equal("totalContext" in withFree, false);
  assert.equal(withFree.items[0].resident, true);
  assert.equal(withFree.items[0].residentTokens, 100);

  const freeScore = calculateLoadScore(withFree);
  assert.equal(freeScore.tokensUsed, 500);
  assert.equal(freeScore.contextCapacity, 10_100);

  const withTotal = toSessionScoreInput(state, {
    totalContext: 200_000,
    residentTokens: { "skill:notes": 100 },
  });
  assert.equal(withTotal.totalContext, 200_000);
  assert.equal("freeContext" in withTotal, false);
  assert.equal(withTotal.items[0].resident, undefined);
  assert.equal(withTotal.items[0].residentTokens, undefined);
});

test("validates numeric inputs, kind mismatches, prototype keys, and leaves inputs unchanged", () => {
  const state = {
    loads: { constructor: [skill("builder")] },
    inContext: {
      "skill:builder": { kind: "skill", name: "builder", tokens: 40 },
    },
  };
  const snapshot = structuredClone(state);
  const context = {
    freeContext: 1000,
    residentTokens: { "skill:builder": 40 },
  };
  const contextSnapshot = structuredClone(context);

  const score = scoreSession(state, context);
  assert.equal(score.itemCount, 1);
  assert.equal(score.tokensUsed, 40);
  assert.deepEqual(state, snapshot);
  assert.deepEqual(context, contextSnapshot);

  assert.throws(
    () => toSessionScoreInput(state, { freeContext: -1 }),
    RangeError,
  );
  assert.throws(
    () => toSessionScoreInput(state, { totalContext: Number.NaN }),
    RangeError,
  );
  assert.throws(
    () =>
      toSessionScoreInput(state, {
        freeContext: 100,
        residentTokens: { "skill:builder": Number.POSITIVE_INFINITY },
      }),
    RangeError,
  );
  assert.throws(
    () =>
      toSessionScoreInput({
        loads: { bad: [skill("same")] },
        inContext: {
          "skill:same": { kind: "tool", name: "same", tokens: 10 },
        },
      }),
    /has kind "skill" in loads but "tool" in inContext/,
  );
});
