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

const SKILL_NAME = "accounting-skill";
const FILE_ONE = "references/one.md";
const FILE_TWO = "references/two.md";

// Each part is 2 Unicode code points (ceil(2/4) = 1 per part).
// Rounding each file separately diverges from rounding the combined skill:
// 2 -> 1 (vs 1), 4 -> 1 (vs 2), 6 -> 2 (vs 3), 8 -> 2 (vs 4).
// The compass emoji is 1 code point / 2 UTF-16 code units, so UTF-16 length
// would give 9 -> 3 instead of 8 -> 2.
const SUMMARY_TEXT = "ab";
const INSTRUCTIONS_TEXT = "cd";
const FILE_ONE_TEXT = "ef";
const FILE_TWO_TEXT = "g🧭";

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
    [undefined, INSTRUCTIONS_TEXT],
    [FILE_ONE, FILE_ONE_TEXT],
    [FILE_TWO, FILE_TWO_TEXT],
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

test("restarting between skill file reads matches an uninterrupted control", async (t) => {
  const base = await realpath(
    await mkdtemp(join(tmpdir(), "resume-skill-file-accounting-")),
  );
  t.after(() => rm(base, { recursive: true, force: true }));

  const controlRoot = join(base, "control");
  const restartedRoot = join(base, "restarted");
  const sessionId = "skill-accounting-session";

  const expectedTools = fixedTools(false);
  assert.deepEqual(
    expectedTools.map((tool) => tool.name),
    EXPECTED_TOOL_NAMES,
  );

  // Uninterrupted control session
  const controlMemory = createMemoryBackend();
  const control = await openClient(
    controlMemory.backend,
    controlRoot,
    sessionId,
  );
  const controlToolsBefore = await control.listTools();
  assert.deepEqual(controlToolsBefore, expectedTools);

  const steps = [
    {
      label: "load summary",
      run: async (client) => {
        const res = await client.callTool("load", { name: SKILL_NAME });
        assert.equal(res.isError, undefined);
      },
      expectedTokens: 1,
      expectedParts: { shown: 2 },
      expectedLoaded: true,
    },
    {
      label: "read instructions",
      run: async (client) => {
        const res = await client.callTool("read_skill", { name: SKILL_NAME });
        assert.equal(res.isError, undefined);
        assert.equal(res.content[0].text, INSTRUCTIONS_TEXT);
      },
      expectedTokens: 1,
      expectedParts: { shown: 2, instructions: 2 },
      expectedLoaded: true,
    },
    {
      label: "read first supplementary file",
      run: async (client) => {
        const res = await client.callTool("read_skill", {
          name: SKILL_NAME,
          file: FILE_ONE,
        });
        assert.equal(res.isError, undefined);
        assert.equal(res.content[0].text, FILE_ONE_TEXT);
      },
      expectedTokens: 2,
      expectedParts: { shown: 2, instructions: 2, [`file:${FILE_ONE}`]: 2 },
      expectedLoaded: true,
    },
    {
      label: "read second supplementary file",
      run: async (client) => {
        const res = await client.callTool("read_skill", {
          name: SKILL_NAME,
          file: FILE_TWO,
        });
        assert.equal(res.isError, undefined);
        assert.equal(res.content[0].text, FILE_TWO_TEXT);
      },
      expectedTokens: 2,
      expectedParts: {
        shown: 2,
        instructions: 2,
        [`file:${FILE_ONE}`]: 2,
        [`file:${FILE_TWO}`]: 2,
      },
      expectedLoaded: true,
    },
    {
      label: "repeat first supplementary file read",
      run: async (client) => {
        const res = await client.callTool("read_skill", {
          name: SKILL_NAME,
          file: FILE_ONE,
        });
        assert.equal(res.isError, undefined);
        assert.equal(res.content[0].text, FILE_ONE_TEXT);
      },
      expectedTokens: 2,
      expectedParts: {
        shown: 2,
        instructions: 2,
        [`file:${FILE_ONE}`]: 2,
        [`file:${FILE_TWO}`]: 2,
      },
      expectedLoaded: true,
    },
    {
      label: "unload skill",
      run: async (client) => {
        const res = await client.callTool("unload", { name: SKILL_NAME });
        assert.equal(res.isError, undefined);
      },
      expectedTokens: 2,
      expectedParts: {
        shown: 2,
        instructions: 2,
        [`file:${FILE_ONE}`]: 2,
        [`file:${FILE_TWO}`]: 2,
      },
      expectedLoaded: false,
    },
  ];

  const controlSnapshots = [];
  for (const step of steps) {
    await step.run(control);
    const snapshot = await control.status();
    controlSnapshots.push(snapshot);
  }
  assert.deepEqual(await control.listTools(), expectedTools);

  // Restarted session: reopen after every step
  const restartedMemory = createMemoryBackend();
  let restarted = await openClient(
    restartedMemory.backend,
    restartedRoot,
    sessionId,
  );
  assert.deepEqual(await restarted.listTools(), expectedTools);

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    await step.run(restarted);
    const beforeReopen = await restarted.status();
    assert.deepEqual(
      beforeReopen,
      controlSnapshots[i],
      `status before reopen diverged at "${step.label}"`,
    );

    // Reopen server against the same session directory
    restarted = await openClient(
      restartedMemory.backend,
      restartedRoot,
      sessionId,
    );
    assert.deepEqual(
      await restarted.listTools(),
      expectedTools,
      `tool list changed after reopen at "${step.label}"`,
    );
    const afterReopen = await restarted.status();
    assert.deepEqual(
      afterReopen,
      controlSnapshots[i],
      `status after reopen diverged at "${step.label}"`,
    );

    const skillKey = `skill:${SKILL_NAME}`;
    assert.equal(afterReopen.data.contextPartsUnit, "characters");
    assert.deepEqual(
      afterReopen.data.contextParts[skillKey],
      step.expectedParts,
      `contextParts mismatch at "${step.label}"`,
    );
    assert.deepEqual(afterReopen.data.inContext[skillKey], {
      kind: "skill",
      name: SKILL_NAME,
      tokens: step.expectedTokens,
    });
    assert.equal(
      Object.hasOwn(afterReopen.data.loads, SKILL_NAME),
      step.expectedLoaded,
      `loaded state mismatch at "${step.label}"`,
    );

    if (step.expectedLoaded && i >= 1) {
      // Confirm skill remains readable after reopening without changing totals
      const checkRead = await restarted.callTool("read_skill", {
        name: SKILL_NAME,
      });
      assert.equal(checkRead.isError, undefined);
      assert.equal(checkRead.content[0].text, INSTRUCTIONS_TEXT);
      assert.deepEqual(await restarted.status(), controlSnapshots[i]);
    }
  }

  const afterUnload = await restarted.status();
  assert.deepEqual(afterUnload.data.loads, {});
  assert.equal(afterUnload.data.inContext[`skill:${SKILL_NAME}`].tokens, 2);

  // Reading the skill after unload is refused with no side effects
  const callsBeforeRefusal = restartedMemory.calls.length;
  const refused = await restarted.callTool("read_skill", { name: SKILL_NAME });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /not loaded/i);
  assert.equal(restartedMemory.calls.length, callsBeforeRefusal);
  assert.deepEqual(await restarted.status(), afterUnload);

  // A fresh session in the same root starts completely empty
  const fresh = await openClient(
    restartedMemory.backend,
    restartedRoot,
    "fresh-session",
  );
  assert.deepEqual(await fresh.listTools(), expectedTools);
  const freshStatus = await fresh.status();
  assert.deepEqual(freshStatus.data, { loads: {}, inContext: {} });

  const callsBeforeFreshRefusal = restartedMemory.calls.length;
  const freshRefused = await fresh.callTool("read_skill", { name: SKILL_NAME });
  assert.equal(freshRefused.isError, true);
  assert.match(freshRefused.content[0].text, /not loaded/i);
  assert.equal(restartedMemory.calls.length, callsBeforeFreshRefusal);
  assert.deepEqual(await fresh.status(), freshStatus);
});
