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
import { serverInstructions } from "../packages/server/src/search-guidance.ts";

const BELT_PRIMARY = "alpha-belt";
const BELT_EXTRA = "beta-belt";

const loadedFixtures = {
  [BELT_PRIMARY]: [
    {
      kind: "tool",
      server: "alpha",
      name: "echo",
      shown: "tool alpha/echo(message): Echoes the supplied payload.",
    },
    {
      kind: "skill",
      name: "sample-skill",
      shown: "skill sample-skill: Synthetic offline instructions.",
    },
  ],
  [BELT_EXTRA]: [
    {
      kind: "skill",
      name: "extra-skill",
      shown: "skill extra-skill: Extra synthetic instructions.",
    },
  ],
};

function createRecordingBackend() {
  const operations = [];
  const backend = {
    async search(args) {
      operations.push(["search", structuredClone(args)]);
      return `results:${args.query}`;
    },
    async load(name) {
      operations.push(["load", name]);
      const items = loadedFixtures[name];
      if (!items) {
        return { status: "refused", message: `Unknown item: ${name}` };
      }
      return { status: "loaded", items: structuredClone(items) };
    },
    async unload(items) {
      operations.push([
        "unload",
        items.map((item) =>
          item.kind === "tool"
            ? `tool:${item.server}/${item.name}`
            : `skill:${item.name}`,
        ),
      ]);
    },
    async runTool(serverName, name, args) {
      operations.push(["runTool", serverName, name, structuredClone(args)]);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ server: serverName, name, args }),
          },
        ],
      };
    },
    async readSkill(name, file) {
      operations.push(["readSkill", name, file]);
      return file === undefined
        ? `Instructions for ${name}`
        : `File ${file} in ${name}`;
    },
    async status(state) {
      const loadNames = Object.keys(state.loads).sort();
      operations.push(["status", loadNames]);
      return `Loaded: ${loadNames.join(", ") || "none"}`;
    },
  };
  return { backend, operations };
}

async function createHarness(t, sessionId = "discovery-parity") {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "fixed-tools-discovery-parity-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const { backend, operations } = createRecordingBackend();
  const server = await createServer({
    backend,
    root,
    sessionId,
  });
  return { server, operations, root };
}

async function send(server, method, params) {
  const message = {
    jsonrpc: "2.0",
    id: 1,
    method,
    ...(params === undefined ? {} : { params }),
  };
  const response = await server.handle(message);
  assert.ok(response?.result, `expected result for ${method}`);
  return response.result;
}

async function callTool(server, name, args) {
  return send(server, "tools/call", {
    name,
    ...(args === undefined ? {} : { arguments: args }),
  });
}

function exampleValueForSchema(field, schema) {
  if (schema.type === "string") {
    if (schema.enum?.length) return schema.enum[0];
    if (field === "name") return BELT_PRIMARY;
    return `synthetic-${field}`;
  }
  if (schema.type === "object") {
    return {};
  }
  throw new Error(`Unsupported schema type for ${field}: ${schema.type}`);
}

function buildRequiredArgs(tool) {
  const properties = tool.inputSchema.properties ?? {};
  const required = tool.inputSchema.required ?? [];
  return Object.fromEntries(
    required.map((field) => [
      field,
      exampleValueForSchema(field, properties[field]),
    ]),
  );
}

function assertInstructions(instructions) {
  assert.equal(typeof instructions, "string");
  assert.ok(instructions.length > 0);
  assert.equal(instructions, serverInstructions);
  assert.doesNotMatch(instructions, /[\r\n]/);
  assert.ok(
    [...instructions].length <= 250,
    `instructions exceeded 250 characters: ${[...instructions].length}`,
  );
}

function assertCatalogCost(tools, instructions, statusText) {
  const expected = estimateItemSize(JSON.stringify({ tools, instructions }));
  assert.equal(expected, ownToolTokens(false));
  assert.match(statusText, new RegExp(`Own tools: ${expected} tokens$`));
  return expected;
}

test("advertised six fixed tools match backend operations, schemas, instructions, and catalog cost", async (t) => {
  const { server, operations } = await createHarness(t);

  const initialInit = await send(server, "initialize", {});
  assert.equal(initialInit.capabilities?.tools?.listChanged, false);
  assertInstructions(initialInit.instructions);

  const initialList = await send(server, "tools/list");
  const tools = initialList.tools;
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ["search", "load", "unload", "run_tool", "read_skill", "status"],
  );

  const expectedContracts = {
    search: {
      properties: ["category", "query", "task", "type", "use_case"],
      required: ["query"],
      readOnlyHint: true,
      destructiveHint: undefined,
    },
    load: {
      properties: ["name"],
      required: ["name"],
      readOnlyHint: undefined,
      destructiveHint: false,
    },
    unload: {
      properties: ["name"],
      required: [],
      readOnlyHint: undefined,
      destructiveHint: false,
    },
    run_tool: {
      properties: ["arguments", "name"],
      required: ["arguments", "name"],
      readOnlyHint: undefined,
      destructiveHint: undefined,
    },
    read_skill: {
      properties: ["file", "name"],
      required: ["name"],
      readOnlyHint: true,
      destructiveHint: undefined,
    },
    status: {
      properties: [],
      required: [],
      readOnlyHint: true,
      destructiveHint: undefined,
    },
  };

  for (const tool of tools) {
    const expected = expectedContracts[tool.name];
    assert.ok(expected, `unexpected tool advertised: ${tool.name}`);
    assert.equal(tool.inputSchema.type, "object");
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.deepEqual(
      Object.keys(tool.inputSchema.properties ?? {}).sort(),
      expected.properties,
      `${tool.name} property names`,
    );
    assert.deepEqual(
      [...(tool.inputSchema.required ?? [])].sort(),
      expected.required,
      `${tool.name} required list`,
    );
    assert.equal(
      tool.annotations?.readOnlyHint,
      expected.readOnlyHint,
      `${tool.name} readOnlyHint`,
    );
    assert.equal(
      tool.annotations?.destructiveHint,
      expected.destructiveHint,
      `${tool.name} destructiveHint`,
    );
  }

  const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));

  // Initial status cost agrees with estimator.
  const initialStatus = await callTool(
    server,
    "status",
    buildRequiredArgs(byName.status),
  );
  assert.equal(initialStatus.isError, undefined);
  assertCatalogCost(
    tools,
    initialInit.instructions,
    initialStatus.content[0].text,
  );
  assert.deepEqual(operations, [["status", []]]);
  operations.length = 0;

  // Refusals before any load have no backend side effects.
  const refusedTool = await callTool(server, "run_tool", {
    name: "alpha/echo",
    arguments: {},
  });
  assert.equal(refusedTool.isError, true);
  assert.match(refusedTool.content[0].text, /not loaded/);
  const refusedSkill = await callTool(server, "read_skill", {
    name: "sample-skill",
  });
  assert.equal(refusedSkill.isError, true);
  assert.match(refusedSkill.content[0].text, /not loaded/);
  assert.deepEqual(operations, []);

  // Drive client purely from tools/list required fields, omitting optional fields.
  const searchArgs = buildRequiredArgs(byName.search);
  const searchResult = await callTool(server, "search", searchArgs);
  assert.equal(searchResult.isError, undefined);
  assert.deepEqual(operations, [["search", searchArgs]]);
  operations.length = 0;

  const loadArgs = buildRequiredArgs(byName.load);
  const loadResult = await callTool(server, "load", loadArgs);
  assert.equal(loadResult.isError, undefined);
  assert.deepEqual(operations, [["load", BELT_PRIMARY]]);
  operations.length = 0;

  // Repeat discovery after load: unchanged catalog, instructions, and cost.
  const afterLoadInit = await send(server, "initialize", {});
  const afterLoadList = await send(server, "tools/list");
  assert.equal(afterLoadInit.capabilities?.tools?.listChanged, false);
  assertInstructions(afterLoadInit.instructions);
  assert.deepEqual(afterLoadList.tools, tools);

  // Read-only calls with required fields only (omitting optional file).
  const readSkillArgs = {
    ...buildRequiredArgs(byName.read_skill),
    name: "sample-skill",
  };
  const readSkillResult = await callTool(server, "read_skill", readSkillArgs);
  assert.equal(readSkillResult.isError, undefined);
  assert.deepEqual(operations, [["readSkill", "sample-skill", undefined]]);
  operations.length = 0;

  const runToolArgs = {
    ...buildRequiredArgs(byName.run_tool),
    name: "alpha/echo",
  };
  const runToolResult = await callTool(server, "run_tool", runToolArgs);
  assert.equal(runToolResult.isError, undefined);
  assert.deepEqual(operations, [["runTool", "alpha", "echo", {}]]);
  operations.length = 0;

  // Exercise optional skill file and named tool arguments.
  const readFileResult = await callTool(server, "read_skill", {
    name: "sample-skill",
    file: "references/checklist.md",
  });
  assert.equal(readFileResult.isError, undefined);
  assert.equal(
    readFileResult.content[0].text,
    "File references/checklist.md in sample-skill",
  );
  assert.deepEqual(operations, [
    ["readSkill", "sample-skill", "references/checklist.md"],
  ]);
  operations.length = 0;

  const namedToolArgs = { message: "hello", count: 3, nested: { ok: true } };
  const namedToolResult = await callTool(server, "run_tool", {
    name: "echo",
    arguments: namedToolArgs,
  });
  assert.equal(namedToolResult.isError, undefined);
  assert.deepEqual(operations, [["runTool", "alpha", "echo", namedToolArgs]]);
  operations.length = 0;

  // Exercise search with all advertised optional arguments.
  const fullSearchArgs = {
    query: "checklist",
    category: "testing-and-quality",
    type: "skill",
    task: "verify discovery parity",
    use_case: "offline contract check",
  };
  const fullSearchResult = await callTool(server, "search", fullSearchArgs);
  assert.equal(fullSearchResult.isError, undefined);
  assert.deepEqual(operations, [["search", fullSearchArgs]]);
  operations.length = 0;

  // Status after load still reports the exact catalog cost.
  const loadedStatus = await callTool(
    server,
    "status",
    buildRequiredArgs(byName.status),
  );
  assert.equal(loadedStatus.isError, undefined);
  assertCatalogCost(
    afterLoadList.tools,
    afterLoadInit.instructions,
    loadedStatus.content[0].text,
  );
  assert.deepEqual(operations, [["status", [BELT_PRIMARY]]]);
  operations.length = 0;

  // Named unload keeps other loaded items intact.
  await callTool(server, "load", { name: BELT_EXTRA });
  operations.length = 0;
  const partialUnload = await callTool(server, "unload", {
    name: BELT_PRIMARY,
  });
  assert.equal(partialUnload.isError, undefined);
  assert.deepEqual(operations, [
    ["unload", ["tool:alpha/echo", "skill:sample-skill"]],
  ]);
  operations.length = 0;

  // Repeat discovery after partial unload.
  const afterPartialUnloadInit = await send(server, "initialize", {});
  const afterPartialUnloadList = await send(server, "tools/list");
  assertInstructions(afterPartialUnloadInit.instructions);
  assert.deepEqual(afterPartialUnloadList.tools, tools);

  // Omitting optional name on unload clears everything remaining.
  const fullUnload = await callTool(
    server,
    "unload",
    buildRequiredArgs(byName.unload),
  );
  assert.equal(fullUnload.isError, undefined);
  assert.deepEqual(operations, [["unload", ["skill:extra-skill"]]]);
  operations.length = 0;

  // Repeat discovery after full unload: still identical and cost unchanged.
  const afterUnloadInit = await send(server, "initialize", {});
  const afterUnloadList = await send(server, "tools/list");
  assert.equal(afterUnloadInit.capabilities?.tools?.listChanged, false);
  assertInstructions(afterUnloadInit.instructions);
  assert.deepEqual(afterUnloadList.tools, tools);

  const finalStatus = await callTool(
    server,
    "status",
    buildRequiredArgs(byName.status),
  );
  assert.equal(finalStatus.isError, undefined);
  assertCatalogCost(
    afterUnloadList.tools,
    afterUnloadInit.instructions,
    finalStatus.content[0].text,
  );
  assert.deepEqual(operations, [["status", []]]);
});

test("schema boundary rejections produce no backend calls", async (t) => {
  const { server, operations } = await createHarness(
    t,
    "discovery-parity-boundary",
  );
  const { tools } = await send(server, "tools/list");

  for (const tool of tools) {
    for (const requiredField of tool.inputSchema.required ?? []) {
      const args = buildRequiredArgs(tool);
      delete args[requiredField];
      const result = await callTool(server, tool.name, args);
      assert.equal(
        result.isError,
        true,
        `${tool.name} missing ${requiredField}`,
      );
      assert.match(
        result.content[0].text,
        new RegExp(`Missing required argument: ${requiredField}`),
      );
    }

    const withExtra = { ...buildRequiredArgs(tool), unexpected: "x" };
    const extraResult = await callTool(server, tool.name, withExtra);
    assert.equal(extraResult.isError, true, `${tool.name} unexpected arg`);
    assert.match(extraResult.content[0].text, /Unknown argument: unexpected/);
  }

  assert.deepEqual(operations, []);
});
