import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import test from "node:test";
import {
  createServer,
  fixedTools,
  ownToolTokens,
  serve,
} from "../packages/server/src/mcp-server.ts";
import { serverInstructions } from "../packages/server/src/search-guidance.ts";

const EXPECTED_NAMES = [
  "search",
  "load",
  "unload",
  "run_tool",
  "read_skill",
  "status",
];

const SEARCH_CASES = [
  {
    query: "empty",
    response: "",
    forbiddenTokens: [],
  },
  {
    query: "partial",
    response:
      "PARTIAL_RESULT_ID-01\nBelt: cafe\u0301-helper (partial: 1 of 3 items shown)\r\n...",
    forbiddenTokens: ["PARTIAL_RESULT_ID-01", "cafe\u0301-helper", "1 of 3"],
  },
  {
    query: "multilingual",
    response: [
      "LOCALE_SEARCH_ID-02",
      "Combining: Cafe\u0301 na\u0308ve re\u0301sume\u0301",
      "Non-Latin: \u9053\u5177\u30d9\u30eb\u30c8 | \u0418\u043d\u0441\u0442\u0440\u0443\u043c\u0435\u043d\u0442 | \u0623\u062f\u0627\u0629 \u0627\u0644\u0628\u062d\u062b | \u0395\u03c1\u03b3\u03b1\u03bb\u03b5\u03af\u03bf | \ub3c4\uad6c",
      "CRLF-line\r\nEmoji: \ud83e\uddf0\ud83d\udd0d\u2705",
    ].join("\n"),
    forbiddenTokens: [
      "LOCALE_SEARCH_ID-02",
      "Cafe\u0301",
      "na\u0308ve",
      "re\u0301sume\u0301",
      "\u9053\u5177\u30d9\u30eb\u30c8",
      "\u0418\u043d\u0441\u0442\u0440\u0443\u043c\u0435\u043d\u0442",
      "\u0623\u062f\u0627\u0629 \u0627\u0644\u0628\u062d\u062b",
      "\u0395\u03c1\u03b3\u03b1\u03bb\u03b5\u03af\u03bf",
      "\ub3c4\uad6c",
      "CRLF-line",
      "\ud83e\uddf0",
      "\ud83d\udd0d",
      "\u2705",
    ],
  },
];

const STATUS_RESPONSES = [
  [
    "STATUS_LOCALE_ID-03",
    "Loaded: \u30d7\u30ed\u30d5\u30a1\u30a4\u30eb (e\u0301tude)\r\nNote: \ud83d\udcc4 ready",
  ].join("\n"),
  [
    "STATUS_LOCALE_ID-04",
    "Loaded: \u043f\u0440\u043e\u0432\u0435\u0440\u043a\u0430 | \u0641\u062d\u0635 | \uac80\uc0ac",
    "Combining: a\u0300o\u0308u\u0302\nEmoji: \ud83c\udf10\u2728",
  ].join("\n"),
];

const ALL_FORBIDDEN_SNIPPETS = [
  ...SEARCH_CASES.flatMap((entry) => entry.forbiddenTokens),
  "STATUS_LOCALE_ID-03",
  "STATUS_LOCALE_ID-04",
  "\u30d7\u30ed\u30d5\u30a1\u30a4\u30eb",
  "e\u0301tude",
  "\ud83d\udcc4",
  "\u043f\u0440\u043e\u0432\u0435\u0440\u043a\u0430",
  "\u0641\u062d\u0635",
  "\uac80\uc0ac",
  "a\u0300o\u0308u\u0302",
  "\ud83c\udf10",
  "\u2728",
];

function createMemoryOutput() {
  let buffer = "";
  const stream = new Writable({
    decodeStrings: false,
    write(chunk, _encoding, callback) {
      buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      callback();
    },
  });
  return {
    stream,
    raw: () => buffer,
    messages: () =>
      buffer
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line)),
  };
}

function makeLocaleBackend() {
  const searchQueries = [];
  let statusIndex = 0;
  return {
    searchQueries,
    backend: {
      async search(args) {
        searchQueries.push(args.query);
        const match = SEARCH_CASES.find((entry) => entry.query === args.query);
        if (!match) {
          throw new Error(`Unexpected search query: ${String(args.query)}`);
        }
        return match.response;
      },
      async load() {
        return { status: "refused", message: "No load in locale test." };
      },
      async runTool() {
        return { content: [] };
      },
      async readSkill() {
        return "";
      },
      async status() {
        const text = STATUS_RESPONSES[statusIndex];
        statusIndex += 1;
        return text ?? "";
      },
    },
  };
}

function assertFixedCatalogAndNoLeak(tools, expectedTools) {
  assert.equal(tools.length, 6);
  assert.deepEqual(
    tools.map((tool) => tool.name),
    EXPECTED_NAMES,
  );
  assert.deepEqual(tools, expectedTools);

  const serialized = JSON.stringify(tools);
  for (const snippet of ALL_FORBIDDEN_SNIPPETS) {
    assert.equal(
      serialized.includes(snippet),
      false,
      `Tool catalog must not contain result text: ${snippet}`,
    );
  }
}

function assertInstructionsAndNoLeak(instructions) {
  assert.equal(instructions, serverInstructions);
  assert.equal(typeof instructions, "string");
  assert.ok(instructions.length > 0);
  assert.ok(instructions.length <= 250);
  assert.ok([...instructions].length <= 250);
  assert.doesNotMatch(instructions, /[\r\n]/);

  for (const snippet of ALL_FORBIDDEN_SNIPPETS) {
    assert.equal(
      instructions.includes(snippet),
      false,
      `Server instructions must not contain result text: ${snippet}`,
    );
  }
}

test("fixed catalog and instructions stay stable across multilingual search and status responses", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "fixed-catalog-locales-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const expectedTools = structuredClone(fixedTools(false));
  const expectedTokens = ownToolTokens(false);
  const { backend, searchQueries } = makeLocaleBackend();

  const server = await createServer({
    backend,
    root,
    sessionId: "locale-stability",
    codeMode: false,
  });

  const requests = [
    { jsonrpc: "2.0", id: "init-before", method: "initialize", params: {} },
    { jsonrpc: "2.0", id: "list-before", method: "tools/list" },
    {
      jsonrpc: "2.0",
      id: "search-empty",
      method: "tools/call",
      params: { name: "search", arguments: { query: "empty" } },
    },
    {
      jsonrpc: "2.0",
      id: "search-partial",
      method: "tools/call",
      params: { name: "search", arguments: { query: "partial" } },
    },
    {
      jsonrpc: "2.0",
      id: "list-after-partial",
      method: "tools/list",
    },
    {
      jsonrpc: "2.0",
      id: "search-multilingual",
      method: "tools/call",
      params: { name: "search", arguments: { query: "multilingual" } },
    },
    {
      jsonrpc: "2.0",
      id: "status-1",
      method: "tools/call",
      params: { name: "status", arguments: {} },
    },
    {
      jsonrpc: "2.0",
      id: "status-2",
      method: "tools/call",
      params: { name: "status", arguments: {} },
    },
    {
      jsonrpc: "2.0",
      id: "list-after-all",
      method: "tools/list",
    },
    { jsonrpc: "2.0", id: "init-after", method: "initialize", params: {} },
  ];

  const payload = requests.map((msg) => `${JSON.stringify(msg)}\n`).join("");
  const input = Readable.from([payload]);
  const output = createMemoryOutput();

  await serve(server, input, output.stream);
  output.stream.end();

  assert.doesNotMatch(output.raw(), /notifications\/tools\/list_changed/);
  assert.doesNotMatch(output.raw(), /"method"\s*:/);

  const responses = output.messages();
  assert.equal(responses.length, requests.length);
  assert.deepEqual(
    responses.map((response) => response.id),
    requests.map((request) => request.id),
  );
  for (const response of responses) {
    assert.equal(response.jsonrpc, "2.0");
    assert.equal(response.error, undefined);
    assert.equal(response.result?.isError, undefined);
  }

  const byId = new Map(responses.map((response) => [response.id, response]));
  const textOf = (id) => byId.get(id).result.content[0].text;

  // Initialize responses before and after multilingual traffic stay identical and clean.
  for (const initId of ["init-before", "init-after"]) {
    const initResult = byId.get(initId).result;
    assert.equal(initResult.capabilities.tools.listChanged, false);
    assertInstructionsAndNoLeak(initResult.instructions);
  }

  // Exact six tool definitions, descriptions, input shapes and annotations remain stable.
  for (const listId of [
    "list-before",
    "list-after-partial",
    "list-after-all",
  ]) {
    assertFixedCatalogAndNoLeak(byId.get(listId).result.tools, expectedTools);
  }
  assert.equal(ownToolTokens(false), expectedTokens);

  // Successive search responses preserve empty, partial, and multilingual text verbatim.
  assert.deepEqual(searchQueries, ["empty", "partial", "multilingual"]);
  assert.equal(textOf("search-empty"), SEARCH_CASES[0].response);
  assert.equal(textOf("search-partial"), SEARCH_CASES[1].response);
  assert.equal(textOf("search-multilingual"), SEARCH_CASES[2].response);

  // Successive status responses preserve multilingual text, combining chars, line breaks, and emoji.
  const ownLine = `Own tools: ${expectedTokens} tokens`;
  assert.equal(textOf("status-1"), `${STATUS_RESPONSES[0]}\n${ownLine}`);
  assert.equal(textOf("status-2"), `${STATUS_RESPONSES[1]}\n${ownLine}`);

  // No cross-request bleed between search and status responses.
  assert.equal(textOf("status-1").includes("LOCALE_SEARCH_ID-02"), false);
  assert.equal(textOf("status-2").includes("STATUS_LOCALE_ID-03"), false);
  assert.equal(
    textOf("search-multilingual").includes("STATUS_LOCALE_ID-03"),
    false,
  );
});
