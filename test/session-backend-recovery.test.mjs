import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createServer,
  fixedTools,
  ownToolTokens,
} from "../packages/server/src/mcp-server.ts";

const earlierTool = {
  kind: "tool",
  server: "sample",
  name: "earlier",
  shown: "tool earlier: An already loaded synthetic tool",
};
const recoveredSkill = {
  kind: "skill",
  name: "recovered-skill",
  shown: "skill recovered-skill: A skill loaded after retry",
};

test("fixed MCP interface recovers after an injected backend rejects once", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "session-backend-recovery-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  let rejectNextLoad = true;
  const searchCalls = [];
  const loadCalls = [];
  const statusSnapshots = [];
  const backend = {
    async search(args) {
      searchCalls.push(args);
      return `synthetic results for ${args.query}`;
    },
    async load(name) {
      loadCalls.push(name);
      if (name === "earlier") return { status: "loaded", items: [earlierTool] };
      if (name === "recover") {
        if (rejectNextLoad) {
          rejectNextLoad = false;
          throw new Error("synthetic backend failure");
        }
        return { status: "loaded", items: [recoveredSkill] };
      }
      throw new Error(`unexpected synthetic load: ${name}`);
    },
    async runTool() {
      return { content: [{ type: "text", text: "unused" }] };
    },
    async readSkill() {
      return "unused";
    },
    async status(state) {
      const names = Object.keys(state.loads).sort();
      statusSnapshots.push(names);
      return `Loaded: ${names.join(", ") || "nothing"}`;
    },
  };
  const server = await createServer({
    backend,
    root,
    sessionId: "recovery-session",
    codeMode: false,
  });
  const request = (id, name, args = {}) =>
    server.handle({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name, arguments: args },
    });
  const list = (id) =>
    server.handle({ jsonrpc: "2.0", id, method: "tools/list" });

  const before = await list("tools-before");
  const initialSearch = await request("search-initial", "search", {
    query: "earlier",
  });
  const initialLoad = await request("load-earlier", "load", {
    name: "earlier",
  });
  assert.equal(initialSearch.id, "search-initial");
  assert.match(initialSearch.result.content[0].text, /synthetic results/);
  assert.equal(initialLoad.id, "load-earlier");
  assert.equal(initialLoad.result.isError, undefined);
  assert.deepEqual(
    JSON.parse(initialLoad.result.content[0].text).items[0].name,
    "sample/earlier",
  );

  const searchRecovery = request("search-recovery", "search", {
    query: "recover",
  });
  const failedLoad = request("load-fails-once", "load", { name: "recover" });
  const statusBehindFailure = request("status-after-failure", "status");
  const retryLoad = request("load-retry", "load", { name: "recover" });
  const [recoverySearchResult, failedLoadResult, statusResult, retryResult] =
    await Promise.all([
      searchRecovery,
      failedLoad,
      statusBehindFailure,
      retryLoad,
    ]);

  assert.equal(recoverySearchResult.id, "search-recovery");
  assert.match(
    recoverySearchResult.result.content[0].text,
    /synthetic results for recover/,
  );
  assert.equal(failedLoadResult.id, "load-fails-once");
  assert.equal(failedLoadResult.result.isError, true);
  assert.match(
    failedLoadResult.result.content[0].text,
    /synthetic backend failure/,
  );
  assert.equal(statusResult.id, "status-after-failure");
  assert.equal(
    statusResult.result.content[0].text,
    `Loaded: earlier\nOwn tools: ${ownToolTokens(false)} tokens`,
  );
  assert.deepEqual(statusSnapshots, [["earlier"]]);

  assert.equal(retryResult.id, "load-retry");
  assert.equal(retryResult.result.isError, undefined);
  assert.deepEqual(JSON.parse(retryResult.result.content[0].text).items, [
    { ...recoveredSkill },
  ]);
  const after = await list("tools-after-recovery");
  assert.equal(after.id, "tools-after-recovery");
  assert.deepEqual(before.result.tools, fixedTools(false));
  assert.deepEqual(after.result.tools, before.result.tools);
  assert.deepEqual(
    after.result.tools.map((tool) => tool.name),
    ["search", "load", "unload", "run_tool", "read_skill", "status"],
  );

  const finalStatus = await request("status-after-retry", "status");
  assert.equal(finalStatus.id, "status-after-retry");
  assert.equal(
    finalStatus.result.content[0].text,
    `Loaded: earlier, recover\nOwn tools: ${ownToolTokens(false)} tokens`,
  );
  assert.deepEqual(statusSnapshots, [["earlier"], ["earlier", "recover"]]);
  assert.deepEqual(
    searchCalls.map(({ query }) => query),
    ["earlier", "recover"],
  );
  assert.deepEqual(loadCalls, ["earlier", "recover", "recover"]);
});
