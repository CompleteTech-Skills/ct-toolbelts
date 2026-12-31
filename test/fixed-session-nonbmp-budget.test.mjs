import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createServer } from "../packages/server/src/mcp-server.ts";
import { serverInstructions } from "../packages/server/src/search-guidance.ts";

const MAX_INSTRUCTIONS = 250;
const EXPECTED_TOOL_NAMES = [
  "search",
  "load",
  "unload",
  "run_tool",
  "read_skill",
  "status",
];

async function makeTempRoot(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "nonbmp-budget-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function makeBackend(catalog) {
  const calls = { load: [], status: [] };
  return {
    calls,
    value: {
      async search() {
        assert.fail("search must not be called");
      },
      async load(name, options) {
        calls.load.push({ name, cause: options?.cause });
        return catalog[name];
      },
      async unload() {
        assert.fail("unload must not be called");
      },
      async runTool() {
        assert.fail("run_tool must not be called");
      },
      async readSkill() {
        assert.fail("read_skill must not be called");
      },
      async status(state) {
        const snapshot = structuredClone(state.loads);
        calls.status.push(snapshot);
        return Object.entries(snapshot)
          .flatMap(([belt, items]) =>
            items.map((item) => `${belt}:${item.name}`),
          )
          .join("\n");
      },
    },
  };
}

function makeClient(server) {
  let id = 0;
  async function send(method, params) {
    const message = { jsonrpc: "2.0", id: ++id, method };
    if (params !== undefined) message.params = params;
    const response = await server.handle(message);
    assert.ok(response);
    assert.equal(response.id, id);
    return response.result;
  }
  return {
    initialize: () =>
      send("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "synthetic-test-client", version: "1" },
      }),
    listTools: () => send("tools/list").then((result) => result.tools),
    status: () => send("tools/call", { name: "status", arguments: {} }),
  };
}

function assertSafeInstructions(instructions) {
  assert.equal(typeof instructions, "string");
  assert.ok(instructions.length <= MAX_INSTRUCTIONS);
  assert.doesNotMatch(instructions, /[\r\n]/);
  assert.doesNotMatch(instructions, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  assert.doesNotMatch(instructions, /(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
}

test("default fixed session bounds Unicode pin instructions and preserves status recovery", async (t) => {
  const root = await makeTempRoot(t);
  const exactPrefix = `${serverInstructions} Already loaded: `;
  const exactName = "a".repeat(MAX_INSTRUCTIONS - exactPrefix.length - 1);
  const overName = `${exactName}b`;
  const sharedPrefix = "shared-".repeat(5);
  const unicodeNames = [
    `${"é".repeat(70)}-bmp`,
    `${"😀".repeat(45)}-astral`,
    `${"a".repeat(90)}😀-tail`,
  ];
  assert.equal([..."é"].length, 1);
  assert.equal("é".length, 1);
  assert.equal(Buffer.byteLength("é"), 2);
  assert.equal([..."😀"].length, 1);
  assert.equal("😀".length, 2);
  assert.equal(Buffer.byteLength("😀"), 4);

  const catalog = {
    exact: {
      status: "loaded",
      items: [{ kind: "skill", name: exactName, shown: exactName }],
    },
    over: {
      status: "loaded",
      items: [{ kind: "skill", name: overName, shown: overName }],
    },
    unicode: {
      status: "loaded",
      items: unicodeNames.map((name) => ({ kind: "skill", name, shown: name })),
    },
    common: {
      status: "loaded",
      items: ["x", "y"].map((last) => {
        const name = `${sharedPrefix}${last}`;
        return { kind: "skill", name, shown: name };
      }),
    },
  };
  const expectedStatusNames = [
    ...unicodeNames,
    `${sharedPrefix}x`,
    `${sharedPrefix}y`,
  ];
  const backend = makeBackend(catalog);
  const server = await createServer({
    backend: backend.value,
    root,
    sessionId: "nonbmp-default-session",
    pinned: { belts: ["unicode", "common"] },
  });
  const client = makeClient(server);

  const initialized = await client.initialize();
  assertSafeInstructions(initialized.instructions);
  assert.ok(initialized.instructions.startsWith(serverInstructions));
  assert.ok(!initialized.instructions.includes(overName));
  assert.ok(!initialized.instructions.includes("😀"));
  assert.ok(!initialized.instructions.includes(`${sharedPrefix}y`));
  assert.ok(initialized.instructions.includes("an item"));
  assert.ok(initialized.instructions.includes(`${sharedPrefix}x`));

  const firstTools = await client.listTools();
  assert.deepEqual(
    firstTools.map(({ name }) => name),
    EXPECTED_TOOL_NAMES,
  );
  assert.equal(firstTools.length, 6);

  const firstStatus = await client.status();
  assert.equal(firstStatus.isError, undefined);
  for (const name of expectedStatusNames) {
    assert.ok(
      firstStatus.content[0].text.includes(`:${name}`),
      `status must recover ${name}`,
    );
  }
  assert.deepEqual(Object.keys(backend.calls.status.at(-1)), [
    "unicode",
    "common",
  ]);

  const reopenedBackend = makeBackend(catalog);
  const reopenedServer = await createServer({
    backend: reopenedBackend.value,
    root,
    sessionId: "nonbmp-default-session",
  });
  const reopenedClient = makeClient(reopenedServer);
  const reopenedInit = await reopenedClient.initialize();
  assert.equal(reopenedInit.instructions, serverInstructions);
  assertSafeInstructions(reopenedInit.instructions);
  assert.deepEqual(await reopenedClient.listTools(), firstTools);
  const reopenedStatus = await reopenedClient.status();
  for (const name of expectedStatusNames) {
    assert.ok(
      reopenedStatus.content[0].text.includes(`:${name}`),
      `reopened status must recover ${name}`,
    );
  }
  assert.equal(reopenedBackend.calls.load.length, 0);

  const boundaryBackend = makeBackend({
    exact: catalog.exact,
    over: catalog.over,
  });
  const boundaryServer = await createServer({
    backend: boundaryBackend.value,
    root: await makeTempRoot(t),
    sessionId: "nonbmp-boundary-session",
    pinned: { belts: ["exact"] },
  });
  const boundaryInstructions = (await makeClient(boundaryServer).initialize())
    .instructions;
  assertSafeInstructions(boundaryInstructions);
  assert.equal(boundaryInstructions, `${exactPrefix}${exactName}.`);
  assert.equal(boundaryInstructions.length, MAX_INSTRUCTIONS);

  const overServer = await createServer({
    backend: boundaryBackend.value,
    root: await makeTempRoot(t),
    sessionId: "nonbmp-over-session",
    pinned: { belts: ["over"] },
  });
  const overInstructions = (await makeClient(overServer).initialize())
    .instructions;
  assertSafeInstructions(overInstructions);
  assert.equal(overInstructions, `${serverInstructions} Pinned items loaded.`);
  assert.ok(!overInstructions.includes(overName));
});
