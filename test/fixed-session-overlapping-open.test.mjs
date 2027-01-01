import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  codexThread,
  createSessionRouter,
} from "../packages/adapters/src/session-router.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";

const DEFAULT_TOOL_NAMES = [
  "search",
  "load",
  "unload",
  "run_tool",
  "read_skill",
  "status",
];

const FIXTURE_BELTS = {
  "alpha-belt": {
    skillName: "alpha-skill",
    shown: "skill alpha-skill: Inert alpha fixture",
    instructions: "Alpha inert skill text.\nLine two.",
  },
  "beta-belt": {
    skillName: "beta-skill",
    shown: "skill beta-skill: Inert beta fixture",
    instructions: "Beta inert skill text.\nLine two.",
  },
};

const SKILL_TEXT_BY_NAME = Object.fromEntries(
  Object.values(FIXTURE_BELTS).map((entry) => [
    entry.skillName,
    entry.instructions,
  ]),
);

function makeDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function makeTempRoot(t) {
  const raw = await mkdtemp(join(tmpdir(), "fixed-session-overlap-"));
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function createInertBackend() {
  return {
    async search(args) {
      return `search:${args.query}`;
    },
    async load(name) {
      const fixture = FIXTURE_BELTS[name];
      if (!fixture) {
        return { status: "refused", message: `Unknown fixture belt: ${name}` };
      }
      return {
        status: "loaded",
        items: [
          {
            kind: "skill",
            name: fixture.skillName,
            shown: fixture.shown,
          },
        ],
      };
    },
    async runTool() {
      return { content: [{ type: "text", text: "inert-tool-result" }] };
    },
    async readSkill(name) {
      const text = SKILL_TEXT_BY_NAME[name];
      if (text === undefined) {
        throw new Error(`Unknown fixture skill: ${name}`);
      }
      return text;
    },
    async status(state) {
      const loaded = Object.keys(state.loads).sort();
      return `Loaded: ${loaded.join(", ") || "nothing"}`;
    },
  };
}

function toolCall(id, name, args = {}, meta = undefined) {
  const params = { name, arguments: args };
  if (meta !== undefined) params._meta = meta;
  return {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params,
  };
}

async function listTools(handler, id) {
  const response = await handler.handle({
    jsonrpc: "2.0",
    id,
    method: "tools/list",
    params: {},
  });
  assert.equal(response.jsonrpc, "2.0");
  assert.equal(response.id, id);
  return response.result.tools;
}

function assertDefaultSixTools(tools) {
  assert.equal(tools.length, 6);
  assert.deepEqual(
    tools.map((tool) => tool.name),
    DEFAULT_TOOL_NAMES,
  );
}

test("two simultaneous fixed-tool requests share one deferred open while another session completes independently", async (t) => {
  const root = await makeTempRoot(t);
  const backend = createInertBackend();
  const base = await createServer({ backend, root, sessionId: "base" });

  const keyA = JSON.stringify(["codex", "thread-alpha"]);
  const keyB = JSON.stringify(["codex", "thread-beta"]);

  const openCount = new Map();
  const openStarted = new Map([
    [keyA, makeDeferred()],
    [keyB, makeDeferred()],
  ]);
  const openGates = new Map([
    [keyA, makeDeferred()],
    [keyB, makeDeferred()],
  ]);

  const seenBySession = new Map();
  const router = createSessionRouter({
    agent: "codex",
    sessionOf: codexThread,
    base,
    async open(sessionKey) {
      const count = (openCount.get(sessionKey) ?? 0) + 1;
      openCount.set(sessionKey, count);
      openStarted.get(sessionKey)?.resolve();
      const gate = openGates.get(sessionKey);
      if (gate) await gate.promise;
      const server = await createServer({
        backend,
        root,
        sessionId: sessionKey,
      });
      return {
        async handle(message) {
          const list = seenBySession.get(sessionKey) ?? [];
          list.push(message.id);
          seenBySession.set(sessionKey, list);
          return server.handle(message);
        },
      };
    },
  });

  const toolsBefore = await listTools(router, 1);
  assertDefaultSixTools(toolsBefore);

  // Start two simultaneous fixed-tool requests for session A while its server is still opening.
  const reqA1 = router.handle(
    toolCall(101, "load", { name: "alpha-belt" }, { threadId: "thread-alpha" }),
  );
  const reqA2 = router.handle(
    toolCall(102, "search", { query: "alpha" }, { threadId: "thread-alpha" }),
  );
  await openStarted.get(keyA).promise;
  assert.equal(openCount.get(keyA), 1);

  // Session B opens and completes independently while session A is still deferred.
  let sessionASettled = false;
  reqA1.finally(() => {
    sessionASettled = true;
  });
  reqA2.finally(() => {
    sessionASettled = true;
  });

  const reqB = router.handle(
    toolCall(201, "load", { name: "beta-belt" }, { threadId: "thread-beta" }),
  );
  await openStarted.get(keyB).promise;
  assert.equal(openCount.get(keyB), 1);
  openGates.get(keyB).resolve();

  const resB = await reqB;
  assert.equal(resB.jsonrpc, "2.0");
  assert.equal(resB.id, 201);
  assert.equal(resB.result.isError, undefined);
  assert.match(resB.result.content[0].text, /beta-skill/);
  assert.equal(sessionASettled, false);

  // Now finish opening session A and verify both queued calls shared that single open.
  openGates.get(keyA).resolve();
  const [resA1, resA2] = await Promise.all([reqA1, reqA2]);

  assert.equal(openCount.get(keyA), 1);
  assert.equal(openCount.get(keyB), 1);

  assert.equal(resA1.jsonrpc, "2.0");
  assert.equal(resA1.id, 101);
  assert.equal(resA1.result.isError, undefined);
  assert.match(resA1.result.content[0].text, /alpha-skill/);

  assert.equal(resA2.jsonrpc, "2.0");
  assert.equal(resA2.id, 102);
  assert.equal(resA2.result.isError, undefined);
  assert.equal(resA2.result.content[0].text, "search:alpha");

  assert.deepEqual((seenBySession.get(keyA) ?? []).sort(), [101, 102]);
  assert.deepEqual(seenBySession.get(keyB), [201]);

  // Verify session state stayed separate after overlapping open completed.
  const statusA = await router.handle(
    toolCall(301, "status", {}, { threadId: "thread-alpha" }),
  );
  const statusB = await router.handle(
    toolCall(302, "status", {}, { threadId: "thread-beta" }),
  );
  assert.match(statusA.result.content[0].text, /Loaded: alpha-belt/);
  assert.doesNotMatch(statusA.result.content[0].text, /beta-belt/);
  assert.match(statusB.result.content[0].text, /Loaded: beta-belt/);
  assert.doesNotMatch(statusB.result.content[0].text, /alpha-belt/);

  const toolsAfter = await listTools(router, 999);
  assertDefaultSixTools(toolsAfter);
  assert.deepEqual(toolsAfter, toolsBefore);
});

test("rejected shared reopen errors both callers, then concurrent status and skill read retry with one fresh open", async (t) => {
  const root = await makeTempRoot(t);
  const backend = createInertBackend();

  const keyOne = JSON.stringify(["codex", "thread-one"]);
  const keyTwo = JSON.stringify(["codex", "thread-two"]);

  // Prepopulate distinct sessions through the first router.
  const firstBase = await createServer({ backend, root, sessionId: "base" });
  let firstRouter = createSessionRouter({
    agent: "codex",
    sessionOf: codexThread,
    base: firstBase,
    open: (sessionKey) =>
      createServer({ backend, root, sessionId: sessionKey }),
  });

  const toolsBefore = await listTools(firstRouter, 1);
  assertDefaultSixTools(toolsBefore);

  const loadOne = await firstRouter.handle(
    toolCall(11, "load", { name: "alpha-belt" }, { threadId: "thread-one" }),
  );
  const loadTwo = await firstRouter.handle(
    toolCall(12, "load", { name: "beta-belt" }, { threadId: "thread-two" }),
  );
  assert.equal(loadOne.result.isError, undefined);
  assert.equal(loadTwo.result.isError, undefined);

  const initialSkillOne = await firstRouter.handle(
    toolCall(
      13,
      "read_skill",
      { name: "alpha-skill" },
      { threadId: "thread-one" },
    ),
  );
  const initialSkillTwo = await firstRouter.handle(
    toolCall(
      14,
      "read_skill",
      { name: "beta-skill" },
      { threadId: "thread-two" },
    ),
  );
  assert.equal(
    initialSkillOne.result.content[0].text,
    FIXTURE_BELTS["alpha-belt"].instructions,
  );
  assert.equal(
    initialSkillTwo.result.content[0].text,
    FIXTURE_BELTS["beta-belt"].instructions,
  );

  // Drop the first router before attempting a shared reopen on a second router.
  firstRouter = null;

  const secretError = "INTERNAL_REOPEN_DETAIL_DO_NOT_LEAK";
  const reopenCounts = new Map();
  const rejectGate = makeDeferred();
  const firstAttemptStarted = makeDeferred();
  const retryGate = makeDeferred();
  const secondAttemptStarted = makeDeferred();

  const secondBase = await createServer({ backend, root, sessionId: "base" });
  const secondRouter = createSessionRouter({
    agent: "codex",
    sessionOf: codexThread,
    base: secondBase,
    async open(sessionKey) {
      const attempt = (reopenCounts.get(sessionKey) ?? 0) + 1;
      reopenCounts.set(sessionKey, attempt);

      if (sessionKey === keyOne && attempt === 1) {
        firstAttemptStarted.resolve();
        await rejectGate.promise;
        throw new Error(secretError);
      }

      if (sessionKey === keyOne && attempt === 2) {
        secondAttemptStarted.resolve();
        await retryGate.promise;
      }

      return createServer({ backend, root, sessionId: sessionKey });
    },
  });

  // First shared reopen fails; both callers must receive an error without internal details.
  const failedStatus = secondRouter.handle(
    toolCall(301, "status", {}, { threadId: "thread-one" }),
  );
  const failedSkill = secondRouter.handle(
    toolCall(
      302,
      "read_skill",
      { name: "alpha-skill" },
      { threadId: "thread-one" },
    ),
  );
  await firstAttemptStarted.promise;
  assert.equal(reopenCounts.get(keyOne), 1);

  rejectGate.reject(new Error(secretError));
  const [errStatus, errSkill] = await Promise.all([failedStatus, failedSkill]);

  assert.equal(errStatus.jsonrpc, "2.0");
  assert.equal(errStatus.id, 301);
  assert.equal(errStatus.result.isError, true);
  assert.equal(errStatus.result.content[0].text.includes(secretError), false);

  assert.equal(errSkill.jsonrpc, "2.0");
  assert.equal(errSkill.id, 302);
  assert.equal(errSkill.result.isError, true);
  assert.equal(errSkill.result.content[0].text.includes(secretError), false);

  // Retry with concurrent status and skill read; both must share exactly one fresh open.
  const retryStatus = secondRouter.handle(
    toolCall(401, "status", {}, { threadId: "thread-one" }),
  );
  const retrySkill = secondRouter.handle(
    toolCall(
      402,
      "read_skill",
      { name: "alpha-skill" },
      { threadId: "thread-one" },
    ),
  );
  await secondAttemptStarted.promise;
  assert.equal(reopenCounts.get(keyOne), 2);

  retryGate.resolve();
  const [okStatus, okSkill] = await Promise.all([retryStatus, retrySkill]);

  assert.equal(reopenCounts.get(keyOne), 2);

  assert.equal(okStatus.jsonrpc, "2.0");
  assert.equal(okStatus.id, 401);
  assert.equal(okStatus.result.isError, undefined);
  assert.match(okStatus.result.content[0].text, /Loaded: alpha-belt/);
  assert.doesNotMatch(okStatus.result.content[0].text, /beta-belt/);

  assert.equal(okSkill.jsonrpc, "2.0");
  assert.equal(okSkill.id, 402);
  assert.equal(okSkill.result.isError, undefined);
  assert.equal(
    okSkill.result.content[0].text,
    FIXTURE_BELTS["alpha-belt"].instructions,
  );

  // Confirm the other prepopulated session remained intact and isolated.
  const otherStatus = await secondRouter.handle(
    toolCall(501, "status", {}, { threadId: "thread-two" }),
  );
  assert.equal(reopenCounts.get(keyTwo), 1);
  assert.equal(otherStatus.result.isError, undefined);
  assert.match(otherStatus.result.content[0].text, /Loaded: beta-belt/);
  assert.doesNotMatch(otherStatus.result.content[0].text, /alpha-belt/);

  const toolsAfter = await listTools(secondRouter, 999);
  assertDefaultSixTools(toolsAfter);
  assert.deepEqual(toolsAfter, toolsBefore);
});
