import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { fixedTools } from "../packages/server/src/mcp-server.ts";

const plugin = fileURLToPath(
  new URL("../packages/adapters/hermes/plugin", import.meta.url),
);
const runner = fileURLToPath(
  new URL("./fixtures/hermes-plugin.py", import.meta.url),
);
const python = ["python3", "python"].find(
  (name) =>
    spawnSync(name, ["-c", "import sys; assert sys.version_info >= (3, 9)"])
      .status === 0,
);
const skip = python ? false : "Python 3.9 or later is needed";

async function run(t, answers, steps) {
  const home = await mkdtemp(join(tmpdir(), "ct-hermes-"));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5 }));
  const child = spawn(python, ["-B", runner, plugin, JSON.stringify(answers)], {
    env: {
      ...process.env,
      PATH: `${dirname(process.execPath)}${process.platform === "win32" ? ";" : ":"}${process.env.PATH}`,
      HOME: home,
      XDG_DATA_HOME: home,
      LOCALAPPDATA: home,
      CT_TOOLBELTS_COMMAND: "",
    },
    stdio: ["pipe", "pipe", "inherit"],
  });
  let out = "";
  child.stdout.on("data", (data) => (out += data));
  child.stdin.end(JSON.stringify(steps));
  await new Promise((resolve) => child.on("close", resolve));
  return JSON.parse(out);
}
const chat = (conversation_id) => ({ conversation_id, session_id: "part 2" });

test("the plugin lists the same tools as the server", async () => {
  const listed = JSON.parse(await readFile(join(plugin, "tools.json"), "utf8"));
  assert.deepEqual(
    listed,
    fixedTools(false).map(({ name, description, inputSchema }) => ({
      name,
      description,
      inputSchema,
    })),
  );
});

test(
  "each Hermes chat gets its own process, and its answers stay there",
  { skip },
  async (t) => {
    const search = { tool: "search", args: { query: "pdf", type: "belt" } };
    const { asked, results, processes } = await run(
      t,
      ["Yes, for this session", "No"],
      [
        { ...search, context: chat("one") },
        { ...search, context: chat("one") },
        { ...search, context: chat("two") },
        { tool: "status", context: {} },
      ],
    );
    assert.equal(processes, 2);
    assert.equal(asked.length, 2); // chat one is not asked twice, chat two is asked
    assert.ok(asked[0].choices.includes("Yes, always"));
    assert.doesNotMatch(results[1].result, /did not allow/);
    assert.match(results[2].result, /did not allow/);
    assert.match(results[3].error, /conversation could not be identified/);
  },
);

test(
  "no answer, a crash or nobody there is never a yes in Hermes",
  { skip },
  async (t) => {
    const steps = [
      { tool: "search", args: { query: "pdf" }, context: chat("one") },
    ];
    await Promise.all(
      [[null], ["crash"], ["nobody"]].map(async (answers) => {
        const { results } = await run(t, answers, steps);
        assert.match(results[0].result, /Nothing was searched/);
      }),
    );
  },
);
