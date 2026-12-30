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
import { serverInstructions } from "../packages/server/src/search-guidance.ts";

const sharedToolName = "inspect";
const expectedToolNames = [
  "search",
  "load",
  "unload",
  "run_tool",
  "read_skill",
  "status",
];
const expectedAnnotations = [
  ["search", { readOnlyHint: true }],
  ["load", { destructiveHint: false }],
  ["unload", { destructiveHint: false }],
  ["run_tool", undefined],
  ["read_skill", { readOnlyHint: true }],
  ["status", { readOnlyHint: true }],
];

const catalog = {
  alpha: [
    {
      kind: "tool",
      server: "alpha",
      name: sharedToolName,
      shown: "tool alpha/inspect(): Inspect with alpha",
    },
  ],
  beta: [
    {
      kind: "tool",
      server: "beta",
      name: sharedToolName,
      shown: "tool beta/inspect(): Inspect with beta",
    },
  ],
  gamma: [
    {
      kind: "tool",
      server: "gamma",
      name: sharedToolName,
      shown: "tool gamma/inspect(): Inspect with gamma",
    },
  ],
};

function makeRecordingBackend(label) {
  const runCalls = [];
  const loadCalls = [];
  const unloadCalls = [];
  const statusSnapshots = [];
  return {
    runCalls,
    loadCalls,
    unloadCalls,
    statusSnapshots,
    backend: {
      async search(args) {
        throw new Error(`${label}: unexpected search ${JSON.stringify(args)}`);
      },
      async load(name) {
        loadCalls.push(name);
        const items = catalog[name];
        if (!items) {
          return { status: "refused", message: `Unknown fixture: ${name}` };
        }
        return { status: "loaded", items: structuredClone(items) };
      },
      async unload(items) {
        unloadCalls.push(
          items.map((item) =>
            item.kind === "tool" ? `${item.server}/${item.name}` : item.name,
          ),
        );
      },
      async runTool(server, name, args) {
        runCalls.push({ server, name, args: structuredClone(args) });
        return {
          content: [
            {
              type: "text",
              text: `${label}:${server}/${name}:${args.tag}`,
            },
          ],
        };
      },
      async readSkill() {
        throw new Error(`${label}: unexpected readSkill`);
      },
      async status(state) {
        const loadedNames = Object.keys(state.loads).sort();
        statusSnapshots.push(loadedNames);
        return `Loaded: ${loadedNames.join(", ") || "nothing"}`;
      },
      // Present on the fake backend to verify codeMode: false still hides code tools.
      async lookUpTool() {
        throw new Error(`${label}: unexpected lookUpTool`);
      },
      async runScript() {
        throw new Error(`${label}: unexpected runScript`);
      },
    },
  };
}

let nextId = 0;

async function send(server, method, params) {
  const id = `req-${++nextId}`;
  const message =
    params === undefined
      ? { jsonrpc: "2.0", id, method }
      : { jsonrpc: "2.0", id, method, params };
  const response = await server.handle(message);
  assert.ok(response);
  assert.equal(response.jsonrpc, "2.0");
  assert.equal(response.id, id);
  assert.equal(response.error, undefined);
  return response;
}

const callTool = (server, name, args = {}) =>
  send(server, "tools/call", { name, arguments: args });

const textOf = (response) => response.result.content[0].text;

function assertInitialize(response) {
  const { result } = response;
  assert.equal(result.capabilities.tools.listChanged, false);
  assert.equal(result.instructions, serverInstructions);
  assert.ok(result.instructions.length > 0);
  assert.ok([...result.instructions].length <= 250);
  assert.doesNotMatch(result.instructions, /[\r\n]/);
}

async function assertDefaultTools(server, expectedTools) {
  const response = await send(server, "tools/list");
  const { tools } = response.result;
  assert.equal(tools.length, 6);
  assert.deepEqual(
    tools.map((tool) => tool.name),
    expectedToolNames,
  );
  assert.deepEqual(tools, expectedTools);
  assert.deepEqual(
    tools.map((tool) => [tool.name, tool.annotations]),
    expectedAnnotations,
  );
}

async function assertStatus(server, expectedLoads, ownLine) {
  const response = await callTool(server, "status");
  assert.equal(response.result.isError, undefined);
  const label = expectedLoads.length ? expectedLoads.join(", ") : "nothing";
  assert.equal(textOf(response), `Loaded: ${label}\n${ownLine}`);
}

async function loadBelt(server, name, expectedTools) {
  const response = await callTool(server, "load", { name });
  assert.equal(response.result.isError, undefined);
  const payload = JSON.parse(textOf(response));
  assert.equal(payload.status, "loaded");
  await assertDefaultTools(server, expectedTools);
}

async function unloadBelt(server, name, expectedTools) {
  const response = await callTool(server, "unload", { name });
  assert.equal(response.result.isError, undefined);
  const payload = JSON.parse(textOf(response));
  assert.equal(payload.unloaded, name);
  await assertDefaultTools(server, expectedTools);
}

async function runAndExpect({
  server,
  label,
  requested,
  expectedServer,
  tag,
  recorder,
}) {
  const before = recorder.runCalls.length;
  const response = await callTool(server, "run_tool", {
    name: requested,
    arguments: { tag },
  });
  assert.equal(response.result.isError, undefined);
  assert.equal(
    textOf(response),
    `${label}:${expectedServer}/${sharedToolName}:${tag}`,
  );
  assert.equal(recorder.runCalls.length, before + 1);
  assert.deepEqual(recorder.runCalls.at(-1), {
    server: expectedServer,
    name: sharedToolName,
    args: { tag },
  });
}

async function expectAmbiguous({ server, requested, candidates, recorder }) {
  const before = recorder.runCalls.length;
  const response = await callTool(server, "run_tool", {
    name: requested,
    arguments: { tag: "should-not-dispatch" },
  });
  assert.equal(response.result.isError, true);
  const message = textOf(response);
  assert.match(message, new RegExp(`${requested} is ambiguous`));
  assert.match(message, /loaded tool candidates:/);
  for (const candidate of candidates) {
    assert.ok(
      message.includes(candidate),
      `expected "${message}" to include candidate "${candidate}"`,
    );
  }
  assert.equal(recorder.runCalls.length, before);
}

async function expectNotLoaded({ server, requested, recorder }) {
  const before = recorder.runCalls.length;
  const response = await callTool(server, "run_tool", {
    name: requested,
    arguments: { tag: "should-not-dispatch" },
  });
  assert.equal(response.result.isError, true);
  assert.equal(textOf(response), `${requested} is not loaded`);
  assert.equal(recorder.runCalls.length, before);
}

test("crossed session aliases diverge across load, reopen, and unload without leaking", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "fixed-tools-crossed-aliases-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const expectedTools = structuredClone(fixedTools(false));
  const ownLine = `Own tools: ${ownToolTokens(false)} tokens`;

  const openPair = async (sessionARecorder, sessionBRecorder) => {
    const serverA = await createServer({
      backend: sessionARecorder.backend,
      root,
      sessionId: "session-a",
      codeMode: false,
    });
    const serverB = await createServer({
      backend: sessionBRecorder.backend,
      root,
      sessionId: "session-b",
      codeMode: false,
    });
    assertInitialize(await send(serverA, "initialize", {}));
    assertInitialize(await send(serverB, "initialize", {}));
    await assertDefaultTools(serverA, expectedTools);
    await assertDefaultTools(serverB, expectedTools);
    return { serverA, serverB };
  };

  const recA1 = makeRecordingBackend("A");
  const recB1 = makeRecordingBackend("B");
  const { serverA, serverB } = await openPair(recA1, recB1);

  await t.test("each session starts with its own single provider", async () => {
    await loadBelt(serverA, "alpha", expectedTools);
    await loadBelt(serverB, "beta", expectedTools);

    await assertStatus(serverA, ["alpha"], ownLine);
    await assertStatus(serverB, ["beta"], ownLine);

    await runAndExpect({
      server: serverA,
      label: "A",
      requested: sharedToolName,
      expectedServer: "alpha",
      tag: "a-single",
      recorder: recA1,
    });
    await expectNotLoaded({
      server: serverA,
      requested: "beta/inspect",
      recorder: recA1,
    });

    await runAndExpect({
      server: serverB,
      label: "B",
      requested: sharedToolName,
      expectedServer: "beta",
      tag: "b-single",
      recorder: recB1,
    });
    await expectNotLoaded({
      server: serverB,
      requested: "alpha/inspect",
      recorder: recB1,
    });

    await assertDefaultTools(serverA, expectedTools);
    await assertDefaultTools(serverB, expectedTools);
  });

  await t.test(
    "adding a second provider makes only session A ambiguous",
    async () => {
      await loadBelt(serverA, "beta", expectedTools);

      await assertStatus(serverA, ["alpha", "beta"], ownLine);
      await assertStatus(serverB, ["beta"], ownLine);

      await expectAmbiguous({
        server: serverA,
        requested: sharedToolName,
        candidates: ["alpha/inspect", "beta/inspect"],
        recorder: recA1,
      });
      await runAndExpect({
        server: serverA,
        label: "A",
        requested: "alpha/inspect",
        expectedServer: "alpha",
        tag: "a-qualified-alpha",
        recorder: recA1,
      });
      await runAndExpect({
        server: serverA,
        label: "A",
        requested: "beta/inspect",
        expectedServer: "beta",
        tag: "a-qualified-beta",
        recorder: recA1,
      });

      await runAndExpect({
        server: serverB,
        label: "B",
        requested: sharedToolName,
        expectedServer: "beta",
        tag: "b-still-unambiguous",
        recorder: recB1,
      });
      await expectNotLoaded({
        server: serverB,
        requested: "alpha/inspect",
        recorder: recB1,
      });

      await assertDefaultTools(serverA, expectedTools);
      await assertDefaultTools(serverB, expectedTools);
    },
  );

  const recA2 = makeRecordingBackend("A2");
  const recB2 = makeRecordingBackend("B2");
  const reopened1 = await openPair(recA2, recB2);

  await t.test(
    "reopening both handles preserves membership and ambiguity",
    async () => {
      await assertStatus(reopened1.serverA, ["alpha", "beta"], ownLine);
      await assertStatus(reopened1.serverB, ["beta"], ownLine);

      await expectAmbiguous({
        server: reopened1.serverA,
        requested: sharedToolName,
        candidates: ["alpha/inspect", "beta/inspect"],
        recorder: recA2,
      });
      await runAndExpect({
        server: reopened1.serverA,
        label: "A2",
        requested: "alpha/inspect",
        expectedServer: "alpha",
        tag: "a2-qualified-alpha",
        recorder: recA2,
      });
      await runAndExpect({
        server: reopened1.serverA,
        label: "A2",
        requested: "beta/inspect",
        expectedServer: "beta",
        tag: "a2-qualified-beta",
        recorder: recA2,
      });

      await runAndExpect({
        server: reopened1.serverB,
        label: "B2",
        requested: sharedToolName,
        expectedServer: "beta",
        tag: "b2-after-reopen",
        recorder: recB2,
      });
      await expectNotLoaded({
        server: reopened1.serverB,
        requested: "alpha/inspect",
        recorder: recB2,
      });

      await assertDefaultTools(reopened1.serverA, expectedTools);
      await assertDefaultTools(reopened1.serverB, expectedTools);
    },
  );

  await t.test(
    "unloading one owner restores the short name in A without changing B",
    async () => {
      await unloadBelt(reopened1.serverA, "alpha", expectedTools);

      await assertStatus(reopened1.serverA, ["beta"], ownLine);
      await assertStatus(reopened1.serverB, ["beta"], ownLine);

      await runAndExpect({
        server: reopened1.serverA,
        label: "A2",
        requested: sharedToolName,
        expectedServer: "beta",
        tag: "a2-survivor-beta",
        recorder: recA2,
      });
      await expectNotLoaded({
        server: reopened1.serverA,
        requested: "alpha/inspect",
        recorder: recA2,
      });

      await runAndExpect({
        server: reopened1.serverB,
        label: "B2",
        requested: sharedToolName,
        expectedServer: "beta",
        tag: "b2-unaffected",
        recorder: recB2,
      });

      await assertDefaultTools(reopened1.serverA, expectedTools);
      await assertDefaultTools(reopened1.serverB, expectedTools);
    },
  );

  await t.test(
    "introducing ambiguity later in B leaves A unambiguous across reopen and unload",
    async () => {
      await loadBelt(reopened1.serverB, "gamma", expectedTools);

      await assertStatus(reopened1.serverA, ["beta"], ownLine);
      await assertStatus(reopened1.serverB, ["beta", "gamma"], ownLine);

      await runAndExpect({
        server: reopened1.serverA,
        label: "A2",
        requested: sharedToolName,
        expectedServer: "beta",
        tag: "a2-stays-clear",
        recorder: recA2,
      });
      await expectAmbiguous({
        server: reopened1.serverB,
        requested: sharedToolName,
        candidates: ["beta/inspect", "gamma/inspect"],
        recorder: recB2,
      });

      const recA3 = makeRecordingBackend("A3");
      const recB3 = makeRecordingBackend("B3");
      const reopened2 = await openPair(recA3, recB3);

      await assertStatus(reopened2.serverA, ["beta"], ownLine);
      await assertStatus(reopened2.serverB, ["beta", "gamma"], ownLine);

      await runAndExpect({
        server: reopened2.serverA,
        label: "A3",
        requested: sharedToolName,
        expectedServer: "beta",
        tag: "a3-reopen-clear",
        recorder: recA3,
      });
      await expectAmbiguous({
        server: reopened2.serverB,
        requested: sharedToolName,
        candidates: ["beta/inspect", "gamma/inspect"],
        recorder: recB3,
      });
      await runAndExpect({
        server: reopened2.serverB,
        label: "B3",
        requested: "gamma/inspect",
        expectedServer: "gamma",
        tag: "b3-qualified-gamma",
        recorder: recB3,
      });

      await unloadBelt(reopened2.serverB, "beta", expectedTools);
      await assertStatus(reopened2.serverA, ["beta"], ownLine);
      await assertStatus(reopened2.serverB, ["gamma"], ownLine);

      await runAndExpect({
        server: reopened2.serverA,
        label: "A3",
        requested: sharedToolName,
        expectedServer: "beta",
        tag: "a3-still-beta",
        recorder: recA3,
      });
      await runAndExpect({
        server: reopened2.serverB,
        label: "B3",
        requested: sharedToolName,
        expectedServer: "gamma",
        tag: "b3-survivor-gamma",
        recorder: recB3,
      });
      await expectNotLoaded({
        server: reopened2.serverB,
        requested: "beta/inspect",
        recorder: recB3,
      });

      await unloadBelt(reopened2.serverA, "beta", expectedTools);
      await unloadBelt(reopened2.serverB, "gamma", expectedTools);
      await assertStatus(reopened2.serverA, [], ownLine);
      await assertStatus(reopened2.serverB, [], ownLine);
      await expectNotLoaded({
        server: reopened2.serverA,
        requested: sharedToolName,
        recorder: recA3,
      });
      await expectNotLoaded({
        server: reopened2.serverB,
        requested: sharedToolName,
        recorder: recB3,
      });
      await assertDefaultTools(reopened2.serverA, expectedTools);
      await assertDefaultTools(reopened2.serverB, expectedTools);

      assert.deepEqual(recA3.statusSnapshots, [["beta"], ["beta"], []]);
      assert.deepEqual(recB3.statusSnapshots, [
        ["beta", "gamma"],
        ["gamma"],
        [],
      ]);
      assert.deepEqual(
        recA3.runCalls.map(({ server, args }) => [server, args.tag]),
        [
          ["beta", "a3-reopen-clear"],
          ["beta", "a3-still-beta"],
        ],
      );
      assert.deepEqual(
        recB3.runCalls.map(({ server, args }) => [server, args.tag]),
        [
          ["gamma", "b3-qualified-gamma"],
          ["gamma", "b3-survivor-gamma"],
        ],
      );
    },
  );

  assert.deepEqual(recA1.statusSnapshots, [["alpha"], ["alpha", "beta"]]);
  assert.deepEqual(recB1.statusSnapshots, [["beta"], ["beta"]]);
  assert.deepEqual(recA2.statusSnapshots, [
    ["alpha", "beta"],
    ["beta"],
    ["beta"],
  ]);
  assert.deepEqual(recB2.statusSnapshots, [
    ["beta"],
    ["beta"],
    ["beta", "gamma"],
  ]);

  assert.deepEqual(
    recA1.runCalls.map(({ server, args }) => [server, args.tag]),
    [
      ["alpha", "a-single"],
      ["alpha", "a-qualified-alpha"],
      ["beta", "a-qualified-beta"],
    ],
  );
  assert.deepEqual(
    recB1.runCalls.map(({ server, args }) => [server, args.tag]),
    [
      ["beta", "b-single"],
      ["beta", "b-still-unambiguous"],
    ],
  );
  assert.deepEqual(
    recA2.runCalls.map(({ server, args }) => [server, args.tag]),
    [
      ["alpha", "a2-qualified-alpha"],
      ["beta", "a2-qualified-beta"],
      ["beta", "a2-survivor-beta"],
      ["beta", "a2-stays-clear"],
    ],
  );
  assert.deepEqual(
    recB2.runCalls.map(({ server, args }) => [server, args.tag]),
    [
      ["beta", "b2-after-reopen"],
      ["beta", "b2-unaffected"],
    ],
  );
  assert.deepEqual(recA2.unloadCalls, [["alpha/inspect"]]);
  assert.deepEqual(recB2.unloadCalls, []);
});
