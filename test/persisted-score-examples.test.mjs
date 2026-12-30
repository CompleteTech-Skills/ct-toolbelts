import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import {
  createServer,
  ownToolTokens,
} from "../packages/server/src/mcp-server.ts";
import { projectSessionLoad } from "../packages/server/src/project-session-load.ts";
import { scoreSession } from "../packages/server/src/session-score-input.ts";
import { openSession } from "../packages/server/src/session-state.ts";

const EXAMPLES = [
  {
    name: "20 tools of 900 tokens in 1M total context",
    perItemTokens: 900,
    context: { totalContext: 1_000_000 },
    expectedCapacity: 1_000_000,
    expectedTokens: 18_000,
    expectedRawScore: 14.5,
    expectedDisplay: "14.5",
    expectedLevel: "good",
  },
  {
    name: "20 tools of 300 tokens in 200K total context",
    perItemTokens: 300,
    context: { totalContext: 200_000 },
    expectedCapacity: 200_000,
    expectedTokens: 6_000,
    expectedRawScore: 17.5,
    expectedDisplay: "17.5",
    expectedLevel: "good",
  },
  {
    name: "20 tools of 900 tokens in 200K total context",
    perItemTokens: 900,
    context: { totalContext: 200_000 },
    expectedCapacity: 200_000,
    expectedTokens: 18_000,
    expectedRawScore: 32.5,
    expectedDisplay: "32.5",
    expectedLevel: "warning",
  },
  {
    name: "20 tools of 300 tokens in 32K total context",
    perItemTokens: 300,
    context: { totalContext: 32_000 },
    expectedCapacity: 32_000,
    expectedTokens: 6_000,
    expectedRawScore: 56.875,
    expectedDisplay: "56.9",
    expectedLevel: "slow-down",
  },
  {
    name: "20 tools of 900 tokens with 60K free before loading",
    perItemTokens: 900,
    context: { freeContext: 60_000, totalContext: 200_000 },
    expectedCapacity: 60_000,
    expectedTokens: 18_000,
    expectedRawScore: 85,
    expectedDisplay: "85",
    expectedLevel: "strong-warning",
  },
];

function makeTool(index, perItemTokens) {
  const name = `tool_${String(index).padStart(2, "0")}`;
  const prefix = `toolkit/${name}: `;
  const targetLength = perItemTokens * 4;
  assert.ok(targetLength > prefix.length);
  const shown = prefix + "x".repeat(targetLength - prefix.length);
  assert.equal(estimateItemSize(shown), perItemTokens);
  return { kind: "tool", server: "toolkit", name, shown };
}

function makeTwentyTools(perItemTokens) {
  return Array.from({ length: 20 }, (_, i) => makeTool(i + 1, perItemTokens));
}

function makeBackend(belts) {
  return {
    async search() {
      return "";
    },
    async load(name) {
      if (!Object.hasOwn(belts, name)) {
        return { status: "not_found", message: `unknown belt ${name}` };
      }
      return { status: "loaded", items: belts[name] };
    },
    async unload() {},
    async runTool(server, name) {
      return { content: [{ type: "text", text: `${server}/${name}` }] };
    },
    async readSkill() {
      throw new Error("no skills in synthetic backend");
    },
    async status(state) {
      const loaded = Object.keys(state.loads).join(", ") || "nothing";
      return `Loaded: ${loaded}`;
    },
  };
}

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "ct-toolbelts-persisted-scores-")),
  );
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

async function callTool(server, name, args = {}) {
  const response = await server.handle({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  });
  assert.ok(response && "result" in response);
  assert.equal(
    response.result.isError,
    undefined,
    response.result.content?.[0]?.text,
  );
  return response.result.content[0].text;
}

function assertExampleScore(score, example) {
  assert.equal(score.itemCount, 20);
  assert.equal(score.contextCapacity, example.expectedCapacity);
  assert.equal(score.tokensUsed, example.expectedTokens);
  assert.equal(
    score.percentUsed,
    (example.expectedTokens / example.expectedCapacity) * 100,
  );
  assert.equal(score.rawScore, example.expectedRawScore);
  assert.equal(score.display, example.expectedDisplay);
  assert.equal(score.level, example.expectedLevel);
}

test("five decision examples match projection after createServer persistence", async (t) => {
  const fixedOverhead = ownToolTokens(false);
  assert.ok(fixedOverhead > 0);

  for (const example of EXAMPLES) {
    await t.test(example.name, async (sub) => {
      const root = await makeRoot(sub);
      const sessionId = "single-belt";
      const tools = makeTwentyTools(example.perItemTokens);
      const server = await createServer({
        backend: makeBackend({ suite: tools }),
        root,
        sessionId,
      });

      const beforeSession = await openSession(root, sessionId);
      const projection = projectSessionLoad(
        beforeSession.state,
        tools,
        example.context,
      );
      assert.equal(projection.before.itemCount, 0);
      assert.equal(projection.before.tokensUsed, 0);
      assert.equal(projection.before.contextCapacity, example.expectedCapacity);
      assertExampleScore(projection.after, example);

      const loadReply = JSON.parse(
        await callTool(server, "load", { name: "suite" }),
      );
      assert.equal(loadReply.status, "loaded");
      assert.equal(loadReply.items.length, 20);

      const statusText = await callTool(server, "status");
      assert.match(
        statusText,
        new RegExp(`Own tools: ${fixedOverhead} tokens`),
      );

      const reopened = await openSession(root, sessionId);
      const persistedScore = scoreSession(reopened.state, example.context);

      assert.deepEqual(persistedScore, projection.after);
      assertExampleScore(persistedScore, example);
      assert.equal(persistedScore.tokensUsed, example.expectedTokens);
      assert.notEqual(
        persistedScore.tokensUsed,
        example.expectedTokens + fixedOverhead,
      );
    });
  }
});

test("five decision examples avoid duplicate counting with overlapping belts", async (t) => {
  const fixedOverhead = ownToolTokens(false);
  assert.ok(fixedOverhead > 0);

  for (const example of EXAMPLES) {
    await t.test(example.name, async (sub) => {
      const root = await makeRoot(sub);
      const sessionId = "overlapping-belts";
      const tools = makeTwentyTools(example.perItemTokens);
      const beltA = tools.slice(0, 12);
      const beltB = tools.slice(8, 20);
      const server = await createServer({
        backend: makeBackend({ "belt-a": beltA, "belt-b": beltB }),
        root,
        sessionId,
      });

      const beforeSession = await openSession(root, sessionId);
      const projection = projectSessionLoad(
        beforeSession.state,
        [...beltA, ...beltB],
        example.context,
      );
      assert.equal(projection.before.itemCount, 0);
      assert.equal(projection.before.tokensUsed, 0);
      assert.equal(projection.before.contextCapacity, example.expectedCapacity);
      assertExampleScore(projection.after, example);

      const replyA = JSON.parse(
        await callTool(server, "load", { name: "belt-a" }),
      );
      const replyB = JSON.parse(
        await callTool(server, "load", { name: "belt-b" }),
      );
      assert.equal(replyA.status, "loaded");
      assert.equal(replyB.status, "loaded");

      const statusText = await callTool(server, "status");
      assert.match(
        statusText,
        new RegExp(`Own tools: ${fixedOverhead} tokens`),
      );

      const reopened = await openSession(root, sessionId);
      assert.deepEqual(Object.keys(reopened.state.loads).sort(), [
        "belt-a",
        "belt-b",
      ]);
      assert.equal(
        reopened.state.loads["belt-a"].length +
          reopened.state.loads["belt-b"].length,
        24,
      );

      const persistedScore = scoreSession(reopened.state, example.context);

      assert.deepEqual(persistedScore, projection.after);
      assertExampleScore(persistedScore, example);
      assert.notEqual(
        persistedScore.tokensUsed,
        example.expectedTokens + fixedOverhead,
      );
    });
  }
});
