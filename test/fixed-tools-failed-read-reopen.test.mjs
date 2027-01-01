import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createServer,
  fixedTools,
  ownToolTokens,
} from "../packages/server/src/mcp-server.ts";

const SKILL_NAME = "synthetic-guide";
const SKILL_KEY = `skill:${SKILL_NAME}`;
const SUMMARY_TEXT = "abcd"; // 4 code points -> 1 token
const REF_ONE = "references/one.md";
const REF_ONE_TEXT = "ef"; // 2 code points -> shown (4) + one (2) = 6 -> ceil(6/4) = 2 tokens
const REF_FAIL = "references/missing.md";
const REF_TWO = "references/two.md";
const REF_TWO_TEXT = "ghij"; // 4 code points -> shown (4) + one (2) + two (4) = 10 -> ceil(10/4) = 3 tokens
const FAILURE_MESSAGE =
  "Backend rejected references/missing.md: simulated synthetic read failure with extra padding text";

const EXPECTED_TOOL_NAMES = [
  "search",
  "load",
  "unload",
  "run_tool",
  "read_skill",
  "status",
];

function createMemoryBackend() {
  const calls = [];
  const files = new Map([
    [REF_ONE, REF_ONE_TEXT],
    [REF_TWO, REF_TWO_TEXT],
  ]);

  const backend = {
    async search(args) {
      calls.push(["search", args]);
      return "none";
    },
    async load(name) {
      calls.push(["load", name]);
      if (name !== SKILL_NAME) {
        return { status: "refused", message: `${name} not found` };
      }
      return {
        status: "loaded",
        items: [{ kind: "skill", name: SKILL_NAME, shown: SUMMARY_TEXT }],
      };
    },
    async unload(items) {
      calls.push(["unload", items]);
    },
    async runTool(server, name, args) {
      calls.push(["runTool", server, name, args]);
      return { content: [{ type: "text", text: "unused" }] };
    },
    async readSkill(name, file) {
      calls.push(["readSkill", name, file]);
      if (name !== SKILL_NAME) throw new Error(`${name} not found`);
      if (file === REF_FAIL) throw new Error(FAILURE_MESSAGE);
      if (!files.has(file)) throw new Error(`Unknown file: ${file}`);
      return files.get(file);
    },
    async status(state) {
      return JSON.stringify({
        loads: state.loads,
        inContext: state.inContext,
        contextParts: state.contextParts,
        contextPartsUnit: state.contextPartsUnit,
      });
    },
  };

  return { backend, calls };
}

function parseStatus(statusText) {
  const suffix = `\nOwn tools: ${ownToolTokens(false)} tokens`;
  assert.equal(statusText.endsWith(suffix), true);
  return JSON.parse(statusText.slice(0, -suffix.length));
}

async function openClient(backend, root, sessionId) {
  const server = await createServer({ backend, root, sessionId });
  let nextId = 1;
  const send = (method, params) =>
    server.handle({
      jsonrpc: "2.0",
      id: nextId++,
      method,
      ...(params === undefined ? {} : { params }),
    });
  const listTools = async () => (await send("tools/list")).result.tools;
  const callTool = async (name, args = {}) =>
    (await send("tools/call", { name, arguments: args })).result;
  const status = async () => {
    const result = await callTool("status");
    assert.equal(result.isError, undefined);
    return {
      raw: result.content[0].text,
      data: parseStatus(result.content[0].text),
    };
  };
  return { server, listTools, callTool, status };
}

test("failed skill reference read does not inflate persisted context across reopen", async (t) => {
  const base = await realpath(
    await mkdtemp(join(tmpdir(), "fixed-tools-failed-read-reopen-")),
  );
  t.after(() => rm(base, { recursive: true, force: true }));

  const controlRoot = join(base, "control");
  const primaryRoot = join(base, "primary");
  const sessionId = "skill-failed-read-session";

  const expectedTools = fixedTools(false);
  assert.deepEqual(
    expectedTools.map((tool) => tool.name),
    EXPECTED_TOOL_NAMES,
  );

  // Control session: load the synthetic skill and read only the first reference.
  const controlMemory = createMemoryBackend();
  const control = await openClient(
    controlMemory.backend,
    controlRoot,
    sessionId,
  );
  assert.deepEqual(await control.listTools(), expectedTools);

  const controlLoad = await control.callTool("load", { name: SKILL_NAME });
  assert.equal(controlLoad.isError, undefined);
  assert.deepEqual(await control.listTools(), expectedTools);

  const controlReadOne = await control.callTool("read_skill", {
    name: SKILL_NAME,
    file: REF_ONE,
  });
  assert.equal(controlReadOne.isError, undefined);
  assert.equal(controlReadOne.content[0].text, REF_ONE_TEXT);

  const controlStatus = await control.status();
  assert.equal(controlStatus.data.contextPartsUnit, "characters");
  assert.deepEqual(controlStatus.data.contextParts[SKILL_KEY], {
    shown: 4,
    [`file:${REF_ONE}`]: 2,
  });
  assert.deepEqual(controlStatus.data.inContext[SKILL_KEY], {
    kind: "skill",
    name: SKILL_NAME,
    tokens: 2,
  });
  assert.deepEqual(await control.listTools(), expectedTools);

  // Primary session: load, read first reference, then fail reading a different reference.
  const primaryMemory = createMemoryBackend();
  const primary = await openClient(
    primaryMemory.backend,
    primaryRoot,
    sessionId,
  );
  assert.deepEqual(await primary.listTools(), expectedTools);

  const primaryLoad = await primary.callTool("load", { name: SKILL_NAME });
  assert.equal(primaryLoad.isError, undefined);
  assert.deepEqual(await primary.listTools(), expectedTools);

  const primaryReadOne = await primary.callTool("read_skill", {
    name: SKILL_NAME,
    file: REF_ONE,
  });
  assert.equal(primaryReadOne.isError, undefined);
  assert.equal(primaryReadOne.content[0].text, REF_ONE_TEXT);

  const failedRead = await primary.callTool("read_skill", {
    name: SKILL_NAME,
    file: REF_FAIL,
  });
  assert.equal(failedRead.isError, true);
  assert.equal(failedRead.content[0].text, FAILURE_MESSAGE);
  assert.deepEqual(await primary.listTools(), expectedTools);

  // Status immediately after the failed read must match the control session.
  assert.deepEqual(await primary.status(), controlStatus);

  // Reopen a fresh server handle on the same temporary root and compare with control.
  const reopened = await openClient(
    primaryMemory.backend,
    primaryRoot,
    sessionId,
  );
  assert.deepEqual(await reopened.listTools(), expectedTools);

  const reopenedStatus = await reopened.status();
  assert.deepEqual(reopenedStatus, controlStatus);
  assert.equal(
    Object.hasOwn(
      reopenedStatus.data.contextParts[SKILL_KEY],
      `file:${REF_FAIL}`,
    ),
    false,
  );

  // Retry successfully with a distinct file.
  const retryReadTwo = await reopened.callTool("read_skill", {
    name: SKILL_NAME,
    file: REF_TWO,
  });
  assert.equal(retryReadTwo.isError, undefined);
  assert.equal(retryReadTwo.content[0].text, REF_TWO_TEXT);
  assert.deepEqual(await reopened.listTools(), expectedTools);

  const afterRetryStatus = await reopened.status();
  assert.equal(afterRetryStatus.data.contextPartsUnit, "characters");
  assert.deepEqual(afterRetryStatus.data.contextParts[SKILL_KEY], {
    shown: 4,
    [`file:${REF_ONE}`]: 2,
    [`file:${REF_TWO}`]: 4,
  });
  assert.deepEqual(afterRetryStatus.data.inContext[SKILL_KEY], {
    kind: "skill",
    name: SKILL_NAME,
    tokens: 3,
  });

  // Repeat reads of both references; each part must contribute once.
  const repeatOne = await reopened.callTool("read_skill", {
    name: SKILL_NAME,
    file: REF_ONE,
  });
  assert.equal(repeatOne.isError, undefined);
  assert.equal(repeatOne.content[0].text, REF_ONE_TEXT);

  const repeatTwo = await reopened.callTool("read_skill", {
    name: SKILL_NAME,
    file: REF_TWO,
  });
  assert.equal(repeatTwo.isError, undefined);
  assert.equal(repeatTwo.content[0].text, REF_TWO_TEXT);
  assert.deepEqual(await reopened.status(), afterRetryStatus);

  // Reopen once more to confirm persisted accounting matches after repeats.
  const finalHandle = await openClient(
    primaryMemory.backend,
    primaryRoot,
    sessionId,
  );
  assert.deepEqual(await finalHandle.listTools(), expectedTools);
  assert.deepEqual(await finalHandle.status(), afterRetryStatus);

  // Second session on the same root cannot see the loaded skill and causes no backend reads.
  const secondSession = await openClient(
    primaryMemory.backend,
    primaryRoot,
    "second-isolated-session",
  );
  assert.deepEqual(await secondSession.listTools(), expectedTools);

  const secondInitialStatus = await secondSession.status();
  assert.deepEqual(secondInitialStatus.data, { loads: {}, inContext: {} });

  const callsBeforeRefusal = primaryMemory.calls.length;
  for (const file of [undefined, REF_ONE, REF_TWO]) {
    const args =
      file === undefined ? { name: SKILL_NAME } : { name: SKILL_NAME, file };
    const refused = await secondSession.callTool("read_skill", args);
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /not loaded/i);
  }
  assert.equal(primaryMemory.calls.length, callsBeforeRefusal);
  assert.deepEqual(await secondSession.status(), secondInitialStatus);
  assert.deepEqual(await secondSession.listTools(), expectedTools);
});
