import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import {
  mapSearchToolArguments,
  startIndexedSearch,
} from "../packages/server/src/indexed-search-arguments.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";

const marked = (value, origin = "stated") => ({ value, origin });

const EXPECTED_TOOLS = [
  "search",
  "load",
  "unload",
  "run_tool",
  "read_skill",
  "status",
];

function memoryFile(initial) {
  let text = initial;
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
  };
}

function makeEntry(overrides) {
  return {
    id: overrides.id,
    name: overrides.name,
    kind: overrides.kind ?? marked("skill"),
    sources: overrides.sources ?? marked(["https://example.test"]),
    private: overrides.private ?? false,
    mayBeSaved: overrides.mayBeSaved ?? true,
    ...(overrides.description === undefined
      ? {}
      : { description: overrides.description }),
    ...(overrides.category === undefined
      ? {}
      : { category: overrides.category }),
    ...(overrides.tasks === undefined ? {} : { tasks: overrides.tasks }),
    ...(overrides.useCases === undefined
      ? {}
      : { useCases: overrides.useCases }),
    ...(overrides.sourceTags === undefined
      ? {}
      : { sourceTags: overrides.sourceTags }),
  };
}

async function createFixtureIndex() {
  const index = await openLocalIndex(memoryFile());
  await index.add("fixture", [
    makeEntry({
      id: "belt:pdf-suite",
      name: "PDF Suite",
      kind: marked("belt"),
      description: "Convert PDF files into text and extract tables.",
      sourceTags: ["pdf", "documents"],
    }),
    makeEntry({
      id: "skill:pdf-notes",
      name: "PDF Notes",
      kind: marked("skill"),
      category: marked("documents-and-files"),
      description: "Summarize PDF manuals for teams.",
      tasks: marked([{ verb: "convert", object: "PDF manuals to notes" }]),
      useCases: marked(["prepare release summaries from PDF manuals"]),
    }),
    makeEntry({
      id: "tool:pdf-render",
      name: "PDF Render Tool",
      kind: marked("tool"),
      category: marked("documents-and-files"),
      description: "Render PDF pages to PNG previews.",
      tasks: marked([{ verb: "render", object: "PDF pages" }]),
      useCases: marked(["preview PDF invoices before export"]),
    }),
    makeEntry({
      id: "belt:release-check",
      name: "Release Check Belt",
      kind: marked("belt"),
      category: marked("testing-and-quality"),
      description: "Run automated checks before shipping a site.",
      tasks: marked([{ verb: "check", object: "a website release" }]),
      useCases: marked(["verify links and accessibility"]),
    }),
    makeEntry({
      id: "tool:dep-audit",
      name: "Dependency Audit",
      kind: marked("tool"),
      category: marked("security"),
      description: "Scan packages for known vulnerabilities.",
      tasks: marked([{ verb: "scan", object: "dependencies" }]),
      useCases: marked(["check npm packages in CI"]),
    }),
    makeEntry({
      id: "skill:file-archive",
      name: "File Archive Helper",
      kind: marked("skill"),
      category: marked("documents-and-files"),
      description: "Archive old document folders cleanly.",
      tasks: marked([{ verb: "archive", object: "old files" }]),
      useCases: marked(["clean up workspace folders"]),
    }),
  ]);
  return index;
}

function directSearch(index, query) {
  const snapshot = index
    .all()
    .map((entry) => inferFields(structuredClone(entry)));
  return searchIndex(snapshot, query);
}

const loadedFixtureItems = [
  {
    kind: "tool",
    server: "fixture-server",
    name: "echo",
    shown: "tool echo(text): Echoes text back.",
  },
  {
    kind: "skill",
    name: "fixture-skill",
    shown: "skill fixture-skill: Synthetic helper instructions.",
  },
];

async function createHarness(t, index) {
  const rawRoot = await mkdtemp(
    path.join(os.tmpdir(), "ct-toolbelts-filter-only-"),
  );
  const root = await realpath(rawRoot);
  t.after(() => rm(root, { recursive: true, force: true }));

  const searchCalls = [];
  const loadCalls = [];
  const unloadCalls = [];
  const runToolCalls = [];
  const readSkillCalls = [];
  const statusLoads = [];

  const server = await createServer({
    root,
    sessionId: "filter-only-search",
    backend: {
      async search(args) {
        searchCalls.push(structuredClone(args));
        const session = startIndexedSearch(index, args);
        return JSON.stringify(session.result);
      },
      async load(name) {
        loadCalls.push(name);
        return { status: "loaded", items: loadedFixtureItems };
      },
      async unload(items) {
        unloadCalls.push(items);
      },
      async runTool(serverName, name, args) {
        runToolCalls.push({ serverName, name, args });
        return { content: [{ type: "text", text: "ok" }] };
      },
      async readSkill(name, file) {
        readSkillCalls.push({ name, file });
        return "fixture";
      },
      async status(state) {
        statusLoads.push(structuredClone(state.loads));
        return `Loaded keys: ${Object.keys(state.loads).join(", ") || "none"}`;
      },
    },
  });

  let nextId = 1;
  const send = (method, params) =>
    server.handle({
      jsonrpc: "2.0",
      id: nextId++,
      method,
      ...(params === undefined ? {} : { params }),
    });

  const listTools = async () => (await send("tools/list")).result.tools;
  const callTool = async (name, args) =>
    (await send("tools/call", { name, arguments: args })).result;

  return {
    listTools,
    callTool,
    searchCalls,
    loadCalls,
    unloadCalls,
    runToolCalls,
    readSkillCalls,
    statusLoads,
  };
}

function parseSearchResult(result) {
  assert.equal(result.isError, undefined, result.content?.[0]?.text);
  assert.equal(result.content.length, 1);
  assert.equal(result.content[0].type, "text");
  return JSON.parse(result.content[0].text);
}

test("wire schema requires query while mapSearchToolArguments accepts filters alone", async (t) => {
  const index = await createFixtureIndex();
  const harness = await createHarness(t, index);
  const tools = await harness.listTools();
  assert.deepEqual(
    tools.map((tool) => tool.name),
    EXPECTED_TOOLS,
  );

  const searchTool = tools.find((tool) => tool.name === "search");
  assert.ok(searchTool);
  assert.deepEqual(searchTool.inputSchema.required, ["query"]);
  assert.equal(searchTool.inputSchema.properties.query.type, "string");
  assert.equal(searchTool.inputSchema.additionalProperties, false);

  assert.deepEqual(
    mapSearchToolArguments({ category: "documents-and-files" }),
    { filters: { category: "documents-and-files" } },
  );
  assert.deepEqual(mapSearchToolArguments({ type: "tool" }), {
    filters: { kind: "tool" },
  });
  assert.deepEqual(mapSearchToolArguments({ task: "scan dependencies" }), {
    filters: { task: "scan dependencies" },
  });
  assert.deepEqual(mapSearchToolArguments({ use_case: "verify links" }), {
    filters: { useCase: "verify links" },
  });
  assert.deepEqual(
    mapSearchToolArguments({
      task: "convert pdf",
      use_case: "release summaries",
    }),
    { filters: { task: "convert pdf", useCase: "release summaries" } },
  );
});

test("empty query with each filter and combinations matches direct index queries and keeps session loads and tool list intact", async (t) => {
  const index = await createFixtureIndex();
  const harness = await createHarness(t, index);

  const loadResult = await harness.callTool("load", { name: "fixture-belt" });
  assert.equal(loadResult.isError, undefined);
  const toolsBefore = await harness.listTools();
  const statusBefore = await harness.callTool("status", {});
  const loadsBefore = structuredClone(harness.statusLoads.at(-1));
  assert.deepEqual(Object.keys(loadsBefore), ["fixture-belt"]);

  const cases = [
    {
      label: "category only",
      args: { query: "", category: "documents-and-files" },
      direct: { filters: { category: "documents-and-files" } },
    },
    {
      label: "type only",
      args: { query: "", type: "tool" },
      direct: { filters: { kind: "tool" } },
    },
    {
      label: "task only",
      args: { query: "", task: "convert pdf" },
      direct: { filters: { task: "convert pdf" } },
    },
    {
      label: "use_case only",
      args: { query: "", use_case: "verify links" },
      direct: { filters: { useCase: "verify links" } },
    },
    {
      label: "task and use_case together",
      args: {
        query: "",
        task: "convert pdf",
        use_case: "release summaries",
      },
      direct: {
        filters: { task: "convert pdf", useCase: "release summaries" },
      },
    },
    {
      label: "category and type together",
      args: {
        query: "",
        category: "documents-and-files",
        type: "skill",
      },
      direct: {
        filters: { category: "documents-and-files", kind: "skill" },
      },
    },
    {
      label: "all filters together",
      args: {
        query: "",
        category: "documents-and-files",
        type: "tool",
        task: "render pdf",
        use_case: "preview invoices",
      },
      direct: {
        filters: {
          category: "documents-and-files",
          kind: "tool",
          task: "render pdf",
          useCase: "preview invoices",
        },
      },
    },
    {
      label: "combination with no hits",
      args: {
        query: "",
        task: "render pdf",
        use_case: "verify links",
      },
      direct: {
        filters: { task: "render pdf", useCase: "verify links" },
      },
    },
    {
      label: "subsequent unfiltered text query",
      args: { query: "pdf" },
      direct: { text: "pdf" },
    },
  ];

  for (const testCase of cases) {
    const raw = await harness.callTool("search", testCase.args);
    const actual = parseSearchResult(raw);
    const expected = directSearch(index, testCase.direct);
    assert.deepEqual(actual, expected, testCase.label);
    if (testCase.label === "combination with no hits") {
      assert.equal(actual.total, 0);
      assert.deepEqual(actual.hits, []);
    }
    if (testCase.label === "task and use_case together") {
      assert.deepEqual(
        actual.hits.map((hit) => hit.id),
        ["skill:pdf-notes"],
      );
    }
    if (testCase.label === "subsequent unfiltered text query") {
      assert.ok(actual.total >= 3);
    }
  }

  const toolsAfter = await harness.listTools();
  const statusAfter = await harness.callTool("status", {});
  const loadsAfter = harness.statusLoads.at(-1);

  assert.deepEqual(toolsAfter, toolsBefore);
  assert.deepEqual(statusAfter, statusBefore);
  assert.deepEqual(loadsAfter, loadsBefore);
  assert.deepEqual(harness.loadCalls, ["fixture-belt"]);
  assert.deepEqual(harness.unloadCalls, []);
  assert.deepEqual(harness.runToolCalls, []);
  assert.deepEqual(harness.readSkillCalls, []);
});

test("omitted required query fails before backend and recovers with filter-only search", async (t) => {
  const index = await createFixtureIndex();
  const harness = await createHarness(t, index);

  const loadResult = await harness.callTool("load", { name: "fixture-belt" });
  assert.equal(loadResult.isError, undefined);
  const toolsBefore = await harness.listTools();
  const statusBefore = await harness.callTool("status", {});

  const omittedWithFilter = await harness.callTool("search", {
    category: "documents-and-files",
  });
  assert.equal(omittedWithFilter.isError, true);
  assert.match(
    omittedWithFilter.content[0].text,
    /Missing required argument: query/,
  );

  const omittedAll = await harness.callTool("search", {});
  assert.equal(omittedAll.isError, true);
  assert.match(omittedAll.content[0].text, /Missing required argument: query/);

  assert.equal(harness.searchCalls.length, 0);

  const recovered = await harness.callTool("search", {
    query: "",
    category: "security",
  });
  assert.deepEqual(
    parseSearchResult(recovered),
    directSearch(index, { filters: { category: "security" } }),
  );
  assert.equal(harness.searchCalls.length, 1);

  assert.deepEqual(await harness.listTools(), toolsBefore);
  assert.deepEqual(await harness.callTool("status", {}), statusBefore);
});

test("blank query without meaningful filters returns a useful error and recovers cleanly", async (t) => {
  const index = await createFixtureIndex();
  const harness = await createHarness(t, index);

  const loadResult = await harness.callTool("load", { name: "fixture-belt" });
  assert.equal(loadResult.isError, undefined);
  const toolsBefore = await harness.listTools();
  const statusBefore = await harness.callTool("status", {});

  for (const args of [
    { query: "" },
    { query: "   " },
    { query: "", task: "   ", use_case: "\t\n" },
  ]) {
    const result = await harness.callTool("search", args);
    assert.equal(result.isError, true);
    assert.match(
      result.content[0].text,
      /Search requires a non-blank query or at least one meaningful filter/,
    );
  }
  assert.equal(harness.searchCalls.length, 3);

  const recoveredFiltered = await harness.callTool("search", {
    query: "",
    task: "convert pdf",
    use_case: "release summaries",
  });
  assert.deepEqual(
    parseSearchResult(recoveredFiltered),
    directSearch(index, {
      filters: { task: "convert pdf", useCase: "release summaries" },
    }),
  );

  const recoveredText = await harness.callTool("search", {
    query: "archive",
  });
  assert.deepEqual(
    parseSearchResult(recoveredText),
    directSearch(index, { text: "archive" }),
  );

  assert.deepEqual(await harness.listTools(), toolsBefore);
  assert.deepEqual(await harness.callTool("status", {}), statusBefore);
  assert.deepEqual(harness.loadCalls, ["fixture-belt"]);
});
