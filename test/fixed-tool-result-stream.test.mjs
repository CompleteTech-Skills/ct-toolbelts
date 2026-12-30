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
import { openSession } from "../packages/server/src/session-state.ts";

const toolItem = {
  kind: "tool",
  server: "docs",
  name: "render",
  shown: "tool render(doc): Renders a document",
};

const richResult = {
  content: [
    {
      type: "text",
      text: "First block: café 日本語 🚀",
    },
    {
      type: "text",
      text: "Second block:\nline two\r\nline three\rline four",
    },
    {
      type: "text",
      text: 'Third block: "quoted" \\\\ path\\to\\file',
    },
  ],
  structuredContent: {
    step: 1,
    title: "Résumé — 概要",
    lines: ["alpha\nbeta", "gamma\r\ndelta"],
    symbols: { quote: '"', backslash: "\\", marker: "✓" },
  },
};

const errorResult = {
  isError: true,
  content: [
    {
      type: "text",
      text: "Backend error: invalid section — セクション",
    },
    {
      type: "text",
      text: "Detail line 1\nDetail line 2\r\nEnd of error",
    },
  ],
  structuredContent: {
    code: "RENDER_FAILED",
    retryable: true,
    note: 'Line "A"\nLine "B" \\ done',
  },
};

const recoveryResult = {
  content: [
    {
      type: "text",
      text: "Recovered: naïve ✓",
    },
    {
      type: "text",
      text: "Final line 1\nFinal line 2",
    },
  ],
  structuredContent: {
    step: 3,
    ok: true,
    summary: "Complete — 完了\nAll blocks delivered",
  },
};

function makeSyntheticBackend() {
  const calls = [];
  const statusSnapshots = [];
  return {
    calls,
    statusSnapshots,
    backend: {
      async search(args) {
        calls.push(["search", args]);
        return "found sample-belt";
      },
      async load(name) {
        calls.push(["load", name]);
        if (name === "sample-belt") {
          return {
            status: "loaded",
            items: [toolItem],
          };
        }
        return {
          status: "refused",
          message: `Unexpected belt: ${name}`,
        };
      },
      async runTool(server, name, args) {
        calls.push(["runTool", server, name, args]);
        if (args.mode === "rich") return structuredClone(richResult);
        if (args.mode === "error") return structuredClone(errorResult);
        if (args.mode === "after-error") return structuredClone(recoveryResult);
        throw new Error(`Unexpected mode: ${String(args.mode)}`);
      },
      async readSkill(name, file) {
        calls.push(["readSkill", name, file]);
        return "unused";
      },
      async status(state) {
        const names = Object.keys(state.loads).sort();
        statusSnapshots.push(names);
        return `Loaded: ${names.join(", ") || "nothing"}`;
      },
    },
  };
}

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
    lines: () => buffer.split(/\r?\n/).filter((line) => line.length > 0),
  };
}

function splitInsideEscapes(payload, targets) {
  const cuts = [];
  for (const target of targets) {
    const start = payload.indexOf(target.needle);
    assert.notEqual(
      start,
      -1,
      `Expected escaped sequence ${JSON.stringify(target.needle)} in request payload`,
    );
    cuts.push(start + target.offset);
  }
  cuts.sort((a, b) => a - b);

  const chunks = [];
  let cursor = 0;
  for (const cut of cuts) {
    assert.ok(cut > cursor, "Chunk split points must be strictly increasing");
    chunks.push(payload.slice(cursor, cut));
    cursor = cut;
  }
  chunks.push(payload.slice(cursor));
  return chunks;
}

test("fixed six-tool catalog delivers rich run_tool results, backend errors, and recovery over serve", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "fixed-tool-result-stream-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const sessionId = "fixed-tool-result-stream-session";
  const expectedTools = structuredClone(fixedTools(false));
  const synthetic = makeSyntheticBackend();
  const server = await createServer({
    backend: synthetic.backend,
    root,
    sessionId,
    codeMode: false,
  });

  const richInputText = 'line1\nline2\r\n"quoted" \\ path cafe';
  const requests = [
    {
      jsonrpc: "2.0",
      id: "init-1",
      method: "initialize",
      params: {},
    },
    {
      jsonrpc: "2.0",
      id: "list-before",
      method: "tools/list",
    },
    {
      jsonrpc: "2.0",
      id: "load-sample",
      method: "tools/call",
      params: { name: "load", arguments: { name: "sample-belt" } },
    },
    {
      jsonrpc: "2.0",
      id: "list-after-load",
      method: "tools/list",
    },
    {
      jsonrpc: "2.0",
      id: "run-rich",
      method: "tools/call",
      params: {
        name: "run_tool",
        arguments: {
          name: "docs/render",
          arguments: {
            mode: "rich",
            text: richInputText,
            unicode: "UNICODE_ESCAPE_PLACEHOLDER",
          },
        },
      },
    },
    {
      jsonrpc: "2.0",
      id: "run-error",
      method: "tools/call",
      params: {
        name: "run_tool",
        arguments: {
          name: "docs/render",
          arguments: { mode: "error", note: "trigger\nerror" },
        },
      },
    },
    {
      jsonrpc: "2.0",
      id: "status-after-error",
      method: "tools/call",
      params: { name: "status", arguments: {} },
    },
    {
      jsonrpc: "2.0",
      id: "run-after-error",
      method: "tools/call",
      params: {
        name: "run_tool",
        arguments: {
          name: "docs/render",
          arguments: { mode: "after-error", note: "recover\\now" },
        },
      },
    },
    {
      jsonrpc: "2.0",
      id: "list-after-results",
      method: "tools/list",
    },
  ];

  // Replace the placeholder with a literal \u00e9 JSON escape so chunking splits inside it.
  const payload = requests
    .map((msg) => `${JSON.stringify(msg)}\n`)
    .join("")
    .replace("UNICODE_ESCAPE_PLACEHOLDER", "caf\\u00e9 \\u2603");

  const chunks = splitInsideEscapes(payload, [
    { needle: "\\nline2", offset: 1 },
    { needle: '\\"quoted\\"', offset: 1 },
    { needle: "\\\\ path", offset: 1 },
    { needle: "\\u00e9", offset: 3 },
    { needle: "\\u2603", offset: 2 },
  ]);
  assert.equal(chunks.join(""), payload);

  const output = createMemoryOutput();
  await serve(server, Readable.from(chunks), output.stream);
  output.stream.end();

  const rawOutput = output.raw();
  assert.doesNotMatch(rawOutput, /notifications\/tools\/list_changed/);
  assert.doesNotMatch(rawOutput, /"method"\s*:/);

  const rawLines = output.lines();
  assert.equal(rawLines.length, requests.length);
  const responses = rawLines.map((line) => JSON.parse(line));
  assert.deepEqual(
    responses.map((response) => response.id),
    requests.map((request) => request.id),
  );
  for (const response of responses) {
    assert.equal(response.jsonrpc, "2.0");
    assert.equal(response.error, undefined);
  }

  const byId = new Map(responses.map((response) => [response.id, response]));

  // Initialize metadata matches the fixed-catalog contract.
  const initResult = byId.get("init-1").result;
  assert.equal(initResult.capabilities.tools.listChanged, false);
  assert.equal(initResult.instructions, serverInstructions);
  assert.doesNotMatch(initResult.instructions, /[\r\n]/);
  assert.ok([...initResult.instructions].length <= 250);

  // Catalog stays identical before load, after load, and after error/recovery calls.
  for (const listId of [
    "list-before",
    "list-after-load",
    "list-after-results",
  ]) {
    const tools = byId.get(listId).result.tools;
    assert.equal(tools.length, 6);
    assert.deepEqual(tools, expectedTools);
  }

  // Successful synthetic load registers docs/render.
  const loadResponse = byId.get("load-sample").result;
  assert.equal(loadResponse.isError, undefined);
  const loadedPayload = JSON.parse(loadResponse.content[0].text);
  assert.equal(loadedPayload.status, "loaded");
  assert.deepEqual(loadedPayload.items, [{ ...toolItem, name: "docs/render" }]);

  // Rich run_tool result keeps block order, Unicode, embedded line breaks, and structured content.
  const richResponse = byId.get("run-rich").result;
  assert.equal(richResponse.isError, undefined);
  assert.deepEqual(richResponse.content, richResult.content);
  assert.deepEqual(
    richResponse.structuredContent,
    richResult.structuredContent,
  );

  // Backend error result keeps isError: true, block order, content, and structured content.
  const errorResponse = byId.get("run-error").result;
  assert.equal(errorResponse.isError, true);
  assert.deepEqual(errorResponse.content, errorResult.content);
  assert.deepEqual(
    errorResponse.structuredContent,
    errorResult.structuredContent,
  );

  // Status after the error result still reports the loaded belt.
  const statusResponse = byId.get("status-after-error").result;
  assert.equal(statusResponse.isError, undefined);
  assert.equal(
    statusResponse.content[0].text,
    `Loaded: sample-belt\nOwn tools: ${ownToolTokens(false)} tokens`,
  );

  // Subsequent successful call recovers cleanly with no error flag.
  const recoveryResponse = byId.get("run-after-error").result;
  assert.equal(recoveryResponse.isError, undefined);
  assert.deepEqual(recoveryResponse.content, recoveryResult.content);
  assert.deepEqual(
    recoveryResponse.structuredContent,
    recoveryResult.structuredContent,
  );

  // Arguments split across escaped chunk boundaries decoded accurately before reaching the backend.
  assert.deepEqual(synthetic.calls, [
    ["load", "sample-belt"],
    [
      "runTool",
      "docs",
      "render",
      {
        mode: "rich",
        text: richInputText,
        unicode: "café ☃",
      },
    ],
    ["runTool", "docs", "render", { mode: "error", note: "trigger\nerror" }],
    [
      "runTool",
      "docs",
      "render",
      { mode: "after-error", note: "recover\\now" },
    ],
  ]);
  assert.deepEqual(synthetic.statusSnapshots, [["sample-belt"]]);

  // Persisted session on disk still contains the loaded tool item.
  const persisted = await openSession(root, sessionId);
  assert.deepEqual(persisted.state.loads, { "sample-belt": [toolItem] });
});
