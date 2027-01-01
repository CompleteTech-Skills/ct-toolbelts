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

const demoTool = {
  kind: "tool",
  server: "synthetic",
  name: "echo",
  shown: "tool echo(text): Echoes text",
};
const demoSkill = {
  kind: "skill",
  name: "demo-guide",
  shown: "skill demo-guide: Synthetic guide",
};

function makeBackend() {
  const calls = [];
  return {
    calls,
    backend: {
      async search(args) {
        calls.push(["search", structuredClone(args)]);
        return `Search result for ${args.query}`;
      },
      async load(name) {
        calls.push(["load", name]);
        if (name === "demo") {
          return {
            status: "loaded",
            items: [structuredClone(demoTool), structuredClone(demoSkill)],
          };
        }
        return {
          status: "refused",
          message: `Refused synthetic load: ${name}`,
        };
      },
      async unload(items) {
        calls.push([
          "unload",
          items.map((item) => `${item.kind}:${item.name}`).sort(),
        ]);
      },
      async runTool(server, name, args) {
        calls.push(["runTool", server, name, structuredClone(args)]);
        return { content: [{ type: "text", text: "synthetic tool result" }] };
      },
      async readSkill(name, file) {
        calls.push(["readSkill", name, file]);
        return `Synthetic instructions for ${name}${file ? `/${file}` : ""}.`;
      },
      async status(state) {
        const names = Object.keys(state.loads).sort();
        calls.push(["status", names]);
        return `Loaded: ${names.join(", ") || "nothing"}`;
      },
    },
  };
}

async function makeSession(t, label) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), `fixed-tools-id-reuse-${label}-`)),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const sessionId = `id-reuse-${label}`;
  const fake = makeBackend();
  const open = () =>
    createServer({ backend: fake.backend, root, sessionId, codeMode: false });
  return { root, fake, open };
}

async function request(server, id, method, params) {
  const response = await server.handle({
    jsonrpc: "2.0",
    id,
    method,
    ...(params === undefined ? {} : { params }),
  });
  assert.ok(response);
  assert.equal(response.jsonrpc, "2.0");
  assert.strictEqual(response.id, id);
  assert.strictEqual(typeof response.id, typeof id);
  return response;
}

async function call(server, id, name, args = {}) {
  return request(server, id, "tools/call", { name, arguments: args });
}

function text(response) {
  return response.result.content[0].text;
}

test("completed numeric and string request IDs can be reused across a persistent session", async (t) => {
  const reused = await makeSession(t, "reused");
  const fresh = await makeSession(t, "fresh");
  let reusedServer = await reused.open();
  const freshServer = await fresh.open();
  const tools = structuredClone(fixedTools(false));
  const ownLine = `Own tools: ${ownToolTokens(false)} tokens`;

  async function transcript(server, ids) {
    const [searchId, loadId, statusId, readId, refusedId, unloadId, finalId] =
      ids;
    const before = await request(server, searchId, "tools/list");
    assert.deepEqual(before.result.tools, tools);

    const search = await call(server, searchId, "search", {
      query: "first synthetic query",
      type: "skill",
    });
    const load = await call(server, loadId, "load", { name: "demo" });
    const statusLoaded = await call(server, statusId, "status");
    const read = await call(server, readId, "read_skill", {
      name: "demo-guide",
      file: "notes.md",
    });

    assert.strictEqual(
      await server.handle({
        jsonrpc: "2.0",
        method: "notifications/progress",
        params: { progress: 1 },
      }),
      null,
    );

    const refused = await call(server, refusedId, "load", {
      name: "refused-belt",
    });
    const unloaded = await call(server, unloadId, "unload", { name: "demo" });
    const statusEmpty = await call(server, finalId, "status");
    const after = await request(server, finalId, "tools/list");

    assert.equal(text(search), "Search result for first synthetic query");
    assert.deepEqual(JSON.parse(text(load)).items, [
      { ...demoTool, name: "synthetic/echo" },
      demoSkill,
    ]);
    assert.equal(text(statusLoaded), `Loaded: demo\n${ownLine}`);
    assert.equal(text(read), "Synthetic instructions for demo-guide/notes.md.");
    assert.equal(refused.result.isError, undefined);
    assert.deepEqual(JSON.parse(text(refused)), {
      status: "refused",
      message: "Refused synthetic load: refused-belt",
    });
    assert.deepEqual(JSON.parse(text(unloaded)).loads, {});
    assert.equal(text(statusEmpty), `Loaded: nothing\n${ownLine}`);
    assert.deepEqual(after.result.tools, before.result.tools);
    assert.deepEqual(after.result.tools, tools);

    return [
      search,
      load,
      statusLoaded,
      read,
      refused,
      unloaded,
      statusEmpty,
    ].map((response) => response.result);
  }

  const reusedFirst = await transcript(
    reusedServer,
    [31, 31, 31, 31, 31, 31, 31],
  );
  const freshFirst = await transcript(freshServer, [
    "s-search",
    "s-load",
    "s-status-loaded",
    "s-read",
    "s-refused",
    "s-unload",
    "s-status-empty",
  ]);
  assert.deepEqual(reusedFirst, freshFirst);

  assert.deepEqual(reused.fake.calls, fresh.fake.calls);
  assert.deepEqual(reused.fake.calls, [
    ["search", { query: "first synthetic query", type: "skill" }],
    ["load", "demo"],
    ["status", ["demo"]],
    ["readSkill", "demo-guide", "notes.md"],
    ["load", "refused-belt"],
    ["unload", ["skill:demo-guide", "tool:echo"]],
    ["status", []],
  ]);

  // A new handler opens the same persisted session; both ID types are reused
  // after completion, while each reply still reflects the current arguments.
  reusedServer = await reused.open();
  const reusedNumeric = await call(reusedServer, 31, "search", {
    query: "after reopen numeric",
  });
  const reusedString = await call(reusedServer, "31", "search", {
    query: "after reopen string",
  });
  const reusedStatus = await call(reusedServer, 31, "status");

  const freshNumeric = await call(
    freshServer,
    "after-reopen-numeric",
    "search",
    {
      query: "after reopen numeric",
    },
  );
  const freshString = await call(freshServer, "after-reopen-string", "search", {
    query: "after reopen string",
  });
  const freshStatus = await call(freshServer, "after-reopen-status", "status");

  assert.equal(text(reusedNumeric), "Search result for after reopen numeric");
  assert.equal(text(reusedString), "Search result for after reopen string");
  assert.equal(text(reusedStatus), text(freshStatus));
  assert.deepEqual(
    [reusedNumeric.result, reusedString.result, reusedStatus.result],
    [freshNumeric.result, freshString.result, freshStatus.result],
  );
  assert.deepEqual(reused.fake.calls, fresh.fake.calls);
  assert.deepEqual(reused.fake.calls.slice(-3), [
    ["search", { query: "after reopen numeric" }],
    ["search", { query: "after reopen string" }],
    ["status", []],
  ]);
});
