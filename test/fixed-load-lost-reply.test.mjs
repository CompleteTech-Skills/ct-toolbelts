import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createServer,
  fixedTools,
  ownToolTokens,
  serve,
} from "../packages/server/src/mcp-server.ts";

const item = {
  kind: "skill",
  name: "synthetic-guide",
  shown: "skill synthetic-guide: Synthetic guide",
};

function inputFor(message) {
  return {
    async *[Symbol.asyncIterator]() {
      yield `${JSON.stringify(message)}\n`;
    },
  };
}

function writer({ failId } = {}) {
  const frames = [];
  return {
    frames,
    write(line) {
      const response = JSON.parse(line);
      if (response.id === failId)
        throw new Error("synthetic reply write failure");
      frames.push(response);
      return true;
    },
  };
}

async function exchange(server, id, name, args = {}, options = {}) {
  const output = writer(options);
  const message = {
    jsonrpc: "2.0",
    id,
    method: name === "list" ? "tools/list" : "tools/call",
    ...(name === "list" ? {} : { params: { name, arguments: args } }),
  };
  await serve(server, inputFor(message), output);
  return output.frames[0];
}

function makeBackend({ refused = false } = {}) {
  const calls = { load: [], unload: [], status: [] };
  return {
    calls,
    backend: {
      async search() {
        throw new Error("unexpected search");
      },
      async load(name) {
        calls.load.push(name);
        return refused
          ? { status: "refused", message: "Synthetic refusal." }
          : { status: "loaded", items: [item] };
      },
      async unload(removed) {
        calls.unload.push(removed.map(({ name }) => name));
      },
      async runTool() {
        throw new Error("unexpected tool run");
      },
      async readSkill() {
        return "unused";
      },
      async status(state) {
        const names = Object.keys(state.loads).sort();
        calls.status.push(names);
        return `Loaded: ${names.join(", ") || "nothing"}`;
      },
    },
  };
}

async function setup(t, sessionId, synthetic) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "fixed-load-lost-reply-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return {
    root,
    sessionId,
    server: await createServer({ backend: synthetic.backend, root, sessionId }),
  };
}

test("a committed load survives a lost reply and reconnect does not replay it", async (t) => {
  const synthetic = makeBackend();
  const { root, sessionId, server } = await setup(
    t,
    "lost-load-reply",
    synthetic,
  );
  const before = await exchange(server, "tools-before", "list");
  assert.deepEqual(before.result.tools, fixedTools(false));

  const lostOutput = writer({ failId: "load-1" });
  await assert.rejects(
    serve(
      server,
      inputFor({
        jsonrpc: "2.0",
        id: "load-1",
        method: "tools/call",
        params: { name: "load", arguments: { name: "synthetic-belt" } },
      }),
      lostOutput,
    ),
    /synthetic reply write failure/,
  );
  assert.deepEqual(lostOutput.frames, []);

  const reopened = await createServer({
    backend: synthetic.backend,
    root,
    sessionId,
  });
  assert.equal(
    (await exchange(reopened, "load-status", "status")).result.content[0].text,
    `Loaded: synthetic-belt\nOwn tools: ${ownToolTokens(false)} tokens`,
  );
  assert.deepEqual(synthetic.calls.load, ["synthetic-belt"]);
  assert.deepEqual(
    (await exchange(reopened, "tools-after", "list")).result.tools,
    before.result.tools,
  );
});

test("a committed unload survives a lost reply and reconnect does not replay it", async (t) => {
  const synthetic = makeBackend();
  const { root, sessionId, server } = await setup(
    t,
    "lost-unload-reply",
    synthetic,
  );
  assert.equal(
    (await exchange(server, "load-before", "load", { name: "synthetic-belt" }))
      .result.content[0].text,
    JSON.stringify({ status: "loaded", items: [item] }),
  );
  const before = await exchange(server, "tools-before", "list");

  await assert.rejects(
    serve(
      server,
      inputFor({
        jsonrpc: "2.0",
        id: "unload-1",
        method: "tools/call",
        params: { name: "unload", arguments: { name: "synthetic-belt" } },
      }),
      writer({ failId: "unload-1" }),
    ),
    /synthetic reply write failure/,
  );

  const reopened = await createServer({
    backend: synthetic.backend,
    root,
    sessionId,
  });
  assert.equal(
    (await exchange(reopened, "unload-status", "status")).result.content[0]
      .text,
    `Loaded: nothing\nOwn tools: ${ownToolTokens(false)} tokens`,
  );
  assert.deepEqual(synthetic.calls.load, ["synthetic-belt"]);
  assert.deepEqual(synthetic.calls.unload, [["synthetic-guide"]]);
  assert.deepEqual(
    (await exchange(reopened, "tools-after", "list")).result.tools,
    before.result.tools,
  );
});

test("a refusal before state change leaves no membership after reopen", async (t) => {
  const synthetic = makeBackend({ refused: true });
  const { root, sessionId, server } = await setup(t, "refused-load", synthetic);
  const response = await exchange(server, "load-refused", "load", {
    name: "synthetic-belt",
  });
  assert.equal(
    response.result.content[0].text,
    JSON.stringify({ status: "refused", message: "Synthetic refusal." }),
  );

  const reopened = await createServer({
    backend: synthetic.backend,
    root,
    sessionId,
  });
  assert.equal(
    (await exchange(reopened, "refusal-status", "status")).result.content[0]
      .text,
    `Loaded: nothing\nOwn tools: ${ownToolTokens(false)} tokens`,
  );
  assert.deepEqual(synthetic.calls.load, ["synthetic-belt"]);
  assert.deepEqual(
    (await exchange(reopened, "tools-list", "list")).result.tools,
    fixedTools(false),
  );
});
