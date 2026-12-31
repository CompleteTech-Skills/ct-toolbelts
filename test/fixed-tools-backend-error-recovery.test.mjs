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

const loadedTool = {
  kind: "tool",
  server: "synthetic-server",
  name: "recoverable",
  shown: "tool recoverable(input): Performs a synthetic operation",
};

const loadedSkill = {
  kind: "skill",
  name: "sibling-guide",
  shown: "skill sibling-guide: Synthetic sibling instructions",
};

function makeBackend() {
  const calls = [];
  return {
    calls,
    backend: {
      async search(args) {
        calls.push(["search", args]);
        return "No search needed.";
      },
      async load(name) {
        calls.push(["load", name]);
        assert.equal(name, "synthetic-belt");
        return { status: "loaded", items: [loadedTool, loadedSkill] };
      },
      async runTool(server, name, args) {
        calls.push(["runTool", server, name, args]);
        assert.equal(server, "synthetic-server");
        assert.equal(name, "recoverable");
        if (args.stage === "content-error") {
          return {
            content: [
              { type: "text", text: "The tool reported a validation problem." },
              { type: "image", data: "synthetic-image", mimeType: "image/png" },
              {
                type: "text",
                text: "The tool retained its diagnostic details.",
              },
            ],
            isError: true,
            structuredContent: { source: "backend-tool" },
          };
        }
        if (args.stage === "throws")
          throw new Error("backend temporarily failed");
        return {
          content: [{ type: "text", text: `completed:${args.stage}` }],
        };
      },
      async readSkill(name, file) {
        calls.push(["readSkill", name, file]);
        assert.equal(name, "sibling-guide");
        return "Synthetic sibling skill instructions.";
      },
      async status(state) {
        calls.push(["status", Object.keys(state.loads).sort()]);
        return `Loaded: ${Object.keys(state.loads).sort().join(", ")}`;
      },
    },
  };
}

function memoryOutput() {
  let text = "";
  const stream = new Writable({
    decodeStrings: false,
    write(chunk, _encoding, callback) {
      text += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      callback();
    },
  });
  return {
    stream,
    messages() {
      return text
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line));
    },
  };
}

async function serveRequests(server, messages) {
  const output = memoryOutput();
  await serve(
    server,
    Readable.from([
      messages.map((message) => `${JSON.stringify(message)}\n`).join(""),
    ]),
    output.stream,
  );
  output.stream.end();
  return output.messages();
}

function toolCall(id, name, args = {}) {
  return {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name, arguments: args },
  };
}

test("backend tool error content, thrown error, and recovery stay correlated across session reopen", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "fixed-tools-backend-recovery-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const sessionId = "backend-recovery-session";
  const expectedTools = structuredClone(fixedTools(false));
  const fake = makeBackend();
  const first = await createServer({
    backend: fake.backend,
    root,
    sessionId,
    codeMode: false,
  });

  const firstReplies = await serveRequests(first, [
    { jsonrpc: "2.0", id: "defs-before", method: "tools/list" },
    toolCall("load", "load", { name: "synthetic-belt" }),
    toolCall("tool-content-error", "run_tool", {
      name: "synthetic-server/recoverable",
      arguments: { stage: "content-error" },
    }),
    toolCall("status-between", "status"),
    toolCall("tool-throws", "run_tool", {
      name: "synthetic-server/recoverable",
      arguments: { stage: "throws" },
    }),
    toolCall("sibling-read", "read_skill", { name: "sibling-guide" }),
    toolCall("tool-recovers", "run_tool", {
      name: "synthetic-server/recoverable",
      arguments: { stage: "recovered" },
    }),
    { jsonrpc: "2.0", id: "defs-after", method: "tools/list" },
  ]);

  assert.deepEqual(
    firstReplies.map((reply) => reply.id),
    [
      "defs-before",
      "load",
      "tool-content-error",
      "status-between",
      "tool-throws",
      "sibling-read",
      "tool-recovers",
      "defs-after",
    ],
  );
  const byId = new Map(firstReplies.map((reply) => [reply.id, reply]));
  assert.deepEqual(byId.get("defs-before").result.tools, expectedTools);
  assert.deepEqual(byId.get("defs-after").result.tools, expectedTools);
  assert.equal(
    JSON.parse(byId.get("load").result.content[0].text).status,
    "loaded",
  );

  const returnedError = byId.get("tool-content-error").result;
  assert.equal(returnedError.isError, true);
  assert.deepEqual(returnedError.content, [
    { type: "text", text: "The tool reported a validation problem." },
    { type: "image", data: "synthetic-image", mimeType: "image/png" },
    { type: "text", text: "The tool retained its diagnostic details." },
  ]);
  assert.deepEqual(returnedError.structuredContent, { source: "backend-tool" });

  assert.deepEqual(byId.get("status-between").result.content, [
    {
      type: "text",
      text: `Loaded: synthetic-belt\nOwn tools: ${ownToolTokens(false)} tokens`,
    },
  ]);
  assert.deepEqual(byId.get("tool-throws").result, {
    content: [{ type: "text", text: "backend temporarily failed" }],
    isError: true,
  });
  assert.deepEqual(byId.get("sibling-read").result.content, [
    { type: "text", text: "Synthetic sibling skill instructions." },
  ]);
  assert.deepEqual(byId.get("tool-recovers").result, {
    content: [{ type: "text", text: "completed:recovered" }],
  });

  const reopened = await createServer({
    backend: fake.backend,
    root,
    sessionId,
    codeMode: false,
  });
  const reopenedReplies = await serveRequests(reopened, [
    { jsonrpc: "2.0", id: "defs-reopened", method: "tools/list" },
    toolCall("status-reopened", "status"),
    toolCall("route-reopened", "run_tool", {
      name: "synthetic-server/recoverable",
      arguments: { stage: "after-reopen" },
    }),
  ]);
  const reopenedById = new Map(
    reopenedReplies.map((reply) => [reply.id, reply]),
  );
  assert.deepEqual(
    reopenedById.get("defs-reopened").result.tools,
    expectedTools,
  );
  assert.deepEqual(reopenedById.get("status-reopened").result.content, [
    {
      type: "text",
      text: `Loaded: synthetic-belt\nOwn tools: ${ownToolTokens(false)} tokens`,
    },
  ]);
  assert.deepEqual(reopenedById.get("route-reopened").result, {
    content: [{ type: "text", text: "completed:after-reopen" }],
  });

  assert.deepEqual(
    fake.calls.filter(([kind]) => kind === "load"),
    [["load", "synthetic-belt"]],
  );
  assert.equal(fake.calls.filter(([kind]) => kind === "runTool").length, 4);
  assert.equal(fake.calls.filter(([kind]) => kind === "readSkill").length, 1);
  assert.equal(fake.calls.filter(([kind]) => kind === "status").length, 2);
});
