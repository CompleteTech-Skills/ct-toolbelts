import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { promisify } from "node:util";

const serverPath = "experiments/stdio-list-probe.ts";

function startProbe(t) {
  const child = spawn(
    process.execPath,
    ["--experimental-strip-types", serverPath],
    {
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  const lines = createInterface({ input: child.stdout });
  const closed = once(child, "close");
  t.after(() => cleanup({ child, lines, closed }));
  const messages = [];
  const waiters = [];
  let stderr = "";

  lines.on("line", (line) => {
    const message = JSON.parse(line);
    const waiterIndex = waiters.findIndex((waiter) =>
      waiter.predicate(message),
    );
    if (waiterIndex >= 0) waiters.splice(waiterIndex, 1)[0].resolve(message);
    else messages.push(message);
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });

  function take(predicate, description) {
    const index = messages.findIndex(predicate);
    if (index >= 0) return Promise.resolve(messages.splice(index, 1)[0]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = waiters.findIndex((waiter) => waiter.resolve === resolve);
        if (index >= 0) waiters.splice(index, 1);
        reject(
          new Error(`Timed out waiting for ${description}; stderr: ${stderr}`),
        );
      }, 2000);
      waiters.push({
        predicate,
        resolve: (message) => {
          clearTimeout(timer);
          resolve(message);
        },
      });
    });
  }

  let nextId = 1;
  async function request(method, params = {}) {
    const id = nextId++;
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
    );
    const response = await take(
      (message) => message.id === id,
      `${method} response ${id}`,
    );
    assert.equal(response.jsonrpc, "2.0");
    assert.equal(response.id, id);
    assert.equal(response.error, undefined, JSON.stringify(response.error));
    return response.result;
  }

  async function notification(method, params = {}) {
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`,
    );
  }

  async function changed(method) {
    return take(
      (message) => message.method === method,
      `${method} notification`,
    );
  }

  function pending(method) {
    return messages.some((message) => message.method === method);
  }

  return {
    child,
    changed,
    closed,
    get stderr() {
      return stderr;
    },
    notification,
    pending,
    request,
    take,
  };
}

async function waitForClose(closed, description, timeoutMs = 2000) {
  let timer;
  try {
    return await Promise.race([
      closed,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Timed out waiting for ${description}`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function cleanup({ child, lines, closed }) {
  child.stdin.end();
  lines.close();
  const timer = setTimeout(() => child.kill("SIGKILL"), 500);
  try {
    return await waitForClose(closed, "child close during cleanup");
  } finally {
    clearTimeout(timer);
  }
}

function beginInitialize(client, protocolVersion) {
  return client.request("initialize", {
    protocolVersion,
    capabilities: {},
    clientInfo: { name: "offline-probe-test", version: "1.0.0" },
  });
}

async function initialize(client) {
  const result = await beginInitialize(client, "2025-06-18");
  assert.equal(result.serverInfo.name, "stdio-list-probe");
  assert.equal(result.protocolVersion, "2025-06-18");
  await client.notification("notifications/initialized");
}

async function callTool(client, name) {
  return client.request("tools/call", { name, arguments: {} });
}

async function close(client) {
  await client.request("shutdown");
  await client.notification("exit");
  client.child.stdin.end();
  const [code] = await waitForClose(
    client.closed,
    "child close after shutdown",
  );
  assert.equal(code, 0);
  return client.stderr;
}

for (const version of ["1999-01-01", "2026-07-28"]) {
  test(`initialize offers a supported handshake instead of ${version}`, async (t) => {
    const client = startProbe(t);
    const result = await beginInitialize(client, version);
    assert.equal(result.protocolVersion, "2025-11-25");
  });
}

test("ping returns an empty result before notifications/initialized", async (t) => {
  const client = startProbe(t);
  const result = await beginInitialize(client, "2025-11-25");
  assert.equal(result.protocolVersion, "2025-11-25");
  assert.deepEqual(await client.request("ping"), {});
});

test("refresh sequence reports independent tool and skill list changes", async (t) => {
  const client = startProbe(t);
  await initialize(client);

  let result = await client.request("tools/list");
  assert.deepEqual(
    result.tools.map((tool) => tool.name),
    [
      "add_dummy_tool",
      "remove_dummy_tool",
      "add_dummy_skill",
      "remove_dummy_skill",
    ],
  );
  result = await client.request("resources/list");
  assert.deepEqual(result.resources, []);

  result = await callTool(client, "add_dummy_tool");
  assert.equal(result.content[0].text, "dummy tool added");
  await client.changed("notifications/tools/list_changed");
  result = await client.request("tools/list");
  assert.deepEqual(
    result.tools.map((tool) => tool.name),
    [
      "add_dummy_tool",
      "remove_dummy_tool",
      "add_dummy_skill",
      "remove_dummy_skill",
      "dummy_tool",
    ],
  );
  result = await callTool(client, "add_dummy_tool");
  assert.equal(result.content[0].text, "dummy tool already present");
  assert.equal(client.pending("notifications/tools/list_changed"), false);

  result = await callTool(client, "add_dummy_skill");
  assert.equal(result.content[0].text, "dummy skill added");
  await client.changed("notifications/resources/list_changed");
  result = await client.request("resources/list");
  assert.deepEqual(
    result.resources.map((resource) => resource.uri),
    ["skill://dummy/SKILL.md"],
  );
  assert.match(result.resources[0].description, /SKILL\.md/);
  result = await client.request("resources/read", {
    uri: "skill://dummy/SKILL.md",
  });
  assert.match(
    result.contents[0].text,
    /synthetic resource represents a skill/,
  );
  result = await callTool(client, "add_dummy_skill");
  assert.equal(result.content[0].text, "dummy skill already present");
  assert.equal(client.pending("notifications/resources/list_changed"), false);

  result = await callTool(client, "remove_dummy_tool");
  assert.equal(result.content[0].text, "dummy tool removed");
  await client.changed("notifications/tools/list_changed");
  result = await callTool(client, "remove_dummy_tool");
  assert.equal(result.content[0].text, "dummy tool already absent");

  result = await callTool(client, "remove_dummy_skill");
  assert.equal(result.content[0].text, "dummy skill removed");
  await client.changed("notifications/resources/list_changed");
  result = await callTool(client, "remove_dummy_skill");
  assert.equal(result.content[0].text, "dummy skill already absent");

  assert.deepEqual(
    (await client.request("tools/list")).tools.map((tool) => tool.name),
    [
      "add_dummy_tool",
      "remove_dummy_tool",
      "add_dummy_skill",
      "remove_dummy_skill",
    ],
  );
  assert.deepEqual((await client.request("resources/list")).resources, []);
  const stderr = await close(client);
  assert.match(stderr, /tools\/list/);
  assert.match(stderr, /resources\/list/);
  assert.match(stderr, /tools\/call/);
  assert.match(stderr, /notifications\/initialized/);
  assert.match(stderr, /shutdown/);
  assert.match(stderr, /exit/);
  assert.match(stderr, /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/);
});

test("no-refresh sequence leaves the changed list unrequested until shutdown", async (t) => {
  const client = startProbe(t);
  await initialize(client);
  await callTool(client, "add_dummy_tool");
  await client.changed("notifications/tools/list_changed");
  const stderr = await close(client);

  const entries = stderr.split("\n").filter(Boolean);
  const addIndex = entries.findIndex(
    (entry) => entry.includes("tools/call") && entry.includes("add_dummy_tool"),
  );
  const shutdownIndex = entries.findIndex((entry) =>
    entry.includes("shutdown"),
  );
  assert.ok(addIndex >= 0 && shutdownIndex > addIndex);
  assert.equal(
    entries
      .slice(addIndex + 1, shutdownIndex)
      .some((entry) => /method=tools\/list(?:\s|$)/.test(entry)),
    false,
  );
  assert.match(stderr, /notifications\/tools\/list_changed/);
});

test("stdin EOF ends an initialized MCP session successfully", async (t) => {
  const client = startProbe(t);
  await initialize(client);
  assert.equal((await client.request("tools/list")).tools.length, 4);
  client.child.stdin.end();
  const [code, signal] = await waitForClose(
    client.closed,
    "child close after stdin EOF",
  );
  assert.equal(code, 0);
  assert.equal(signal, null);
});

test("failed assertions clean up the probe and let the test runner exit", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "stdio-probe-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = await readFile("test/stdio-list-probe.test.mjs", "utf8");
  const altered = source.replace(
    /(assert\.equal\(\s*result\.serverInfo\.name,\s*)(["'])stdio-list-probe\2/,
    '$1"wrong-name"',
  );
  assert.notEqual(
    altered,
    source,
    "could not locate the server name assertion to mutate",
  );
  const fixture = join(dir, "failure.test.mjs");
  await writeFile(fixture, altered);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  await assert.rejects(
    promisify(execFile)(
      process.execPath,
      [
        "--experimental-strip-types",
        "--test",
        "--test-concurrency=1",
        "--test-name-pattern=refresh sequence",
        fixture,
      ],
      { timeout: 4000, env },
    ),
    (error) => {
      assert.equal(error.code, 1);
      assert.equal(error.killed, false);
      assert.match(error.stdout, /wrong-name/);
      return true;
    },
  );
});

test(
  "a child that ignores EOF times out before cleanup forcibly terminates it",
  { timeout: 5000 },
  async (t) => {
    const child = spawn(
      process.execPath,
      ["-e", "process.stdin.resume(); setInterval(() => {}, 1000)"],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    t.after(() => {
      if (child.exitCode === null && child.signalCode === null)
        child.kill("SIGKILL");
    });
    const lines = createInterface({ input: child.stdout });
    const closed = once(child, "close");
    child.stdin.end();
    await assert.rejects(
      waitForClose(closed, "child close after stdin EOF", 50),
      /Timed out waiting for child close after stdin EOF/,
    );
    const [code, signal] = await cleanup({ child, lines, closed });
    assert.equal(code, null);
    assert.equal(signal, "SIGKILL");
  },
);
