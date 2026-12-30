import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createServer,
  ownToolTokens,
} from "../packages/server/src/mcp-server.ts";

test("queued calls keep their submitted ids and search arguments", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "queued-requests-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let releaseFirst;
  let firstStartedResolve;
  const firstStarted = new Promise((resolve) => {
    firstStartedResolve = resolve;
  });
  const firstGate = new Promise((resolve) => {
    releaseFirst = resolve;
  });
  const searches = [];
  const server = await createServer({
    root,
    sessionId: "queued",
    backend: {
      async search(args) {
        searches.push(structuredClone(args));
        if (searches.length === 1) {
          firstStartedResolve();
          await firstGate;
        }
        return JSON.stringify(args);
      },
      async load() {
        return { status: "refused", message: "unused" };
      },
      async runTool() {
        throw new Error("unused");
      },
      async readSkill() {
        throw new Error("unused");
      },
      async status() {
        return "ready";
      },
    },
  });

  const reused = {
    jsonrpc: "2.0",
    id: 101,
    method: "tools/call",
    params: {
      name: "search",
      arguments: { query: "first", category: "one", task: "task-one" },
    },
  };
  const first = server.handle(reused);
  await firstStarted;
  reused.id = 202;
  reused.params.arguments.query = "second";
  reused.params.arguments.category = "two";
  reused.params.arguments.task = "task-two";
  const second = server.handle(reused);
  reused.id = 303;
  reused.params.arguments.query = "third";
  reused.params.arguments.category = "three";
  reused.params.arguments.task = "task-three";
  const third = server.handle(reused);
  releaseFirst();

  assert.deepEqual(await first, {
    jsonrpc: "2.0",
    id: 101,
    result: {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            query: "first",
            category: "one",
            task: "task-one",
          }),
        },
      ],
    },
  });
  assert.deepEqual(await second, {
    jsonrpc: "2.0",
    id: 202,
    result: {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            query: "second",
            category: "two",
            task: "task-two",
          }),
        },
      ],
    },
  });
  assert.deepEqual(await third, {
    jsonrpc: "2.0",
    id: 303,
    result: {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            query: "third",
            category: "three",
            task: "task-three",
          }),
        },
      ],
    },
  });
  assert.deepEqual(searches, [
    { query: "first", category: "one", task: "task-one" },
    { query: "second", category: "two", task: "task-two" },
    { query: "third", category: "three", task: "task-three" },
  ]);
});

test("a rejected malformed request does not block a later status call", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "queued-requests-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const server = await createServer({
    root,
    sessionId: "malformed",
    backend: {
      async search() {
        return "unused";
      },
      async load() {
        return { status: "refused", message: "unused" };
      },
      async runTool() {
        throw new Error("unused");
      },
      async readSkill() {
        throw new Error("unused");
      },
      async status() {
        return "still usable";
      },
    },
  });
  const malformed = {
    jsonrpc: "2.0",
    id: 404,
    method: "tools/call",
    params: [],
  };
  const rejected = server.handle(malformed);
  malformed.id = 405;
  malformed.method = "tools/call";
  malformed.params = { name: "status", arguments: {} };
  const status = server.handle({
    jsonrpc: "2.0",
    id: 406,
    method: "tools/call",
    params: { name: "status", arguments: {} },
  });

  assert.deepEqual(await rejected, {
    jsonrpc: "2.0",
    id: 404,
    error: { code: -32602, message: "arguments must be an object" },
  });
  assert.deepEqual(await status, {
    jsonrpc: "2.0",
    id: 406,
    result: {
      content: [
        {
          type: "text",
          text: `still usable\nOwn tools: ${ownToolTokens(false)} tokens`,
        },
      ],
    },
  });
});
