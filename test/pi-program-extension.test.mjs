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
      return startToolBelts({
        ...options,
        command: process.execPath,
        env: {
          ...process.env,
          HOME: home,
          XDG_DATA_HOME: home,
          LOCALAPPDATA: home,
        },
      });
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
  return { tools, started, asked, call, shutdown: () => shutdown() };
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
