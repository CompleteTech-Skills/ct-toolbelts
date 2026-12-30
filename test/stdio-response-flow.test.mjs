import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createServer, serve } from "../packages/server/src/mcp-server.ts";

class FakeWritable extends EventEmitter {
  constructor({ pauseOn = [], useRemoveListenerOnly = false } = {}) {
    super();
    this.pauseOn = new Set(pauseOn);
    this.writes = [];
    this.destroyed = false;
    this.writableEnded = false;
    this.maxListenersSeen = { drain: 0, close: 0, finish: 0, error: 0 };
    if (useRemoveListenerOnly) {
      this.off = undefined;
    }
  }

  _track() {
    for (const event of ["drain", "close", "finish", "error"]) {
      this.maxListenersSeen[event] = Math.max(
        this.maxListenersSeen[event],
        this.listenerCount(event),
      );
    }
  }

  once(event, listener) {
    const result = super.once(event, listener);
    this._track();
    return result;
  }

  write(data) {
    this.writes.push(data);
    this._onWrite?.(this.writes.length);
    return !this.pauseOn.has(this.writes.length);
  }

  waitForWrite(count) {
    if (this.writes.length >= count) return Promise.resolve();
    return new Promise((resolve) => {
      const prev = this._onWrite;
      this._onWrite = (n) => {
        prev?.(n);
        if (n >= count) {
          this._onWrite = prev;
          resolve();
        }
      };
    });
  }

  listenerCounts() {
    return {
      drain: this.listenerCount("drain"),
      close: this.listenerCount("close"),
      finish: this.listenerCount("finish"),
      error: this.listenerCount("error"),
    };
  }
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

function createInput(chunks) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) {
        yield chunk;
      }
    },
  };
}

function parseFrames(writes) {
  const joined = writes.join("");
  assert.ok(joined.endsWith("\n"), "output must end with newline");
  for (const frame of writes) {
    assert.ok(frame.endsWith("\n"), `frame must end with newline: ${frame}`);
  }
  return joined
    .slice(0, -1)
    .split("\n")
    .map((line) => JSON.parse(line));
}

function makeBackend(overrides = {}) {
  return {
    async search() {
      return "ok";
    },
    async load() {
      return { status: "refused", message: "none" };
    },
    async runTool() {
      return { content: [{ type: "text", text: "ok" }] };
    },
    async readSkill() {
      return "skill";
    },
    async status() {
      return "empty";
    },
    ...overrides,
  };
}

test("multiple messages per chunk wait for drain before later backend calls", async (t) => {
  const rawRoot = await mkdtemp(join(tmpdir(), "stdio-flow-"));
  const root = await realpath(rawRoot);
  t.after(() => rm(root, { recursive: true, force: true }));

  const calls = [];
  const server = await createServer({
    backend: makeBackend({
      async search(args) {
        calls.push(args.query);
        return `found:${args.query}`;
      },
    }),
    root,
    sessionId: "flow-multi",
  });

  const req = (id, query) =>
    JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "search", arguments: { query } },
    });

  const output = new FakeWritable({ pauseOn: [1, 2] });
  const chunk = `${req(1, "first")}\n${req(2, "second")}\n${req(3, "third")}\n`;

  const done = serve(server, createInput([chunk]), output);

  await output.waitForWrite(1);
  await flush();
  assert.deepEqual(calls, ["first"]);
  assert.equal(output.writes.length, 1);
  assert.equal(output.listenerCount("drain"), 1);

  output.emit("drain");
  await output.waitForWrite(2);
  await flush();
  assert.deepEqual(calls, ["first", "second"]);
  assert.equal(output.writes.length, 2);
  assert.equal(output.listenerCount("drain"), 1);

  output.emit("drain");
  await done;

  assert.deepEqual(calls, ["first", "second", "third"]);
  assert.deepEqual(output.listenerCounts(), {
    drain: 0,
    close: 0,
    finish: 0,
    error: 0,
  });
  const frames = parseFrames(output.writes);
  assert.deepEqual(
    frames.map((frame) => frame.id),
    [1, 2, 3],
  );
  assert.deepEqual(
    frames.map((frame) => frame.result.content[0].text),
    ["found:first", "found:second", "found:third"],
  );
});

test("parse errors, notifications, split chunks, and final unterminated line preserve flow and order", async () => {
  const seen = [];
  const server = {
    async handle(message) {
      seen.push(message.id ?? `notify:${message.method}`);
      if (message.id === undefined) return null;
      return { jsonrpc: "2.0", id: message.id, result: { ok: message.id } };
    },
  };

  // Writes: 1=parse error (pause), 2=id:1 (pause), 3=id:2 (no pause), 4=id:3 unterminated (pause)
  const output = new FakeWritable({ pauseOn: [1, 2, 4] });
  const notification = JSON.stringify({ jsonrpc: "2.0", method: "notify" });
  const msg1 = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" });
  const msg2 = JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" });
  const msg3 = JSON.stringify({ jsonrpc: "2.0", id: 3, method: "ping" });

  const chunks = [
    `{bad\n${notification}\n${msg1.slice(0, 10)}`,
    `${msg1.slice(10)}\n${msg2}\n${msg3}`,
  ];

  const done = serve(server, createInput(chunks), output);

  // Blocked after parse error; notification and request 1 must not have run yet.
  await flush();
  assert.equal(output.writes.length, 1);
  assert.deepEqual(seen, []);
  assert.equal(output.listenerCount("drain"), 1);

  output.emit("drain");
  await flush();
  // Notification ran without writing; request 1 wrote and paused.
  assert.deepEqual(seen, ["notify:notify", 1]);
  assert.equal(output.writes.length, 2);
  assert.equal(output.listenerCount("drain"), 1);

  output.emit("drain");
  await flush();
  // Request 2 wrote without pausing; unterminated request 3 wrote and paused.
  assert.deepEqual(seen, ["notify:notify", 1, 2, 3]);
  assert.equal(output.writes.length, 4);
  assert.equal(output.listenerCount("drain"), 1);

  let finished = false;
  done.then(() => {
    finished = true;
  });
  await flush();
  assert.equal(finished, false);

  output.emit("drain");
  await done;
  assert.equal(finished, true);

  assert.deepEqual(output.listenerCounts(), {
    drain: 0,
    close: 0,
    finish: 0,
    error: 0,
  });
  const frames = parseFrames(output.writes);
  assert.equal(frames.length, 4);
  assert.equal(frames[0].error.code, -32700);
  assert.deepEqual(
    frames.slice(1).map((frame) => frame.id),
    [1, 2, 3],
  );
});

test("output close while waiting for drain stops cleanly and cleans listeners", async () => {
  const seen = [];
  const server = {
    async handle(message) {
      seen.push(message.id);
      return { jsonrpc: "2.0", id: message.id, result: {} };
    },
  };
  const output = new FakeWritable({
    pauseOn: [1],
    useRemoveListenerOnly: true,
  });
  const input = createInput([
    `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })}\n`,
    `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" })}\n`,
  ]);

  const done = serve(server, input, output);
  await flush();
  assert.deepEqual(seen, [1]);
  assert.equal(output.listenerCount("drain"), 1);

  output.emit("close");
  await done;

  assert.deepEqual(seen, [1]);
  assert.deepEqual(output.listenerCounts(), {
    drain: 0,
    close: 0,
    finish: 0,
    error: 0,
  });
});

test("output finish while waiting for drain stops cleanly without hanging", async () => {
  const seen = [];
  const server = {
    async handle(message) {
      seen.push(message.id);
      return { jsonrpc: "2.0", id: message.id, result: {} };
    },
  };
  const output = new FakeWritable({ pauseOn: [1] });
  const input = createInput([
    `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })}\n${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" })}\n`,
  ]);

  const done = serve(server, input, output);
  await flush();
  output.emit("finish");
  await done;

  assert.deepEqual(seen, [1]);
  assert.deepEqual(output.listenerCounts(), {
    drain: 0,
    close: 0,
    finish: 0,
    error: 0,
  });
});

test("output error while waiting for drain rejects and cleans listeners", async () => {
  const seen = [];
  const server = {
    async handle(message) {
      seen.push(message.id);
      return { jsonrpc: "2.0", id: message.id, result: {} };
    },
  };
  const output = new FakeWritable({ pauseOn: [1] });
  const boom = new Error("broken pipe");
  const input = createInput([
    `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })}\n${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" })}\n`,
  ]);

  const done = serve(server, input, output);
  await flush();
  output.emit("error", boom);
  // A subsequent close event must not throw or leave listeners behind.
  output.emit("close");

  await assert.rejects(
    () => done,
    (error) => error === boom,
  );
  assert.deepEqual(seen, [1]);
  assert.deepEqual(output.listenerCounts(), {
    drain: 0,
    close: 0,
    finish: 0,
    error: 0,
  });
});

test("destroyed or ended output prevents further writes without hanging", async () => {
  const server = {
    async handle(message) {
      output.destroyed = true;
      return { jsonrpc: "2.0", id: message.id, result: {} };
    },
  };
  const output = new FakeWritable();
  await serve(
    server,
    createInput([
      `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })}\n`,
      `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" })}\n`,
    ]),
    output,
  );
  assert.equal(output.writes.length, 0);
  assert.deepEqual(output.listenerCounts(), {
    drain: 0,
    close: 0,
    finish: 0,
    error: 0,
  });

  const endedOutput = new FakeWritable();
  endedOutput.writableEnded = true;
  await serve(
    {
      async handle(message) {
        return { jsonrpc: "2.0", id: message.id, result: {} };
      },
    },
    createInput([
      `${JSON.stringify({ jsonrpc: "2.0", id: 3, method: "ping" })}\n`,
    ]),
    endedOutput,
  );
  assert.equal(endedOutput.writes.length, 0);
});

test("simple injected writers without event methods remain compatible", async () => {
  const writes = [];
  const server = {
    async handle(message) {
      return { jsonrpc: "2.0", id: message.id, result: {} };
    },
  };
  await serve(
    server,
    createInput([
      `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })}\n`,
      `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" })}`,
    ]),
    {
      write(data) {
        writes.push(data);
        return writes.length === 1 ? false : undefined;
      },
    },
  );
  const frames = parseFrames(writes);
  assert.deepEqual(
    frames.map((frame) => frame.id),
    [1, 2],
  );
});
