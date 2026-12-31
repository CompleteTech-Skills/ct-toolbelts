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

const loadedTool = {
  kind: "tool",
  server: "choice-server",
  name: "run",
  shown: "tool run(text): Runs the chosen operation",
};

const expectedNames = [
  "search",
  "load",
  "unload",
  "run_tool",
  "read_skill",
  "status",
];

function makeBackend() {
  const searches = [];
  const loads = [];
  const statusSnapshots = [];
  let firstLoad = true;
  const choices = {
    alpha: { name: "alpha/perform", label: "Shared display name" },
    beta: { name: "beta/perform", label: "Shared display name" },
    gamma: { name: "gamma/perform", label: "Shared display name" },
  };

  return {
    searches,
    loads,
    statusSnapshots,
    backend: {
      async search(args) {
        searches.push(structuredClone(args));
        const order =
          args.query === "narrow"
            ? ["gamma", "alpha"]
            : ["alpha", "beta", "gamma"];
        return JSON.stringify(order.map((key) => choices[key]));
      },
      async load(name) {
        loads.push(name);
        if (name !== choices.alpha.name)
          return { status: "refused", message: `Unexpected choice: ${name}` };
        if (firstLoad) {
          firstLoad = false;
          return { status: "waiting", message: "Waiting for approval." };
        }
        return { status: "loaded", items: [loadedTool] };
      },
      async unload() {
        assert.fail("unload should not be called");
      },
      async runTool(server, name, args) {
        return {
          content: [{ type: "text", text: `${server}/${name}:${args.text}` }],
        };
      },
      async readSkill() {
        assert.fail("read_skill should not be called");
      },
      async status(state) {
        const names = Object.keys(state.loads).sort();
        statusSnapshots.push(names);
        return `Loaded: ${names.join(", ") || "nothing"}`;
      },
    },
  };
}

let nextRequestId = 0;

async function send(server, method, params) {
  const id = `search-load-${++nextRequestId}`;
  const response = await server.handle({
    jsonrpc: "2.0",
    id,
    method,
    ...(params === undefined ? {} : { params }),
  });
  assert.equal(response.id, id);
  assert.equal(response.error, undefined);
  return response;
}

async function callTool(server, name, args = {}) {
  const response = await send(server, "tools/call", {
    name,
    arguments: args,
  });
  assert.equal(response.result.isError, undefined);
  return response.result.content[0].text;
}

async function assertFixedCatalogue(server, expected) {
  const { result } = await send(server, "tools/list");
  assert.deepEqual(result.tools, expected);
  assert.deepEqual(
    result.tools.map((tool) => tool.name),
    expectedNames,
  );
}

test("a search during a waiting load cannot change the selected callable identity", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "fixed-search-during-load-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const sessionId = "fixed-search-during-load-session";
  const expectedTools = structuredClone(fixedTools(false));
  const ownLine = `Own tools: ${ownToolTokens(false)} tokens`;
  const scripted = makeBackend();
  const first = await createServer({
    backend: scripted.backend,
    root,
    sessionId,
    codeMode: false,
  });

  await assertFixedCatalogue(first, expectedTools);
  const initial = JSON.parse(
    await callTool(first, "search", { query: "wide" }),
  );
  assert.deepEqual(
    initial.map(({ name, label }) => [name, label]),
    [
      ["alpha/perform", "Shared display name"],
      ["beta/perform", "Shared display name"],
      ["gamma/perform", "Shared display name"],
    ],
  );

  assert.deepEqual(
    JSON.parse(await callTool(first, "load", { name: "alpha/perform" })),
    { status: "waiting", message: "Waiting for approval." },
  );
  assert.equal(await callTool(first, "status"), `Loaded: nothing\n${ownLine}`);
  await assertFixedCatalogue(first, expectedTools);

  const narrowed = JSON.parse(
    await callTool(first, "search", {
      query: "narrow",
      type: "tool",
      category: "synthetic",
    }),
  );
  assert.deepEqual(
    narrowed.map(({ name, label }) => [name, label]),
    [
      ["gamma/perform", "Shared display name"],
      ["alpha/perform", "Shared display name"],
    ],
  );
  assert.equal(await callTool(first, "status"), `Loaded: nothing\n${ownLine}`);
  await assertFixedCatalogue(first, expectedTools);

  const reopened = await createServer({
    backend: scripted.backend,
    root,
    sessionId,
    codeMode: false,
  });
  await assertFixedCatalogue(reopened, expectedTools);
  assert.equal(
    await callTool(reopened, "status"),
    `Loaded: nothing\n${ownLine}`,
  );

  const loaded = JSON.parse(
    await callTool(reopened, "load", { name: "alpha/perform" }),
  );
  assert.equal(loaded.status, "loaded");
  assert.deepEqual(
    loaded.items.map((item) => [item.kind, item.name]),
    [["tool", "choice-server/run"]],
  );
  assert.equal(
    await callTool(reopened, "status"),
    `Loaded: alpha/perform\n${ownLine}`,
  );
  assert.equal(
    await callTool(reopened, "run_tool", {
      name: "choice-server/run",
      arguments: { text: "verified" },
    }),
    "choice-server/run:verified",
  );
  await assertFixedCatalogue(reopened, expectedTools);

  assert.deepEqual(scripted.searches, [
    { query: "wide" },
    { query: "narrow", type: "tool", category: "synthetic" },
  ]);
  assert.deepEqual(scripted.loads, ["alpha/perform", "alpha/perform"]);
  assert.deepEqual(scripted.statusSnapshots, [[], [], [], ["alpha/perform"]]);
});
