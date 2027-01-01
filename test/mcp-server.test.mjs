import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  rename,
  rm,
  readFile,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createServer,
  fixedTools,
  ownToolTokens,
  serve,
} from "../packages/server/src/mcp-server.ts";

const itemTool = {
  kind: "tool",
  server: "alpha",
  name: "format_doc",
  shown: "tool format_doc(text): Formats a document",
};
const itemSkill = {
  kind: "skill",
  name: "plain-style",
  shown: "skill plain-style: Plain writing",
};
function backend(overrides = {}) {
  const calls = [];
  return {
    calls,
    value: {
      async search(a) {
        calls.push(["search", a]);
        return "found";
      },
      async load(name) {
        calls.push(["load", name]);
        return {
          status: "loaded",
          items:
            name === "pack"
              ? [itemTool, itemSkill]
              : name === "other"
                ? [
                    {
                      kind: "tool",
                      server: "alpha",
                      name: "other_tool",
                      shown: "tool other_tool()",
                    },
                  ]
                : [itemTool],
        };
      },
      async runTool(server, name, args) {
        calls.push(["runTool", name, args, server]);
        return {
          content: [{ type: "text", text: "unchanged" }],
          structuredContent: { output: "unchanged", count: 2 },
        };
      },
      async readSkill(name, file) {
        calls.push(["readSkill", name, file]);
        return "Full skill instructions.";
      },
      async status(state) {
        return `Loaded: ${Object.keys(state.loads).join(", ") || "nothing"}`;
      },
      async lookUpTool(a) {
        return a;
      },
      async runScript(a) {
        return a;
      },
      ...overrides,
    },
  };
}
async function setup(t, sessionId = "one", extra = {}) {
  const root = await mkdtemp(join(tmpdir(), "mcp-session-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const b = backend();
  const server = await createServer({
    backend: b.value,
    root,
    sessionId,
    ...extra,
  });
  const request = (name, args = {}) =>
    server.handle({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    });
  const result = async (name, args) => (await request(name, args)).result;
  const text = async (name, args) => (await result(name, args)).content[0].text;
  return { root, b, server, request, result, text };
}

test("tool list stays fixed, code mode adds only its two tools, and instructions fit", async (t) => {
  const { server, text } = await setup(t);
  const before = (
    await server.handle({ jsonrpc: "2.0", id: 1, method: "tools/list" })
  ).result.tools;
  await text("load", { name: "pack" });
  const after = (
    await server.handle({ jsonrpc: "2.0", id: 2, method: "tools/list" })
  ).result.tools;
  assert.deepEqual(after, before);
  assert.deepEqual(
    before.map((tool) => tool.name),
    ["search", "load", "unload", "run_tool", "read_skill", "status"],
  );
  assert.deepEqual(
    fixedTools(true)
      .map((tool) => tool.name)
      .slice(-2),
    ["look_up_tool", "run_script"],
  );
  const init = await server.handle({
    jsonrpc: "2.0",
    id: 3,
    method: "initialize",
    params: {},
  });
  assert.equal(init.result.capabilities.tools.listChanged, false);
  assert.ok(init.result.instructions.length <= 250);
  assert.ok(ownToolTokens(true) > ownToolTokens(false));
});

test("normal mode rejects look_up_tool even when the backend supports it", async (t) => {
  const { request } = await setup(t);
  const response = await request("look_up_tool", { name: "alpha/format_doc" });
  assert.equal(response.result.isError, true);
  assert.match(response.result.content[0].text, /Unknown tool/);
});

test("refuses un-loaded calls and unknown or incorrectly typed arguments before backend calls", async (t) => {
  const { text, b } = await setup(t);
  assert.match(
    await text("run_tool", { name: "format_doc", arguments: {} }),
    /not loaded/,
  );
  assert.match(await text("read_skill", { name: "plain-style" }), /not loaded/);
  assert.match(
    await text("load", { name: "pack", approved: true }),
    /Unknown argument: approved/,
  );
  assert.match(await text("search", { query: 8 }), /query must be a string/);
  assert.match(await text("approve", {}), /Unknown tool/);
  await text("load", { name: "pack" });
  assert.match(
    await text("run_tool", {
      name: "format_doc",
      arguments: {},
      approved: true,
    }),
    /Unknown argument: approved/,
  );
  assert.deepEqual(
    b.calls.filter(([name]) => name === "runTool"),
    [],
  );
  assert.equal(
    (await (await setup(t, "unrelated")).text("status")).startsWith(
      "Loaded: nothing",
    ),
    true,
  );
});

test("only loaded results update session state; shared items remain loaded", async (t) => {
  const b = backend({
    async load(name) {
      return name === "wait"
        ? { status: "waiting", message: "pending" }
        : { status: "loaded", items: [itemTool] };
    },
  });
  const root = await mkdtemp(join(tmpdir(), "mcp-session-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const server = await createServer({
    backend: b.value,
    root,
    sessionId: "shared",
  });
  const call = (name, args = {}) =>
    server.handle({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    });
  await call("load", { name: "wait" });
  assert.match(
    (await call("run_tool", { name: "format_doc", arguments: {} })).result
      .content[0].text,
    /not loaded/,
  );
  await call("load", { name: "first" });
  await call("load", { name: "second" });
  await call("unload", { name: "first" });
  assert.deepEqual(
    (
      await server.handle({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "run_tool",
          arguments: { name: "format_doc", arguments: {} },
        },
      })
    ).result.structuredContent,
    { output: "unchanged", count: 2 },
  );
  const again = await createServer({
    backend: b.value,
    root,
    sessionId: "shared",
  });
  assert.match(
    (
      await again.handle({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "status", arguments: {} },
      })
    ).result.content[0].text,
    /second/,
  );
  assert.match(
    (
      await again.handle({
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: "status", arguments: {} },
      })
    ).result.content[0].text,
    new RegExp(`Own tools: ${ownToolTokens(false)} tokens`),
  );
  const isolated = await createServer({
    backend: b.value,
    root,
    sessionId: "other",
  });
  assert.match(
    (
      await isolated.handle({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "status", arguments: {} },
      })
    ).result.content[0].text,
    /Loaded: nothing/,
  );
});

test("unloading an item inside a belt keeps the other items loaded", async (t) => {
  const { text, result } = await setup(t);
  await text("load", { name: "pack" });
  const unloaded = JSON.parse(await text("unload", { name: "plain-style" }));
  assert.deepEqual(unloaded.stillLoaded, ["alpha/format_doc"]);
  assert.deepEqual(
    unloaded.staysInContext.map((item) => item.name),
    ["plain-style"],
  );
  assert.deepEqual(unloaded.loads, { pack: [itemTool] });
  assert.match(await text("read_skill", { name: "plain-style" }), /not loaded/);
  assert.match((await result("status")).content[0].text, /Loaded: pack/);
});

test("run_tool alias needs one loaded candidate and returns backend result unchanged", async (t) => {
  const { text, result } = await setup(t);
  await text("load", { name: "pack" });
  assert.deepEqual(
    (await result("run_tool", { name: "tool", arguments: { x: 1 } }))
      .structuredContent,
    { output: "unchanged", count: 2 },
  );
  await text("load", { name: "other" });
  assert.match(
    await text("run_tool", { name: "tool", arguments: {} }),
    /candidates: alpha\/format_doc/,
  );
});

test("read_skill updates context size only when no file is requested", async (t) => {
  const { text, root } = await setup(t);
  await text("load", { name: "pack" });
  await text("read_skill", { name: "plain-style", file: "extra.md" });
  await text("read_skill", { name: "plain-style" });
  const { openSession } =
    await import("../packages/server/src/session-state.ts");
  const state = (await openSession(root, "one")).state;
  assert.ok(state.inContext["skill:plain-style"].tokens > 1);
});

test("damaged state throws and JSON lines report parse errors", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "mcp-session-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { createHash } = await import("node:crypto");
  const path = join(
    root,
    `${createHash("sha256").update("broken").digest("hex")}.json`,
  );
  await writeFile(path, "not json");
  await assert.rejects(() =>
    createServer({ backend: backend().value, root, sessionId: "broken" }),
  );
  const outputs = [];
  await serve(
    {
      async handle(message) {
        return { message };
      },
    },
    ["{bad\n", JSON.stringify({ id: 9 })],
    {
      write(line) {
        outputs.push(JSON.parse(line));
      },
    },
  );
  assert.equal(outputs[0].error.code, -32700);
  assert.equal(outputs[1].message.id, 9);
});

test("concurrent messages are handled one at a time", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "mcp-session-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let active = 0;
  let maximum = 0;
  const b = backend({
    async search() {
      active += 1;
      maximum = Math.max(maximum, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      return "done";
    },
  });
  const server = await createServer({
    backend: b.value,
    root,
    sessionId: "queue",
  });
  const message = (id) => ({
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name: "search", arguments: { query: "test" } },
  });
  const responses = await Promise.all([
    server.handle(message(1)),
    server.handle(message(2)),
  ]);
  assert.deepEqual(
    responses.map((response) => response.id),
    [1, 2],
  );
  assert.equal(maximum, 1);
});

test("code mode validates, authorizes, and counts only returned definitions", async (t) => {
  const { root, server, text, b } = await setup(t, "one", { codeMode: true });
  const { openSession } =
    await import("../packages/server/src/session-state.ts");
  const loaded = JSON.parse(await text("load", { name: "pack" }));
  assert.equal(loaded.items[0].shown, itemTool.shown);
  assert.equal(
    (await openSession(root, "one")).state.inContext["tool:alpha/format_doc"]
      .tokens,
    Math.ceil([...itemTool.shown].length / 4),
  );
  assert.match(await text("look_up_tool", { name: 3 }), /string/);
  assert.match(await text("look_up_tool", { name: "other" }), /not loaded/);
  assert.match(await text("run_script", { script: 5 }), /string/);
  await text("look_up_tool", { name: "format_doc" });
  assert.ok(
    (await openSession(root, "one")).state.inContext["tool:alpha/format_doc"]
      .tokens > 0,
  );
  await text("unload", {});
  assert.ok(
    (await openSession(root, "one")).state.inContext["tool:alpha/format_doc"],
  );
  const noHandlers = await createServer({
    root,
    sessionId: "no-handlers",
    codeMode: true,
    backend: { ...b.value, runScript: undefined },
  });
  const list = await noHandlers.handle({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/list",
  });
  assert.equal(list.result.tools.length, 6);
});

test("scripts use the checked session tool callback", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "mcp-session-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let callback;
  const b = backend({
    async runScript(a, run) {
      callback = run;
      return run(a.script, {});
    },
  });
  const server = await createServer({
    root,
    sessionId: "script",
    backend: b.value,
    codeMode: true,
  });
  const call = async (name, args) =>
    (
      await server.handle({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      })
    ).result;
  await call("load", { name: "pack" });
  assert.match(
    (await call("run_script", { script: "other" })).content[0].text,
    /not loaded/,
  );
  assert.equal(
    (await call("run_script", { script: "format_doc" })).isError,
    undefined,
  );
  await assert.rejects(() => callback("format_doc", {}), /not loaded/);
  assert.equal(b.calls.filter(([name]) => name === "runTool").length, 1);
});

test("skill context counts belt instructions and distinct files without shrinking", async (t) => {
  const { estimateItemSize } =
    await import("../packages/core/src/item-size.ts");
  const { openSession } =
    await import("../packages/server/src/session-state.ts");
  const { text, root, b } = await setup(t);
  b.value.readSkill = async (_name, file) =>
    file === "extra.md" ? "Supplementary text here" : "Instructions text here";
  await text("load", { name: "pack" });
  await text("read_skill", { name: "plain-style" });
  await text("read_skill", { name: "plain-style", file: "extra.md" });
  const expected = [
    itemSkill.shown,
    "Instructions text here",
    "Supplementary text here",
  ].join("");
  const expectedTokens = estimateItemSize(expected);
  assert.equal(
    (await openSession(root, "one")).state.inContext["skill:plain-style"]
      .tokens,
    expectedTokens,
  );
  b.value.readSkill = async () => "x";
  await text("read_skill", { name: "plain-style", file: "extra.md" });
  await text("unload", {});
  assert.equal(
    (await openSession(root, "one")).state.inContext["skill:plain-style"]
      .tokens,
    expectedTokens,
  );
});

test("nested corrupt states fail on open", async (t) => {
  const { createHash } = await import("node:crypto");
  const { openSession } =
    await import("../packages/server/src/session-state.ts");
  const root = await mkdtemp(join(tmpdir(), "mcp-session-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(
    root,
    `${createHash("sha256").update("bad").digest("hex")}.json`,
  );
  for (const value of [
    { loads: { pack: null }, inContext: {} },
    {
      loads: { pack: [{ kind: "belt", name: "x", shown: "x" }] },
      inContext: {},
    },
    { loads: {}, inContext: { x: { kind: "tool", name: "x", tokens: -1 } } },
    { loads: {}, inContext: {}, contextParts: { x: { file: "bad" } } },
  ]) {
    await writeFile(path, JSON.stringify(value));
    await assert.rejects(
      () => openSession(root, "bad"),
      /invalid session state/,
    );
  }
});

test("same-session instances see current loads and authorization", async (t) => {
  const { root, server, text, b } = await setup(t);
  const other = await createServer({
    root,
    sessionId: "one",
    backend: b.value,
  });
  const call = async (target, name, args = {}) =>
    (
      await target.handle({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      })
    ).result;
  await Promise.all([
    text("load", { name: "pack" }),
    call(other, "load", { name: "other" }),
  ]);
  assert.match((await call(server, "status")).content[0].text, /pack/);
  assert.match((await call(server, "status")).content[0].text, /other/);
  await call(other, "unload", { name: "pack" });
  assert.match(
    (await call(server, "run_tool", { name: "format_doc", arguments: {} }))
      .content[0].text,
    /not loaded/,
  );
});

test("stream framing supports split and combined lines and a final partial line", async () => {
  const output = [];
  await serve(
    {
      async handle(m) {
        return m;
      },
    },
    ['{"id":', '1}\n{"id":2}\n{"id":', "3}"],
    {
      write(x) {
        output.push(JSON.parse(x));
      },
    },
  );
  assert.deepEqual(output, [{ id: 1 }, { id: 2 }, { id: 3 }]);
});

test("omitted call arguments default to an object but invalid values fail", async (t) => {
  const { server } = await setup(t);
  const call = (params) =>
    server.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params });
  assert.equal((await call({ name: "status" })).result.isError, undefined);
  assert.equal(
    (await call({ name: "status", arguments: null })).result.isError,
    true,
  );
});

test("exact tool named tool takes precedence over the alias", async (t) => {
  const { text, b } = await setup(t);
  b.value.load = async () => ({
    status: "loaded",
    items: [
      itemTool,
      { kind: "tool", server: "alpha", name: "tool", shown: "tool" },
    ],
  });
  await text("load", { name: "pack" });
  await text("run_tool", { name: "tool", arguments: {} });
  assert.equal(
    b.calls.filter(([name]) => name === "runTool").at(-1)[1],
    "tool",
  );
});

test("session lock coordinates separate processes", async (t) => {
  const { spawn } = await import("node:child_process");
  const root = await mkdtemp(join(tmpdir(), "s-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const moduleUrl = new URL(
    "../packages/server/src/session-state.ts",
    import.meta.url,
  ).href;
  const source = `import { withSession } from ${JSON.stringify(moduleUrl)};
    await withSession(process.argv[1], "shared", async (s) => {
      process.stdout.write("locked\\n");
      await new Promise(resolve => process.stdin.once("data", resolve));
      s.state.loads.first = [{ kind: "tool", server: "alpha", name: "first", shown: "first" }];
      await s.save();
    });`;
  const child = spawn(
    process.execPath,
    ["--experimental-strip-types", "--input-type=module", "-e", source, root],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  const ended = new Promise((resolve, reject) => {
    let errors = "";
    child.stderr.on("data", (data) => {
      errors += data;
    });
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(errors)),
    );
  });
  await new Promise((resolve, reject) => {
    child.stdout.once("data", resolve);
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code !== 0) reject(new Error("child failed before locking"));
    });
  });
  let requestFinished = false;
  let operation;
  try {
    const b = backend();
    const server = await createServer({
      root,
      sessionId: "shared",
      backend: b.value,
    });
    operation = server
      .handle({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "load", arguments: { name: "other" } },
      })
      .then((result) => {
        requestFinished = true;
        return result;
      });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(
      requestFinished,
      false,
      "the second process waits for the lock",
    );
  } finally {
    child.stdin.end("release\n");
  }
  await operation;
  await ended;
  const { openSession } =
    await import("../packages/server/src/session-state.ts");
  assert.deepEqual(
    Object.keys((await openSession(root, "shared")).state.loads).sort(),
    ["first", "other"],
  );
});

test("session lock owner writes retry transient permission errors", async (t) => {
  const { mkdir, readFile, rename } = await import("node:fs/promises");
  const { writeLockOwner } =
    await import("../packages/server/src/session-state.ts");
  const root = await mkdtemp(join(tmpdir(), "mcp-session-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const lock = join(root, "shared.lock");
  await mkdir(lock);
  const owner = {
    pid: process.pid,
    startedAt: new Date().toISOString(),
    heartbeatAt: Date.now(),
  };
  let attempts = 0;
  await writeLockOwner(lock, owner, async (source, destination) => {
    attempts += 1;
    if (attempts === 1) {
      const error = new Error("temporary permission error");
      error.code = "EPERM";
      throw error;
    }
    await rename(source, destination);
  });
  assert.equal(attempts, 2);
  assert.deepEqual(
    JSON.parse(await readFile(join(lock, "owner.json"), "utf8")),
    owner,
  );
});

test("session lock child is released when server setup fails", async (t) => {
  const { createHash } = await import("node:crypto");
  const { spawn } = await import("node:child_process");
  const root = await mkdtemp(join(tmpdir(), "s-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const moduleUrl = new URL(
    "../packages/server/src/session-state.ts",
    import.meta.url,
  ).href;
  const source = `import { withSession } from ${JSON.stringify(moduleUrl)};
    await withSession(process.argv[1], "shared", async (s) => {
      process.stdout.write("locked\\n");
      await new Promise(resolve => process.stdin.once("data", resolve));
      await s.save();
    });`;
  const child = spawn(
    process.execPath,
    ["--experimental-strip-types", "--input-type=module", "-e", source, root],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  t.after(() => child.kill());
  const ended = new Promise((resolve, reject) => {
    let errors = "";
    child.stderr.on("data", (data) => {
      errors += data;
    });
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(errors)),
    );
  });
  await new Promise((resolve, reject) => {
    child.stdout.once("data", resolve);
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code !== 0) reject(new Error("child failed before locking"));
    });
  });
  const path = join(
    root,
    `${createHash("sha256").update("shared").digest("hex")}.json`,
  );
  await writeFile(path, "not json");
  try {
    await assert.rejects(() =>
      createServer({ root, sessionId: "shared", backend: backend().value }),
    );
  } finally {
    child.stdin.end("release\n");
  }
  await ended;
});

test("a session with a dead lock owner fails promptly with the stale lock identity", async (t) => {
  const { createHash } = await import("node:crypto");
  const { mkdir, writeFile } = await import("node:fs/promises");
  const { withSession } =
    await import("../packages/server/src/session-state.ts");
  const root = await mkdtemp(join(tmpdir(), "mcp-session-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const lock = join(
    root,
    `${createHash("sha256").update("stale").digest("hex")}.lock`,
  );
  await mkdir(lock);
  await writeFile(
    join(lock, "owner.json"),
    JSON.stringify({
      pid: 99999999,
      startedAt: "2026-12-30T00:00:00.000Z",
      heartbeatAt: Date.now(),
    }),
  );
  await assert.rejects(
    () => withSession(root, "stale", async () => "unreachable"),
    /stale session lock .* owned by pid 99999999/,
  );
});

test("a session with an expired lock heartbeat reports the owner instead of waiting", async (t) => {
  const { createHash } = await import("node:crypto");
  const { mkdir, utimes, writeFile } = await import("node:fs/promises");
  const { withSession } =
    await import("../packages/server/src/session-state.ts");
  const root = await mkdtemp(join(tmpdir(), "mcp-session-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const lock = join(
    root,
    `${createHash("sha256").update("expired").digest("hex")}.lock`,
  );
  await mkdir(lock);
  const ownerPath = join(lock, "owner.json");
  await writeFile(
    ownerPath,
    JSON.stringify({
      pid: process.pid,
      startedAt: "2026-12-30T00:00:00.000Z",
      heartbeatAt: Date.now() - 31_000,
    }),
  );
  const expiredAt = new Date(Date.now() - 31_000);
  await utimes(ownerPath, expiredAt, expiredAt);
  await assert.rejects(
    () => withSession(root, "expired", async () => "unreachable"),
    /stale session lock .* heartbeat expired/,
  );
});

test("run_tool preserves error and non-text MCP results", async (t) => {
  const { b, result, text } = await setup(t);
  await text("load", { name: "pack" });
  for (const expected of [
    {
      content: [{ type: "text", text: "denied" }],
      isError: true,
      _meta: { reason: "test" },
    },
    {
      content: [{ type: "image", data: "YWJj", mimeType: "image/png" }],
      structuredContent: { ok: true },
    },
  ]) {
    b.value.runTool = async () => expected;
    assert.deepEqual(
      await result("run_tool", { name: "format_doc", arguments: {} }),
      expected,
    );
  }
});

test("same-named tools keep server identity through loads, lookups, scripts and context", async (t) => {
  const { b, result, text, root } = await setup(t, "one", { codeMode: true });
  const items = ["alpha", "beta"].map((server) => ({
    kind: "tool",
    server,
    name: "search",
    shown: server,
  }));
  b.value.load = async (name) => ({
    status: "loaded",
    items: name === "both" ? items : [items[1]],
  });
  let lookup;
  b.value.lookUpTool = async (a) => {
    lookup = a;
    return a.server;
  };
  b.value.runScript = async (a, run) => run(a.script, {});
  const response = JSON.parse(await text("load", { name: "both" }));
  assert.deepEqual(
    response.items.map((item) => item.name),
    ["alpha/search", "beta/search"],
  );
  assert.match(
    await text("run_tool", { name: "search", arguments: {} }),
    /ambiguous/,
  );
  await result("run_tool", { name: "alpha/search", arguments: {} });
  await result("run_script", { script: "beta/search" });
  assert.deepEqual(
    b.calls.filter((c) => c[0] === "runTool").map((c) => c[3]),
    ["alpha", "beta"],
  );
  await text("look_up_tool", { name: "alpha/search" });
  assert.deepEqual(lookup, { name: "search", server: "alpha" });
  await text("look_up_tool", { name: "beta/search" });
  const { openSession } =
    await import("../packages/server/src/session-state.ts");
  let state = (await openSession(root, "one")).state;
  assert.ok(
    state.inContext["tool:alpha/search"] && state.inContext["tool:beta/search"],
  );
  await text("load", { name: "beta-only" });
  await text("unload", { name: "both" });
  assert.match(
    await text("run_tool", { name: "alpha/search", arguments: {} }),
    /not loaded/,
  );
  await result("run_tool", { name: "beta/search", arguments: {} });
  state = (await openSession(root, "one")).state;
  assert.ok(
    state.inContext["tool:alpha/search"] && state.inContext["tool:beta/search"],
  );
});

test("ordinary tool loads count each server-qualified item once", async (t) => {
  const { b, text, root } = await setup(t);
  b.value.load = async (name) => ({
    status: "loaded",
    items:
      name === "first"
        ? [{ kind: "tool", server: "a", name: "search", shown: "12345" }]
        : [
            { kind: "tool", server: "a", name: "search", shown: "12345" },
            { kind: "tool", server: "b", name: "search", shown: "123456789" },
          ],
  });
  await text("load", { name: "first" });
  await text("load", { name: "both" });
  const { openSession } =
    await import("../packages/server/src/session-state.ts");
  const state = (await openSession(root, "one")).state;
  assert.equal(state.inContext["tool:a/search"].tokens, 2);
  assert.equal(state.inContext["tool:b/search"].tokens, 3);
  assert.equal(
    Object.values(state.inContext).reduce((sum, item) => sum + item.tokens, 0),
    5,
  );
});

test("skill parts use code points and round once while retaining resident context", async (t) => {
  const { b, text, root } = await setup(t);
  b.value.load = async () => ({
    status: "loaded",
    items: [{ kind: "skill", name: "s", shown: "😀" }],
  });
  b.value.readSkill = async () => "x";
  await text("load", { name: "belt" });
  await text("read_skill", { name: "s" });
  await text("read_skill", { name: "s", file: "a" });
  const { openSession } =
    await import("../packages/server/src/session-state.ts");
  assert.equal(
    (await openSession(root, "one")).state.inContext["skill:s"].tokens,
    1,
  );
  b.value.readSkill = async () => "";
  await text("read_skill", { name: "s", file: "a" });
  await text("unload", {});
  assert.equal(
    (await openSession(root, "one")).state.inContext["skill:s"].tokens,
    1,
  );
});

test("protocol metadata is separate from tool arguments", async (t) => {
  const { server } = await setup(t);
  const response = await server.handle({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "status", _meta: { progressToken: 1 } },
  });
  assert.equal(response.result.isError, undefined);
});

test("session lock is released after an operation throws", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "mcp-session-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { withSession } =
    await import("../packages/server/src/session-state.ts");
  await assert.rejects(
    () =>
      withSession(root, "shared", async () => {
        throw new Error("failed operation");
      }),
    /failed operation/,
  );
  assert.equal(
    await withSession(root, "shared", async () => "available"),
    "available",
  );
});

test("only EPERM for an existing session lock is treated as contention", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "mcp-session-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const lock = join(root, "session.lock");
  await mkdir(lock);
  const { isSessionLockContention } =
    await import("../packages/server/src/session-state.ts");
  const eperm = Object.assign(new Error("operation not permitted"), {
    code: "EPERM",
  });
  assert.equal(await isSessionLockContention(eperm, lock), true);
  assert.equal(
    await isSessionLockContention(eperm, join(root, "missing.lock")),
    false,
  );
  assert.equal(
    await isSessionLockContention(
      Object.assign(new Error(), { code: "EACCES" }),
      lock,
    ),
    false,
  );
});

test("session owner updates retry transient Windows rename errors", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "mcp-session-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const lock = join(root, "session.lock");
  await mkdir(lock);
  const { writeLockOwner } =
    await import("../packages/server/src/session-state.ts");
  await writeLockOwner(lock, {
    pid: process.pid,
    startedAt: new Date().toISOString(),
    heartbeatAt: 1,
  });
  let attempts = 0;
  await writeLockOwner(
    lock,
    { pid: process.pid, startedAt: new Date().toISOString(), heartbeatAt: 2 },
    async (...paths) => {
      attempts += 1;
      if (attempts === 1) {
        throw Object.assign(new Error("sharing violation"), { code: "EPERM" });
      }
      await rename(...paths);
    },
  );
  assert.equal(attempts, 2);
  assert.equal(
    JSON.parse(await readFile(join(lock, "owner.json"), "utf8")).heartbeatAt,
    2,
  );
});

test("session owner reads retry transient Windows access errors", async () => {
  const { readLockOwner } =
    await import("../packages/server/src/session-state.ts");
  let attempts = 0;
  const owner = await readLockOwner("session.lock", async () => {
    attempts += 1;
    if (attempts === 1) {
      throw Object.assign(new Error("sharing violation"), { code: "EPERM" });
    }
    return JSON.stringify({
      pid: process.pid,
      startedAt: "2026-12-30T00:00:00.000Z",
      heartbeatAt: 2,
    });
  });
  assert.equal(attempts, 2);
  assert.deepEqual(owner, {
    pid: process.pid,
    startedAt: "2026-12-30T00:00:00.000Z",
    heartbeatAt: 2,
  });
});

test("a long session operation does not time out another instance", async (t) => {
  const { createHash } = await import("node:crypto");
  const { readFile } = await import("node:fs/promises");
  const root = await mkdtemp(join(tmpdir(), "mcp-session-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { withSession } =
    await import("../packages/server/src/session-state.ts");
  let release;
  let entered;
  const ready = new Promise((resolve) => {
    entered = resolve;
  });
  const held = withSession(root, "shared", async () => {
    entered();
    await new Promise((resolve) => {
      release = resolve;
    });
  });
  await ready;
  const ownerPath = join(
    root,
    `${createHash("sha256").update("shared").digest("hex")}.lock`,
    "owner.json",
  );
  const initialHeartbeat = JSON.parse(
    await readFile(ownerPath, "utf8"),
  ).heartbeatAt;
  let settled = false;
  const waiting = withSession(root, "shared", async () => "available").finally(
    () => {
      settled = true;
    },
  );
  try {
    const deadline = Date.now() + 15_000;
    let heartbeatAt = initialHeartbeat;
    while (heartbeatAt <= initialHeartbeat && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      heartbeatAt = JSON.parse(await readFile(ownerPath, "utf8")).heartbeatAt;
    }
    assert.ok(heartbeatAt > initialHeartbeat, "session heartbeat advanced");
    assert.equal(settled, false);
  } finally {
    release();
    await held;
    await waiting;
  }
  assert.equal(await waiting, "available");
});

test("code mode counts returned tool definitions once across repeated loads", async (t) => {
  const { b, text, root } = await setup(t, "one", { codeMode: true });
  const tool = { kind: "tool", server: "a", name: "x", shown: "x".repeat(400) };
  b.value.load = async () => ({ status: "loaded", items: [tool] });
  const result = JSON.parse(await text("load", { name: "first" }));
  assert.equal(result.items[0].shown, tool.shown);
  await text("load", { name: "second" });
  const { openSession } =
    await import("../packages/server/src/session-state.ts");
  const context = (await openSession(root, "one")).state.inContext;
  assert.equal(context["tool:a/x"].tokens, 100);
  assert.equal(Object.keys(context).length, 1);
});

test("session lock blocks competing requests across processes", async (t) => {
  const { spawn } = await import("node:child_process");
  const root = await mkdtemp(join(tmpdir(), "s-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const moduleUrl = new URL(
    "../packages/server/src/session-state.ts",
    import.meta.url,
  ).href;
  const source = `import { withSession } from ${JSON.stringify(moduleUrl)};
    await withSession(process.argv[1], "shared", async (s) => {
      process.stdout.write("locked\\n");
      await new Promise(resolve => process.stdin.once("data", resolve));
      s.state.loads.first = [{ kind: "tool", server: "alpha", name: "first", shown: "first" }];
      await s.save();
    });`;
  const child = spawn(
    process.execPath,
    ["--experimental-strip-types", "--input-type=module", "-e", source, root],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  t.after(() => child.kill());
  const ended = new Promise((resolve, reject) => {
    let errors = "";
    child.stderr.on("data", (data) => {
      errors += data;
    });
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(errors)),
    );
  });
  await new Promise((resolve, reject) => {
    child.stdout.once("data", resolve);
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code !== 0) reject(new Error("child failed before locking"));
    });
  });
  const b = backend();
  const server = await createServer({
    root,
    sessionId: "shared",
    backend: b.value,
  });
  let requestFinished = false;
  const request = server
    .handle({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "load", arguments: { name: "other" } },
    })
    .then((result) => {
      requestFinished = true;
      return result;
    });
  try {
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(
      requestFinished,
      false,
      "the second process waits for the lock",
    );
  } finally {
    child.stdin.end("release\n");
    await request;
    await ended;
  }
  const { openSession } =
    await import("../packages/server/src/session-state.ts");
  assert.deepEqual(
    Object.keys((await openSession(root, "shared")).state.loads).sort(),
    ["first", "other"],
  );
});
