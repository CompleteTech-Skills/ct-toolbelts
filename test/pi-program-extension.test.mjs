import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import toolBelts from "../packages/adapters/pi/src/program-extension.ts";
import { startToolBelts } from "../packages/adapters/src/server-process.ts";

async function setup(t, o = {}) {
  const home = await mkdtemp(join(tmpdir(), "ct-pi-"));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5 }));
  const tools = new Map();
  const started = [];
  const servers = [];
  let shutdown;
  toolBelts(
    {
      on: (event, handler) => {
        assert.equal(event, "session_shutdown");
        shutdown = handler;
      },
      registerTool: (tool) => tools.set(tool.name, tool),
    },
    (options) => {
      started.push(options.args);
      const server = startToolBelts({
        ...options,
        ...(started.length === 1 && o.first ? { args: ["-e", o.first] } : {}),
        command: process.execPath,
        env: {
          ...process.env,
          HOME: home,
          XDG_DATA_HOME: home,
          LOCALAPPDATA: home,
        },
      });
      servers.push(server);
      return server;
    },
  );
  t.after(() => shutdown());
  const asked = [];
  const context = (session = "one") => ({
    hasUI: o.hasUI ?? true,
    sessionManager: { getSessionId: () => session },
    getContextUsage: () => ({ contextWindow: 200_000 }),
    ui: {
      async select(title, options) {
        asked.push({ title, options });
        return o.answer;
      },
    },
  });
  const call = async (name, params = {}, session) => {
    const result = await tools
      .get(`toolbelts_${name}`)
      .execute("1", params, undefined, undefined, context(session));
    return { text: result.content[0].text, isError: result.isError };
  };
  return { tools, started, servers, asked, call, shutdown: () => shutdown() };
}

test("Pi gets the six tools, a load score and one process per session", async (t) => {
  const p = await setup(t);
  assert.deepEqual(
    [...p.tools.keys()],
    ["search", "load", "unload", "run_tool", "read_skill", "status"].map(
      (name) => `toolbelts_${name}`,
    ),
  );
  assert.ok(
    [...p.tools.values()].every(({ exposure }) => exposure === "direct"),
  );
  assert.deepEqual(p.started, []); // nothing runs until a tool is used
  assert.match((await p.call("status")).text, /Load score: 0/);
  await p.call("status");
  await p.call("status", {}, "two");
  assert.deepEqual(
    p.started.map((args) => args.slice(args.indexOf("--session"))),
    ["one", "two"].map((id) => ["--session", id, "--context-window", "200000"]),
  );
  assert.ok((await p.call("run_tool", { name: "x", arguments: {} })).isError);
});

test("Pi's own dialog asks the person, and only a listed answer counts", async (t) => {
  for (const [answer, hasUI, expected, questions] of [
    ["No", true, /did not allow searching/, 1],
    [undefined, true, /Nothing was searched/, 1],
    ["Yes, whatever you like", true, /Nothing was searched/, 1],
    ["Yes, always", false, /Nothing was searched/, 0],
  ]) {
    const p = await setup(t, { answer, hasUI });
    assert.match((await p.call("search", { query: "pdf" })).text, expected);
    assert.equal(p.asked.length, questions);
    if (questions) {
      assert.match(p.asked[0].title, /wants to search for skills/);
      assert.ok(p.asked[0].options.includes("Yes, always"));
    }
  }
});

test("a Pi session goes on after its Tool Belts process stopped", async (t) => {
  // It answers the greeting and one call, and then it is gone.
  const p = await setup(t, {
    first: `let calls = 0;
      require("node:readline")
        .createInterface({ input: process.stdin })
        .on("line", (line) => {
          const { id } = JSON.parse(line);
          const result = { content: [{ type: "text", text: "first process" }] };
          process.stdout.write(
            JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n",
            () => { if (++calls === 2) process.exit(1); },
          );
        });`,
  });
  assert.equal((await p.call("status")).text, "first process");
  while (p.servers[0].running)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.match((await p.call("status")).text, /Load score: 0/);
  await p.call("status");
  assert.equal(p.started.length, 2); // and the new one is used again
  assert.deepEqual(p.started[0], p.started[1]);
});

test("a call after the process stopped fails instead of waiting", async () => {
  const server = startToolBelts({
    command: process.execPath,
    args: ["-e", "console.error('no luck'); process.exit(3)"],
  });
  await assert.rejects(
    server.call("status", {}),
    /Tool Belts stopped\. no luck/,
  );
  const missing = startToolBelts({ command: "ct-no-such-program", args: [] });
  await assert.rejects(missing.call("status", {}), /could not be started/);
});
