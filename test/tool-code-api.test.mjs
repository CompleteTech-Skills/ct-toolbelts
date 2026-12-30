import assert from "node:assert/strict";
import test from "node:test";
import {
  createToolCodeApi,
  schemaToType,
} from "../packages/server/src/tool-code-api.ts";

const tool = (name, extra = {}) => ({
  name,
  description: "A tool",
  inputSchema: {
    type: "object",
    properties: { value: { type: "string" } },
    required: ["value"],
  },
  outputSchema: { type: "number" },
  ...extra,
});

test("creates safe names and keeps same tool names distinct across servers", async () => {
  const api = createToolCodeApi();
  await api.update([
    { server: "my-server", tool: tool("3 read") },
    { server: "other", tool: tool("3 read") },
    { server: "class", tool: tool("default") },
  ]);
  assert.equal(api.lookUp("my-server/3 read").call, "my_server._3_read");
  assert.equal(api.lookUp("other._3_read").key, "other/3 read");
  assert.equal(api.lookUp("_class._default").call, "_class._default");
  assert.equal(api.resolve("my-server/3 read"), "my_server._3_read");
});

test("resolves sanitization collisions deterministically in any input order", async () => {
  const entries = ["a-b", "a b"].map((name) => ({
    server: "srv",
    tool: tool(name),
  }));
  const make = async (values) => {
    const api = createToolCodeApi();
    await api.update(values);
    return values
      .map(({ tool: item }) => api.lookUp(`srv/${item.name}`).call)
      .sort();
  };
  assert.deepEqual(await make(entries), await make([...entries].reverse()));
  assert.equal(new Set(await make(entries)).size, 2);
});

test("prefixes leading Unicode continuation characters into valid identifiers", async () => {
  const api = createToolCodeApi();
  await api.update([
    { server: "srv", tool: tool("٣read") },
    { server: "srv", tool: tool("́read") },
  ]);
  for (const name of ["٣read", "́read"]) {
    const { call, declaration } = api.lookUp(`srv/${name}`);
    assert.doesNotThrow(() => new Function(`return ${call}`));
    assert.match(declaration, /function _/u);
  }
});

test("keeps suffix collisions unique and stable across input order", async () => {
  const entries = ["a b", "a-b", "a_b_d44362"].map((name) => ({
    server: "srv",
    tool: tool(name),
  }));
  const make = async (values) => {
    const api = createToolCodeApi();
    await api.update(values);
    return values
      .map(({ tool: item }) => api.lookUp(`srv/${item.name}`).call)
      .sort();
  };
  const calls = await make(entries);
  assert.equal(new Set(calls).size, 3);
  assert.deepEqual(calls, await make([...entries].reverse()));
});

test("keeps generated server identifiers unique across suffix collisions", async () => {
  const entries = ["a b", "a-b", "a_b_d44362"].map((server) => ({
    server,
    tool: tool("read"),
  }));
  const make = async (values) => {
    const api = createToolCodeApi();
    await api.update(values);
    return values.map(({ server }) => api.lookUp(`${server}/read`).call).sort();
  };
  const calls = await make(entries);
  assert.equal(new Set(calls).size, 3);
  assert.deepEqual(calls, await make([...entries].reverse()));
});

test("list includes short summaries and never exposes schemas", async () => {
  const api = createToolCodeApi();
  await api.update([
    {
      server: "srv",
      tool: tool("read", { description: `x\n${"a".repeat(200)}` }),
    },
  ]);
  const [item] = api.list();
  assert.deepEqual(Object.keys(item).sort(), ["call", "key", "summary"]);
  assert.ok(item.summary.length <= 120);
  assert.ok(!item.summary.includes("\n"));
});

test("recreates changed fingerprints and reports created and removed keys", async () => {
  const api = createToolCodeApi();
  const first = { server: "srv", tool: tool("read") };
  assert.deepEqual(await api.update([first]), {
    created: ["srv/read"],
    removed: [],
  });
  const original = api.lookUp("srv.read");
  assert.deepEqual(
    await api.update([
      { server: "srv", tool: tool("read", { description: "Changed" }) },
    ]),
    {
      created: ["srv/read"],
      removed: [],
    },
  );
  assert.notEqual(api.lookUp("srv.read").fingerprint, original.fingerprint);
  assert.deepEqual(await api.update([]), {
    created: [],
    removed: ["srv/read"],
  });
});

test("formats declarations safely and uses unknown for unsupported schemas", async () => {
  const api = createToolCodeApi();
  await api.update([
    {
      server: "srv",
      tool: tool("read", {
        description: "hello */\nworld\u0001",
        inputSchema: {
          type: "object",
          properties: { "odd-name": { type: "string" } },
          required: ["odd-name"],
        },
        outputSchema: undefined,
      }),
    },
  ]);
  const declaration = api.lookUp("srv/read").declaration;
  assert.ok(declaration.includes("hello * / world"));
  assert.ok(
    declaration.includes('{ "odd-name": string; [key: string]: unknown }'),
  );
  assert.ok(declaration.endsWith("Promise<unknown>;"));
  assert.equal(schemaToType({ $ref: "#/x" }), "unknown");
  const cyclic = { type: "object", properties: {} };
  cyclic.properties.self = cyclic;
  assert.ok(schemaToType(cyclic).includes("self?: unknown"));
});

test("failed updates preserve the prior loaded set and duplicate keys fail", async () => {
  const api = createToolCodeApi();
  await api.update([{ server: "srv", tool: tool("read") }]);
  await assert.rejects(
    api.update([
      { server: "srv", tool: tool("new") },
      {
        server: "srv",
        tool: { ...tool("read"), inputSchema: { nope: undefined } },
      },
    ]),
  );
  assert.equal(api.lookUp("srv.read").key, "srv/read");
  await assert.rejects(
    api.update([
      { server: "srv", tool: tool("same") },
      { server: "srv", tool: tool("same") },
    ]),
  );
});

test("falls back to unknown when additional properties conflict with declared fields", async () => {
  const schema = {
    type: "object",
    properties: { count: { type: "number" } },
    required: ["count"],
    additionalProperties: { type: "string" },
  };
  assert.equal(schemaToType(schema), "unknown");
  const api = createToolCodeApi();
  await api.update([
    { server: "srv", tool: tool("read", { inputSchema: schema }) },
  ]);
  assert.match(
    api.lookUp("srv.read").declaration,
    /input: Record<string, unknown>/u,
  );
});

test("updates commit in call order when they overlap", async () => {
  const api = createToolCodeApi();
  const read = { server: "srv", tool: tool("read") };
  await api.update([read]);
  const crypto = globalThis.crypto;
  const originalDigest = crypto.subtle.digest.bind(crypto.subtle);
  let releaseFirst;
  let firstDigestStarted;
  const started = new Promise((resolve) => {
    firstDigestStarted = resolve;
  });
  const blocked = new Promise((resolve) => {
    releaseFirst = resolve;
  });
  let calls = 0;
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: {
      subtle: {
        async digest(...args) {
          calls += 1;
          if (calls === 1) {
            firstDigestStarted();
            await blocked;
          }
          return originalDigest(...args);
        },
      },
    },
  });
  try {
    const pending = api.update([read]);
    await started;
    const unloading = api.update([]);
    releaseFirst();
    assert.deepEqual(await pending, { created: [], removed: [] });
    assert.deepEqual(await unloading, {
      created: [],
      removed: ["srv/read"],
    });
  } finally {
    Object.defineProperty(globalThis, "crypto", {
      configurable: true,
      value: crypto,
    });
  }
  assert.deepEqual(api.list(), []);
  assert.throws(() => api.lookUp("srv.read"), /not loaded/u);
});

test("a failed newer update does not cancel an older valid update", async () => {
  const api = createToolCodeApi();
  await api.update([{ server: "srv", tool: tool("read") }]);
  const crypto = globalThis.crypto;
  const originalDigest = crypto.subtle.digest.bind(crypto.subtle);
  let releaseFirst;
  let firstDigestStarted;
  const started = new Promise((resolve) => {
    firstDigestStarted = resolve;
  });
  const blocked = new Promise((resolve) => {
    releaseFirst = resolve;
  });
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: {
      subtle: {
        async digest(...args) {
          firstDigestStarted();
          await blocked;
          return originalDigest(...args);
        },
      },
    },
  });
  try {
    const pending = api.update([{ server: "srv", tool: tool("write") }]);
    await started;
    const failed = api.update([
      { server: "srv", tool: tool("duplicate") },
      { server: "srv", tool: tool("duplicate") },
    ]);
    releaseFirst();
    assert.deepEqual(await pending, {
      created: ["srv/write"],
      removed: ["srv/read"],
    });
    await assert.rejects(failed, /Duplicate tool key: srv\/duplicate/u);
  } finally {
    Object.defineProperty(globalThis, "crypto", {
      configurable: true,
      value: crypto,
    });
  }
  assert.deepEqual(
    api.list().map(({ key }) => key),
    ["srv/write"],
  );
  assert.equal(api.lookUp("srv.write").key, "srv/write");
});

test("refuses unloaded names", () => {
  const api = createToolCodeApi();
  assert.throws(() => api.lookUp("missing.tool"), {
    message: "missing.tool is not loaded",
  });
  assert.throws(() => api.resolve("missing/tool"), {
    message: "missing/tool is not loaded",
  });
});
