import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";
import { projectSessionLoad } from "../packages/server/src/project-session-load.ts";
import { scoreSession } from "../packages/server/src/session-score-input.ts";
import { openSession } from "../packages/server/src/session-state.ts";
import { itemKey } from "../packages/server/src/unload-plan.ts";

const skill = (name, shown) => ({ kind: "skill", name, shown });
const tool = (server, name, shown) => ({ kind: "tool", server, name, shown });

function makeFakeBackend(loads, skillTexts = {}) {
  return {
    async search() {
      return "ok";
    },
    async load(name) {
      if (!Object.hasOwn(loads, name)) {
        return { status: "not_found", reason: `missing ${name}` };
      }
      return { status: "loaded", items: loads[name] };
    },
    async unload() {
      return { status: "unloaded" };
    },
    async runTool() {
      return { ok: true };
    },
    async readSkill(name, file) {
      const entry = skillTexts[name];
      if (!entry) throw new Error(`missing skill ${name}`);
      return file === undefined ? entry.instructions : entry.files[file];
    },
    async status() {
      return "status";
    },
    async lookUpTool({ server, name }) {
      return `${server}/${name} definition`;
    },
    async runScript() {
      return { ok: true };
    },
  };
}

async function callTool(server, id, name, args = {}) {
  const response = await server.handle({
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name, arguments: args },
  });
  assert.equal(response.error, undefined, JSON.stringify(response));
  assert.equal(response.result.isError, undefined, JSON.stringify(response));
  return response;
}

async function withTempRoot(t, fn) {
  const raw = await mkdtemp(join(tmpdir(), "ct-project-expanded-"));
  const root = await realpath(raw);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  await fn(root);
}

function deepFreeze(value) {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
  return value;
}

test("longer and shorter tool reload matches backend and keeps original resident denominator", async (t) => {
  await withTempRoot(t, async (root) => {
    const initialTool = tool("docs", "search", "t".repeat(200)); // 50 tokens
    const longerTool = tool("docs", "search", "t".repeat(1200)); // 300 tokens
    const shorterTool = tool("docs", "search", "t".repeat(80)); // 20 tokens

    const backend = makeFakeBackend({
      initial: [initialTool],
      longer: [longerTool],
      shorter: [shorterTool],
    });
    const sessionId = "tool-reload";
    const server = await createServer({ backend, root, sessionId });

    await callTool(server, 1, "load", { name: "initial" });
    const beforeState = (await openSession(root, sessionId)).state;

    const context = {
      freeContext: 10_000,
      residentTokens: {
        [itemKey(initialTool)]: estimateItemSize(initialTool.shown),
      },
    };

    const longerProjection = projectSessionLoad(
      beforeState,
      [longerTool],
      context,
    );
    await callTool(server, 2, "load", { name: "longer" });
    const afterLongerState = (await openSession(root, sessionId)).state;
    const actualLonger = scoreSession(afterLongerState, context);

    assert.deepEqual(longerProjection.after, actualLonger);
    assert.equal(longerProjection.before.contextCapacity, 10_050);
    assert.equal(longerProjection.after.contextCapacity, 10_050);
    assert.equal(longerProjection.before.tokensUsed, 50);
    assert.equal(longerProjection.after.tokensUsed, 300);
    assert.equal(longerProjection.delta.tokensUsed, 250);

    const shorterProjection = projectSessionLoad(
      afterLongerState,
      [shorterTool],
      context,
    );
    await callTool(server, 3, "load", { name: "shorter" });
    const afterShorterState = (await openSession(root, sessionId)).state;
    const actualShorter = scoreSession(afterShorterState, context);

    assert.deepEqual(shorterProjection.after, actualShorter);
    assert.equal(shorterProjection.after.contextCapacity, 10_050);
    assert.equal(shorterProjection.after.tokensUsed, 300);
    assert.equal(shorterProjection.delta.tokensUsed, 0);
  });
});

test("expanded skill preserves instructions and files when summary grows or shrinks", async (t) => {
  await withTempRoot(t, async (root) => {
    const initialSkill = skill("writer", "s".repeat(120)); // 30 tokens
    const grownSkill = skill("writer", "s".repeat(520)); // 130 tokens
    const shrunkSkill = skill("writer", "s".repeat(40)); // 10 tokens

    const backend = makeFakeBackend(
      {
        initial: [initialSkill],
        grown: [grownSkill],
        shrunk: [shrunkSkill],
      },
      {
        writer: {
          instructions: "i".repeat(401), // 401 chars
          files: {
            "checklist.md": "f".repeat(199), // 199 chars
          },
        },
      },
    );
    const sessionId = "skill-expand";
    const server = await createServer({ backend, root, sessionId });

    await callTool(server, 1, "load", { name: "initial" });
    await callTool(server, 2, "read_skill", { name: "writer" });
    await callTool(server, 3, "read_skill", {
      name: "writer",
      file: "checklist.md",
    });
    const beforeState = (await openSession(root, sessionId)).state;

    // 120 + 401 + 199 = 720 chars = 180 tokens
    const context = {
      freeContext: 20_000,
      residentTokens: {
        [itemKey(initialSkill)]: 180,
      },
    };

    const grownProjection = projectSessionLoad(
      beforeState,
      [grownSkill],
      context,
    );
    await callTool(server, 4, "load", { name: "grown" });
    const afterGrownState = (await openSession(root, sessionId)).state;
    const actualGrown = scoreSession(afterGrownState, context);

    // 520 + 401 + 199 = 1120 chars = 280 tokens
    assert.deepEqual(grownProjection.after, actualGrown);
    assert.equal(grownProjection.before.tokensUsed, 180);
    assert.equal(grownProjection.after.tokensUsed, 280);
    assert.equal(grownProjection.delta.tokensUsed, 100);
    assert.equal(grownProjection.after.contextCapacity, 20_180);

    const shrunkProjection = projectSessionLoad(
      afterGrownState,
      [shrunkSkill],
      context,
    );
    await callTool(server, 5, "load", { name: "shrunk" });
    const afterShrunkState = (await openSession(root, sessionId)).state;
    const actualShrunk = scoreSession(afterShrunkState, context);

    assert.deepEqual(shrunkProjection.after, actualShrunk);
    assert.equal(shrunkProjection.after.tokensUsed, 280);
    assert.equal(shrunkProjection.delta.tokensUsed, 0);
  });
});

test("skill summary character growth is kept when its token estimate ties", async (t) => {
  await withTempRoot(t, async (root) => {
    const initialSkill = skill("writer", "a");
    const grownSkill = skill("writer", "abcd");
    const backend = makeFakeBackend(
      { initial: [initialSkill], grown: [grownSkill] },
      { writer: { instructions: "i", files: {} } },
    );
    const sessionId = "skill-character-growth";
    const server = await createServer({ backend, root, sessionId });

    await callTool(server, 1, "load", { name: "initial" });
    await callTool(server, 2, "read_skill", { name: "writer" });
    const beforeState = (await openSession(root, sessionId)).state;
    const context = { totalContext: 20_000 };
    const projection = projectSessionLoad(beforeState, [grownSkill], context);

    await callTool(server, 3, "load", { name: "grown" });
    const afterState = (await openSession(root, sessionId)).state;
    assert.deepEqual(projection.after, scoreSession(afterState, context));
    assert.equal(projection.after.tokensUsed, 2);
  });
});

test("overlapping belts match backend without double counting or losing growth", async (t) => {
  await withTempRoot(t, async (root) => {
    const sharedToolV1 = tool("alpha", "lint", "a".repeat(200)); // 50 tokens
    const sharedToolV2 = tool("alpha", "lint", "a".repeat(600)); // 150 tokens
    const sharedSkillV1 = skill("style", "b".repeat(100)); // 25 tokens
    const sharedSkillV2 = skill("style", "b".repeat(300)); // 75 tokens
    const newTool = tool("beta", "format", "c".repeat(400)); // 100 tokens

    const backend = makeFakeBackend(
      {
        "belt-one": [sharedToolV1, sharedSkillV1],
        "belt-two": [sharedToolV2, sharedSkillV2, newTool],
      },
      {
        style: {
          instructions: "d".repeat(200), // 50 tokens
          files: {},
        },
      },
    );
    const sessionId = "overlap-belts";
    const server = await createServer({ backend, root, sessionId });

    await callTool(server, 1, "load", { name: "belt-one" });
    await callTool(server, 2, "read_skill", { name: "style" });
    const beforeState = (await openSession(root, sessionId)).state;

    const actualContext = {
      freeContext: 50_000,
      residentTokens: {
        [itemKey(sharedToolV1)]: 50,
        [itemKey(sharedSkillV1)]: 75,
      },
    };
    const context = {
      freeContext: 50_000,
      residentTokens: {
        ...actualContext.residentTokens,
        [itemKey(newTool)]: 999, // non-resident proposal must not affect capacity
      },
    };

    const projection = projectSessionLoad(
      beforeState,
      [sharedToolV2, sharedSkillV2, newTool],
      context,
    );
    await callTool(server, 3, "load", { name: "belt-two" });
    const afterState = (await openSession(root, sessionId)).state;
    const actual = scoreSession(afterState, actualContext);

    // sharedToolV2: 150, sharedSkillV2 (300 + 200 chars): 125, newTool: 100 -> 375
    assert.deepEqual(projection.after, actual);
    assert.equal(projection.before.itemCount, 2);
    assert.equal(projection.before.tokensUsed, 125);
    assert.equal(projection.before.contextCapacity, 50_125);
    assert.equal(projection.after.itemCount, 3);
    assert.equal(projection.after.tokensUsed, 375);
    assert.equal(projection.after.contextCapacity, 50_125);
    assert.equal(projection.delta.itemCount, 1);
    assert.equal(projection.delta.tokensUsed, 250);
  });
});

test("retained unloaded text keeps counting and grows on reload like backend", async (t) => {
  await withTempRoot(t, async (root) => {
    const initialTool = tool("docs", "query", "q".repeat(200)); // 50 tokens
    const grownTool = tool("docs", "query", "q".repeat(480)); // 120 tokens
    const initialSkill = skill("notes", "n".repeat(160)); // 40 tokens
    const grownSkill = skill("notes", "n".repeat(360)); // 90 tokens

    const backend = makeFakeBackend(
      {
        pack: [initialTool, initialSkill],
        reload: [grownTool, grownSkill],
      },
      {
        notes: {
          instructions: "m".repeat(240), // 60 tokens
          files: {},
        },
      },
    );
    const sessionId = "retained-text";
    const server = await createServer({ backend, root, sessionId });

    await callTool(server, 1, "load", { name: "pack" });
    await callTool(server, 2, "read_skill", { name: "notes" });
    await callTool(server, 3, "unload", { name: "pack" });
    const retainedState = (await openSession(root, sessionId)).state;
    assert.deepEqual(retainedState.loads, {});

    const context = { totalContext: 100_000 };
    const projection = projectSessionLoad(
      retainedState,
      [grownTool, grownSkill],
      context,
    );
    await callTool(server, 4, "load", { name: "reload" });
    const afterState = (await openSession(root, sessionId)).state;
    const actual = scoreSession(afterState, context);

    // Before: tool 50 + skill (160 + 240 = 400 chars = 100) = 150
    // After: tool 120 + skill (360 + 240 = 600 chars = 150) = 270
    assert.deepEqual(projection.after, actual);
    assert.equal(projection.before.itemCount, 2);
    assert.equal(projection.before.tokensUsed, 150);
    assert.equal(projection.after.itemCount, 2);
    assert.equal(projection.after.tokensUsed, 270);
    assert.equal(projection.delta.itemCount, 0);
    assert.equal(projection.delta.tokensUsed, 120);
  });
});

test("code mode keeps unseen tool definitions excluded while growing seen definitions", () => {
  const seenTool = tool("docs", "read", "r".repeat(200)); // 50 tokens
  const seenToolLonger = tool("docs", "read", "r".repeat(600)); // 150 tokens
  const unseenLoaded = tool("docs", "search", "s".repeat(800));
  const unseenProposed = tool("docs", "write", "w".repeat(1200));
  const newSkill = skill("guide", "g".repeat(400)); // 100 tokens

  const state = deepFreeze({
    loads: {
      base: [seenTool, unseenLoaded],
    },
    inContext: {
      [itemKey(seenTool)]: {
        kind: "tool",
        name: "docs/read",
        tokens: 50,
      },
    },
  });
  const proposed = deepFreeze([seenToolLonger, unseenProposed, newSkill]);
  const context = deepFreeze({ totalContext: 200_000, codeMode: true });

  const stateBefore = structuredClone(state);
  const proposedBefore = structuredClone(proposed);
  const contextBefore = structuredClone(context);

  const result = projectSessionLoad(state, proposed, context);

  assert.equal(result.before.itemCount, 1);
  assert.equal(result.before.tokensUsed, 50);
  assert.equal(result.after.itemCount, 2); // seenTool + newSkill only
  assert.equal(result.after.tokensUsed, 150); // seen tool stays at 50 + new skill 100
  assert.equal(result.delta.itemCount, 1);
  assert.equal(result.delta.tokensUsed, 100);

  assert.deepEqual(state, stateBefore);
  assert.deepEqual(proposed, proposedBefore);
  assert.deepEqual(context, contextBefore);
});

test("code-mode pinned reload keeps a previously exposed tool definition unchanged", async (t) => {
  await withTempRoot(t, async (root) => {
    const initialTool = tool("docs", "read", "r".repeat(200)); // 50 tokens
    const longerTool = tool("docs", "read", "r".repeat(800)); // 200 tokens
    const backend = makeFakeBackend({
      initial: [initialTool],
      pinned: [longerTool],
    });
    const sessionId = "code-mode-pinned-reload";
    const firstServer = await createServer({
      backend,
      root,
      sessionId,
      codeMode: true,
    });
    await callTool(firstServer, 1, "load", { name: "initial" });
    await callTool(firstServer, 2, "look_up_tool", { name: "docs/read" });
    const beforeState = (await openSession(root, sessionId)).state;
    const context = { totalContext: 20_000, codeMode: true };
    const projection = projectSessionLoad(beforeState, [longerTool], context);

    await createServer({
      backend,
      root,
      sessionId,
      codeMode: true,
      pinned: { belts: ["pinned"] },
    });
    const afterState = (await openSession(root, sessionId)).state;
    assert.deepEqual(projection.after, scoreSession(afterState, context));
    assert.equal(projection.after.tokensUsed, 50);
  });
});

test("legacy token-unit contextParts are normalized to characters without mutating state", () => {
  const guide = skill("guide", "x".repeat(400)); // 100 tokens
  const state = deepFreeze({
    loads: { first: [skill("guide", "x".repeat(100))] },
    inContext: {
      [itemKey(guide)]: {
        kind: "skill",
        name: "guide",
        tokens: 175, // 25 shown + 100 instructions + 50 file
      },
    },
    contextParts: {
      [itemKey(guide)]: {
        shown: 25,
        instructions: 100,
        "file:notes.md": 50,
      },
    },
  });
  const stateBefore = structuredClone(state);

  const result = projectSessionLoad(state, [guide], { totalContext: 200_000 });

  // 400 shown + 400 instructions + 200 file = 1000 chars = 250 tokens
  assert.equal(result.before.tokensUsed, 175);
  assert.equal(result.after.tokensUsed, 250);
  assert.equal(result.delta.tokensUsed, 75);
  assert.deepEqual(state, stateBefore);
});

test("shorter reload does not shrink a loaded-only skill absent from inContext", () => {
  const longerSkill = skill("guide", "x".repeat(800)); // 200 tokens
  const shorterSkill = skill("guide", "x".repeat(100)); // 25 tokens
  const state = deepFreeze({
    loads: { existing: [longerSkill] },
    inContext: {},
  });

  const result = projectSessionLoad(state, [shorterSkill], {
    totalContext: 200_000,
  });

  assert.equal(result.before.tokensUsed, 200);
  assert.equal(result.after.tokensUsed, 200);
  assert.equal(result.delta.tokensUsed, 0);
});
