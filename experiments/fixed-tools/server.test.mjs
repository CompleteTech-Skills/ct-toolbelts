import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";

const server = fileURLToPath(new URL("./server.ts", import.meta.url));

const start = async (t, env = {}) => {
  const child = spawn(
    process.execPath,
    ["--experimental-strip-types", "--no-warnings", server],
    {
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "inherit"],
    },
  );
  t.after(() => child.kill("SIGKILL"));
  const waiting = new Map();
  const notices = [];
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    if (message.id === undefined) notices.push(message.method);
    else waiting.get(message.id)?.(message);
  });
  let next = 0;
  const request = (method, params = {}) =>
    new Promise((resolve) => {
      const id = ++next;
      waiting.set(id, resolve);
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
      );
    });
  const { instructions } = (
    await request("initialize", { protocolVersion: "2025-11-25" })
  ).result;
  const call = async (name, args = {}) => {
    const { result } = await request("tools/call", { name, arguments: args });
    return { text: result.content[0].text, failed: result.isError === true };
  };
  const list = async () =>
    (await request("tools/list")).result.tools.map((tool) => tool.name);
  return { call, list, notices, child, instructions };
};
const six = ["search", "load", "unload", "run_tool", "read_skill", "status"];

test("the list never changes, and a belt works from load to unload", async (t) => {
  const { call, list, notices } = await start(t);
  assert.deepEqual(await list(), six);
  assert.match(
    (await call("load", { name: "report-kit" })).text,
    /add_numbers\(a: number, b: number\)/,
  );
  assert.equal(
    (
      await call("run_tool", {
        name: "add_numbers",
        arguments: { a: 19, b: 23 },
      })
    ).text,
    "42",
  );
  assert.match(
    (await call("read_skill", { name: "house-style" })).text,
    /HERON/,
  );
  assert.match(
    (await call("unload", { name: "report-kit" })).text,
    /No longer available: add_numbers/,
  );
  for (const [tool, args] of [
    ["run_tool", { name: "add_numbers", arguments: { a: 1, b: 2 } }],
    ["read_skill", { name: "house-style" }],
  ]) {
    const refused = await call(tool, args);
    assert.ok(refused.failed);
    assert.match(refused.text, /not loaded/);
  }
  assert.deepEqual(await list(), six);
  assert.deepEqual(notices, []);
});

test("search always shows a belt that fits, and single items beside it", async (t) => {
  const { call } = await start(t);
  const search = async (args) => (await call("search", args)).text;
  assert.match(
    await search({ query: "finish a report" }),
    /^Belts.*\nbelt report-kit.*\nSingle items:/,
  );
  assert.match(
    await search({ query: "house style" }),
    /^Belts.*\nbelt report-kit/,
  );
  assert.match(
    await search({ query: "count words" }),
    /^Single items:\ntool count_words/,
  );
  assert.match(
    await search({ query: "report", type: "skill" }),
    /skill house-style/,
  );
  assert.match(await search({ query: "paint boats" }), /^Nothing found/);
});

test("unload without a name unloads everything", async (t) => {
  const { call } = await start(t);
  await call("load", { name: "report-kit" });
  await call("load", { name: "count_words" });
  assert.match((await call("unload")).text, /report-kit[^]*count_words/);
  assert.match((await call("status")).text, /^Loaded: nothing/);
  assert.equal((await call("unload")).text, "Nothing is loaded.");
});

test("wrong inputs name what is needed, and shared items stay loaded", async (t) => {
  const { call } = await start(t);
  await call("load", { name: "report-kit" });
  await call("load", { name: "add_numbers" });
  const wrong = await call("run_tool", {
    name: "add_numbers",
    arguments: { a: "1" },
  });
  assert.ok(wrong.failed);
  assert.match(wrong.text, /b \(number\): Second number/);
  assert.match(
    (await call("unload", { name: "report-kit" })).text,
    /Still loaded elsewhere: add_numbers/,
  );
  assert.equal(
    (await call("run_tool", { name: "add_numbers", arguments: { a: 1, b: 2 } }))
      .text,
    "3",
  );
});

test("run_tool accepts inputs sent as JSON text or under args", async (t) => {
  const { call } = await start(t);
  await call("load", { name: "add_numbers" });
  const inputs = { a: 2, b: 5 };
  assert.equal(
    (
      await call("run_tool", {
        name: "add_numbers",
        args: JSON.stringify(inputs),
      })
    ).text,
    "7",
  );
  assert.equal(
    (
      await call("run_tool", {
        name: "add_numbers",
        arguments: JSON.stringify(inputs),
      })
    ).text,
    "7",
  );
  assert.ok(
    (await call("run_tool", { name: "add_numbers", args: "not json" })).failed,
  );
});

test("unload says what else is still loaded, and the instructions fit Pi's limit", async (t) => {
  const { call, instructions } = await start(t);
  await call("load", { name: "add_numbers" });
  await call("load", { name: "make_title" });
  assert.match(
    (await call("unload", { name: "add_numbers" })).text,
    /Also still loaded: make_title/,
  );
  assert.ok(instructions.length <= 250 && !instructions.includes("\n"));
});

test("a new process finds the loaded belt, and unloaded text keeps counting", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "fixed-tools-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const env = { BELT_STATE: join(folder, "state.json") };
  const first = await start(t, env);
  await first.call("load", { name: "report-kit" });
  first.child.kill();
  const second = await start(t, env);
  assert.match((await second.call("status")).text, /Loaded: report-kit/);
  await second.call("unload", { name: "report-kit" });
  assert.match(
    (await second.call("status")).text,
    /still in the conversation: add_numbers, make_title, house-style/,
  );
});

test("with native names on, loaded tools join the list after a notice", async (t) => {
  const { call, list, notices } = await start(t, { BELT_NATIVE: "1" });
  await call("load", { name: "report-kit" });
  assert.deepEqual(notices, ["notifications/tools/list_changed"]);
  assert.deepEqual(await list(), [...six, "add_numbers", "make_title"]);
  assert.equal((await call("add_numbers", { a: 2, b: 2 })).text, "4");
  await call("unload", { name: "report-kit" });
  assert.deepEqual(await list(), six);
  assert.ok((await call("add_numbers", { a: 2, b: 2 })).failed);
});
