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

const baseTool = {
  kind: "tool",
  server: "base",
  name: "format_text",
  shown: "tool format_text(text): Formats text",
};

const pendingTool = {
  kind: "tool",
  server: "pending",
  name: "summarize",
  shown: "tool summarize(text): Summarizes text",
};

const pendingSkill = {
  kind: "skill",
  name: "pending-guide",
  shown: "skill pending-guide: Guide instructions",
};

const expectedNames = [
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

function makeScriptedBackend(pendingReplies) {
  const queue = [...pendingReplies];
  const calls = [];
  const statusSnapshots = [];
  return {
    calls,
    statusSnapshots,
    backend: {
      async search(args) {
        calls.push(["search", args]);
        throw new Error("search should not be called");
      },
      async load(name) {
        calls.push(["load", name]);
        if (name === "base-belt") {
          return {
            status: "loaded",
            items: [baseTool],
          };
        }
        if (name === "pending-belt") {
          const next = queue.shift();
          assert.ok(next, "unexpected extra retry for pending-belt");
          return next;
        }
        return {
          status: "refused",
          message: `Unexpected belt: ${name}`,
        };
      },
      async unload(items) {
        calls.push(["unload", items]);
        throw new Error("unload should not be called");
      },
      async runTool(server, name, args) {
        calls.push(["runTool", server, name, args]);
        return {
          content: [{ type: "text", text: `${server}/${name}` }],
        };
      },
      async readSkill(name, file) {
        calls.push(["readSkill", name, file]);
        return "Pending guide instructions.";
      },
      async status(state) {
        const names = Object.keys(state.loads).sort();
        statusSnapshots.push(names);
        return `Loaded: ${names.join(", ") || "nothing"}`;
      },
      async lookUpTool(args) {
        calls.push(["lookUpTool", args]);
        throw new Error("lookUpTool should not be called");
      },
      async runScript(args) {
        calls.push(["runScript", args]);
        throw new Error("runScript should not be called");
      },
    },
  };
}

let nextRequestId = 0;

async function send(server, method, params) {
  const id = `req-${++nextRequestId}`;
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

async function callTool(server, name, args = {}) {
  return send(server, "tools/call", { name, arguments: args });
}

function textOf(response) {
  return response.result.content[0].text;
}

function assertOkTool(response) {
  assert.equal(response.result.isError, undefined);
  return textOf(response);
}

function assertNotLoaded(response, target) {
  assert.equal(response.result.isError, true);
  assert.equal(textOf(response), `${target} is not loaded`);
}

function assertInitialize(response) {
  const { result } = response;
  assert.equal(result.capabilities.tools.listChanged, false);
  assert.equal(result.instructions, serverInstructions);
  assert.ok(result.instructions.length > 0);
  assert.ok([...result.instructions].length <= 250);
  assert.doesNotMatch(result.instructions, /[\r\n]/);
}

async function assertAdvertisedTools(server, expectedTools) {
  const response = await send(server, "tools/list");
  const { tools } = response.result;
  assert.equal(tools.length, 6);
  assert.deepEqual(
    tools.map((tool) => tool.name),
    expectedNames,
  );
  assert.deepEqual(tools, expectedTools);
  assert.deepEqual(
    tools.map((tool) => [tool.name, tool.annotations]),
    expectedAnnotations,
  );
}

test("waiting load across restart preserves base item and ignores waiting and refusal until retry succeeds", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "fixed-tools-pending-restart-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const sessionId = "pending-restart-session";
  const expectedTools = structuredClone(fixedTools(false));
  const ownLine = `Own tools: ${ownToolTokens(false)} tokens`;
  const synthetic = makeScriptedBackend([
    {
      status: "waiting",
      message: "Waiting for user approval.",
    },
    {
      status: "refused",
      message: "Approval was refused.",
    },
    {
      status: "loaded",
      items: [pendingTool, pendingSkill],
    },
  ]);

  const first = await createServer({
    backend: synthetic.backend,
    root,
    sessionId,
    codeMode: false,
  });

  assertInitialize(await send(first, "initialize", {}));
  await assertAdvertisedTools(first, expectedTools);

  // Establish a successful unrelated load.
  const baseLoad = JSON.parse(
    assertOkTool(await callTool(first, "load", { name: "base-belt" })),
  );
  assert.equal(baseLoad.status, "loaded");
  assert.deepEqual(
    baseLoad.items.map((item) => [item.kind, item.name]),
    [["tool", "base/format_text"]],
  );
  assert.equal(
    assertOkTool(
      await callTool(first, "run_tool", {
        name: "base/format_text",
        arguments: { text: "alpha" },
      }),
    ),
    "base/format_text",
  );
  assert.equal(
    assertOkTool(await callTool(first, "status")),
    `Loaded: base-belt\n${ownLine}`,
  );
  await assertAdvertisedTools(first, expectedTools);

  // Request a second belt that returns waiting.
  const waitingLoad = JSON.parse(
    assertOkTool(await callTool(first, "load", { name: "pending-belt" })),
  );
  assert.deepEqual(waitingLoad, {
    status: "waiting",
    message: "Waiting for user approval.",
  });
  assert.equal(
    assertOkTool(await callTool(first, "status")),
    `Loaded: base-belt\n${ownLine}`,
  );
  assertNotLoaded(
    await callTool(first, "run_tool", {
      name: "pending/summarize",
      arguments: { text: "beta" },
    }),
    "pending/summarize",
  );
  assertNotLoaded(
    await callTool(first, "read_skill", { name: "pending-guide" }),
    "pending-guide",
  );
  assert.equal(
    assertOkTool(
      await callTool(first, "run_tool", {
        name: "base/format_text",
        arguments: { text: "still-works" },
      }),
    ),
    "base/format_text",
  );
  await assertAdvertisedTools(first, expectedTools);

  // Reopen the session in a new server instance before retrying.
  const reopened = await createServer({
    backend: synthetic.backend,
    root,
    sessionId,
    codeMode: false,
  });

  assertInitialize(await send(reopened, "initialize", {}));
  await assertAdvertisedTools(reopened, expectedTools);
  assert.equal(
    assertOkTool(await callTool(reopened, "status")),
    `Loaded: base-belt\n${ownLine}`,
  );
  assertNotLoaded(
    await callTool(reopened, "run_tool", {
      name: "pending/summarize",
      arguments: { text: "after-reopen" },
    }),
    "pending/summarize",
  );
  assertNotLoaded(
    await callTool(reopened, "read_skill", { name: "pending-guide" }),
    "pending-guide",
  );
  assert.equal(
    assertOkTool(
      await callTool(reopened, "run_tool", {
        name: "base/format_text",
        arguments: { text: "after-reopen" },
      }),
    ),
    "base/format_text",
  );

  // Explicit retry 1: refusal adds no usable items and preserves base item.
  const refusedLoad = JSON.parse(
    assertOkTool(await callTool(reopened, "load", { name: "pending-belt" })),
  );
  assert.deepEqual(refusedLoad, {
    status: "refused",
    message: "Approval was refused.",
  });
  assert.equal(
    assertOkTool(await callTool(reopened, "status")),
    `Loaded: base-belt\n${ownLine}`,
  );
  assertNotLoaded(
    await callTool(reopened, "run_tool", {
      name: "pending/summarize",
      arguments: { text: "after-refusal" },
    }),
    "pending/summarize",
  );
  assertNotLoaded(
    await callTool(reopened, "read_skill", { name: "pending-guide" }),
    "pending-guide",
  );
  assert.equal(
    assertOkTool(
      await callTool(reopened, "run_tool", {
        name: "base/format_text",
        arguments: { text: "after-refusal" },
      }),
    ),
    "base/format_text",
  );
  await assertAdvertisedTools(reopened, expectedTools);

  // Explicit retry 2: success exposes exactly the returned members.
  const retriedLoad = JSON.parse(
    assertOkTool(await callTool(reopened, "load", { name: "pending-belt" })),
  );
  assert.equal(retriedLoad.status, "loaded");
  assert.deepEqual(
    retriedLoad.items.map((item) => [item.kind, item.name]),
    [
      ["tool", "pending/summarize"],
      ["skill", "pending-guide"],
    ],
  );
  assert.equal(
    assertOkTool(await callTool(reopened, "status")),
    `Loaded: base-belt, pending-belt\n${ownLine}`,
  );
  assert.equal(
    assertOkTool(
      await callTool(reopened, "run_tool", {
        name: "pending/summarize",
        arguments: { text: "gamma" },
      }),
    ),
    "pending/summarize",
  );
  assert.equal(
    assertOkTool(
      await callTool(reopened, "read_skill", { name: "pending-guide" }),
    ),
    "Pending guide instructions.",
  );
  assert.equal(
    assertOkTool(
      await callTool(reopened, "run_tool", {
        name: "base/format_text",
        arguments: { text: "final" },
      }),
    ),
    "base/format_text",
  );
  assertNotLoaded(
    await callTool(reopened, "run_tool", {
      name: "pending/extra",
      arguments: {},
    }),
    "pending/extra",
  );
  assertNotLoaded(
    await callTool(reopened, "read_skill", { name: "other-guide" }),
    "other-guide",
  );
  await assertAdvertisedTools(reopened, expectedTools);

  assert.deepEqual(synthetic.statusSnapshots, [
    ["base-belt"],
    ["base-belt"],
    ["base-belt"],
    ["base-belt"],
    ["base-belt", "pending-belt"],
  ]);
  assert.deepEqual(synthetic.calls, [
    ["load", "base-belt"],
    ["runTool", "base", "format_text", { text: "alpha" }],
    ["load", "pending-belt"],
    ["runTool", "base", "format_text", { text: "still-works" }],
    ["runTool", "base", "format_text", { text: "after-reopen" }],
    ["load", "pending-belt"],
    ["runTool", "base", "format_text", { text: "after-refusal" }],
    ["load", "pending-belt"],
    ["runTool", "pending", "summarize", { text: "gamma" }],
    ["readSkill", "pending-guide", undefined],
    ["runTool", "base", "format_text", { text: "final" }],
  ]);
});
