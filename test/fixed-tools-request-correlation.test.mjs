import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import test from "node:test";
import {
  createServer,
  fixedTools,
  ownToolTokens,
  serve,
} from "../packages/server/src/mcp-server.ts";
import { serverInstructions } from "../packages/server/src/search-guidance.ts";

const syntheticTool = {
  kind: "tool",
  server: "synth",
  name: "echo_note",
  shown: "tool echo_note(text): Echoes a note",
};

const syntheticSkill = {
  kind: "skill",
  name: "synth-guide",
  shown: "skill synth-guide: Synthetic guide",
};

const expectedToolNames = [
  "search",
  "load",
  "unload",
  "run_tool",
  "read_skill",
  "status",
];

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeDelayedBackend() {
  const calls = [];
  const gates = new Map();
  const entered = new Map();

  const waitForGate = async (key) => {
    let entry = entered.get(key);
    if (!entry) {
      entry = createDeferred();
      entered.set(key, entry);
    }
    entry.resolve();

    let gate = gates.get(key);
    if (!gate) {
      gate = createDeferred();
      gates.set(key, gate);
    }
    return gate.promise;
  };

  const prepareGate = (key) => {
    const entry = createDeferred();
    const gate = createDeferred();
    entered.set(key, entry);
    gates.set(key, gate);
    return {
      entered: entry.promise,
      release: (value) => gate.resolve(value),
      fail: (error) => gate.reject(error),
    };
  };

  return {
    calls,
    prepareGate,
    backend: {
      async search(args) {
        const query = String(args.query);
        calls.push(["search", query]);
        await waitForGate(`search:${query}`);
        return `result:${query}`;
      },
      async load(name) {
        calls.push(["load", name]);
        await waitForGate(`load:${name}`);
        if (name === "waiting-belt") {
          return {
            status: "waiting",
            message: "Waiting for synthetic approval.",
          };
        }
        if (name === "synth-belt") {
          return {
            status: "loaded",
            items: [syntheticTool, syntheticSkill],
          };
        }
        return {
          status: "refused",
          message: `Refused belt: ${name}`,
        };
      },
      async runTool(server, name, args) {
        calls.push(["runTool", server, name, args]);
        return { content: [{ type: "text", text: `${server}/${name}` }] };
      },
      async readSkill(name, file) {
        calls.push(["readSkill", name, file]);
        return "Synthetic instructions.";
      },
      async status(state) {
        const names = Object.keys(state.loads).sort();
        const key = `status:${calls.filter((c) => c[0] === "status").length}`;
        calls.push(["status", names]);
        await waitForGate(key);
        return `Loaded: ${names.join(", ") || "nothing"}`;
      },
    },
  };
}

function createMemoryOutput() {
  let buffer = "";
  const stream = new Writable({
    decodeStrings: false,
    write(chunk, _encoding, callback) {
      buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      callback();
    },
  });
  return {
    stream,
    messages: () =>
      buffer
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line)),
  };
}

function assertExactId(actual, expected) {
  assert.strictEqual(actual, expected);
  assert.strictEqual(typeof actual, typeof expected);
}

test("interleaved handle requests correlate numeric and similarly spelled string IDs", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "fixed-tools-corr-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const baselineTools = structuredClone(fixedTools(false));
  const fake = makeDelayedBackend();
  const server = await createServer({
    backend: fake.backend,
    root,
    sessionId: "correlation-handle",
    codeMode: false,
  });

  // Pre-register deterministic gates for every delayed backend call.
  const gSearchNum = fake.prepareGate("search:q-num");
  const gSearchStr = fake.prepareGate("search:q-str");
  const gSearchZeroPad = fake.prepareGate("search:q-01");
  const gSearchFail = fake.prepareGate("search:q-fail");
  const gStatus0 = fake.prepareGate("status:0");
  const gLoadWait = fake.prepareGate("load:waiting-belt");
  const gStatus1 = fake.prepareGate("status:1");
  const gLoadOk = fake.prepareGate("load:synth-belt");
  const gStatus2 = fake.prepareGate("status:2");

  const envelopes = [
    {
      kind: "request",
      message: { jsonrpc: "2.0", id: 0, method: "initialize", params: {} },
    },
    {
      kind: "notification",
      message: { jsonrpc: "2.0", method: "notifications/initialized" },
    },
    {
      kind: "request",
      message: { jsonrpc: "2.0", id: "0", method: "tools/list" },
    },
    {
      kind: "request",
      message: {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "search", arguments: { query: "q-num" } },
      },
    },
    {
      kind: "notification",
      message: {
        jsonrpc: "2.0",
        method: "notifications/progress",
        params: { progressToken: 1, progress: 1 },
      },
    },
    {
      kind: "request",
      message: {
        jsonrpc: "2.0",
        id: "1",
        method: "tools/call",
        params: { name: "search", arguments: { query: "q-str" } },
      },
    },
    {
      kind: "request",
      message: {
        jsonrpc: "2.0",
        id: "01",
        method: "tools/call",
        params: { name: "search", arguments: { query: "q-01" } },
      },
    },
    {
      kind: "request",
      message: {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "search", arguments: { query: "q-fail" } },
      },
    },
    {
      kind: "notification",
      message: {
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId: "2" },
      },
    },
    {
      kind: "request",
      message: {
        jsonrpc: "2.0",
        id: "2",
        method: "tools/call",
        params: { name: "status", arguments: {} },
      },
    },
    {
      kind: "request",
      message: {
        jsonrpc: "2.0",
        id: "02",
        method: "tools/call",
        params: { name: "load", arguments: { name: "waiting-belt" } },
      },
    },
    {
      kind: "request",
      message: {
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: { name: "status", arguments: {} },
      },
    },
    {
      kind: "request",
      message: {
        jsonrpc: "2.0",
        id: "10",
        method: "tools/call",
        params: { name: "load", arguments: { name: "synth-belt" } },
      },
    },
    {
      kind: "request",
      message: {
        jsonrpc: "2.0",
        id: "010",
        method: "tools/call",
        params: { name: "status", arguments: {} },
      },
    },
    {
      kind: "request",
      message: { jsonrpc: "2.0", id: "list-after", method: "tools/list" },
    },
  ];

  // Track every reply per request slot to prove 1:1 delivery.
  const replies = new Map();
  const pending = envelopes.map((entry, index) =>
    server.handle(entry.message).then((response) => {
      assert.ok(!replies.has(index), `duplicate reply for slot ${index}`);
      replies.set(index, response);
      return response;
    }),
  );

  // Release each backend step deterministically after observing entry.
  await gSearchNum.entered;
  gSearchNum.release();
  await gSearchStr.entered;
  gSearchStr.release();
  await gSearchZeroPad.entered;
  gSearchZeroPad.release();
  await gSearchFail.entered;
  gSearchFail.fail(new Error("synthetic search boom for id 2"));
  await gStatus0.entered;
  gStatus0.release();
  await gLoadWait.entered;
  gLoadWait.release();
  await gStatus1.entered;
  gStatus1.release();
  await gLoadOk.entered;
  gLoadOk.release();
  await gStatus2.entered;
  gStatus2.release();

  const settled = await Promise.all(pending);
  assert.equal(replies.size, envelopes.length);

  const byKey = new Map();
  for (let i = 0; i < envelopes.length; i++) {
    const entry = envelopes[i];
    const response = settled[i];
    if (entry.kind === "notification") {
      assert.strictEqual(response, null);
      continue;
    }
    assert.ok(response && typeof response === "object");
    assert.strictEqual(response.jsonrpc, "2.0");
    assertExactId(response.id, entry.message.id);
    const key = `${typeof response.id}:${String(response.id)}`;
    assert.ok(!byKey.has(key), `duplicate response for id ${key}`);
    byKey.set(key, response);
  }

  const requestCount = envelopes.filter((e) => e.kind === "request").length;
  assert.equal(byKey.size, requestCount);

  const get = (id) => byKey.get(`${typeof id}:${String(id)}`);
  const textOf = (id) => get(id).result.content[0].text;

  // Initialization response on numeric id 0.
  const initResult = get(0).result;
  assert.equal(initResult.capabilities.tools.listChanged, false);
  assert.equal(initResult.instructions, serverInstructions);
  assert.doesNotMatch(initResult.instructions, /[\r\n]/);
  assert.ok([...initResult.instructions].length <= 250);

  // Searches correlated strictly by exact id spelling and type.
  assert.equal(textOf(1), "result:q-num");
  assert.equal(get(1).result.isError, undefined);
  assert.equal(textOf("1"), "result:q-str");
  assert.equal(get("1").result.isError, undefined);
  assert.equal(textOf("01"), "result:q-01");
  assert.equal(get("01").result.isError, undefined);

  // Backend error attributed strictly to numeric id 2, not "2" or "02".
  assert.equal(get(2).error, undefined);
  assert.equal(get(2).result.isError, true);
  assert.equal(textOf(2), "synthetic search boom for id 2");

  const ownLine = `Own tools: ${ownToolTokens(false)} tokens`;
  const emptyStatus = `Loaded: nothing\n${ownLine}`;

  assert.equal(get("2").result.isError, undefined);
  assert.equal(textOf("2"), emptyStatus);

  // Waiting load on "02" leaves session status unchanged on numeric 10.
  assert.equal(get("02").result.isError, undefined);
  assert.deepEqual(JSON.parse(textOf("02")), {
    status: "waiting",
    message: "Waiting for synthetic approval.",
  });
  assert.equal(get(10).result.isError, undefined);
  assert.equal(textOf(10), emptyStatus);

  // Final synthetic load on "10" succeeds and updates status on "010".
  assert.equal(get("10").result.isError, undefined);
  const loadedPayload = JSON.parse(textOf("10"));
  assert.equal(loadedPayload.status, "loaded");
  assert.deepEqual(
    loadedPayload.items.map((item) => [item.kind, item.name]),
    [
      ["tool", "synth/echo_note"],
      ["skill", "synth-guide"],
    ],
  );
  assert.equal(get("010").result.isError, undefined);
  assert.equal(textOf("010"), `Loaded: synth-belt\n${ownLine}`);

  // Tool definitions before ("0") and after load ("list-after") match exactly.
  const toolsBefore = get("0").result.tools;
  const toolsAfter = get("list-after").result.tools;
  assert.equal(toolsBefore.length, 6);
  assert.equal(toolsAfter.length, 6);
  assert.deepEqual(
    toolsBefore.map((tool) => tool.name),
    expectedToolNames,
  );
  assert.deepEqual(toolsBefore, baselineTools);
  assert.deepEqual(toolsAfter, baselineTools);
  assert.deepEqual(toolsAfter, toolsBefore);
});

test("serve stream emits replies only for requests and preserves ID types across chunks", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "fixed-tools-corr-serve-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const baselineTools = structuredClone(fixedTools(false));
  const fake = makeDelayedBackend();
  const server = await createServer({
    backend: fake.backend,
    root,
    sessionId: "correlation-serve",
    codeMode: false,
  });

  const gSearchFail = fake.prepareGate("search:bad");
  const gSearchOk = fake.prepareGate("search:good");
  const gLoadOk = fake.prepareGate("load:synth-belt");

  const lines = [
    { jsonrpc: "2.0", id: 7, method: "initialize", params: {} },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: "7", method: "tools/list" },
    {
      jsonrpc: "2.0",
      id: "07",
      method: "tools/call",
      params: { name: "search", arguments: { query: "bad" } },
    },
    { jsonrpc: "2.0", method: "notifications/progress", params: { n: 1 } },
    {
      jsonrpc: "2.0",
      id: 8,
      method: "tools/call",
      params: { name: "search", arguments: { query: "good" } },
    },
    {
      jsonrpc: "2.0",
      id: "8",
      method: "tools/call",
      params: { name: "load", arguments: { name: "synth-belt" } },
    },
    { jsonrpc: "2.0", id: "08", method: "tools/list" },
  ];

  const payload = lines.map((msg) => `${JSON.stringify(msg)}\r\n`).join("");
  const splitA = Math.floor(payload.length / 3);
  const splitB = Math.floor((payload.length * 2) / 3);
  const input = Readable.from([
    payload.slice(0, splitA),
    payload.slice(splitA, splitB),
    payload.slice(splitB),
  ]);
  const output = createMemoryOutput();

  const serving = serve(server, input, output.stream);
  await gSearchFail.entered;
  gSearchFail.fail(new Error("stream backend failure"));
  await gSearchOk.entered;
  gSearchOk.release();
  await gLoadOk.entered;
  gLoadOk.release();
  await serving;
  output.stream.end();

  const expectedRequests = lines.filter((msg) => msg.id !== undefined);
  const responses = output.messages();
  assert.equal(responses.length, expectedRequests.length);
  for (let i = 0; i < expectedRequests.length; i++) {
    assertExactId(responses[i].id, expectedRequests[i].id);
    assert.strictEqual(responses[i].jsonrpc, "2.0");
  }

  const byKey = new Map(
    responses.map((res) => [`${typeof res.id}:${String(res.id)}`, res]),
  );
  assert.equal(byKey.get("string:07").result.isError, true);
  assert.equal(
    byKey.get("string:07").result.content[0].text,
    "stream backend failure",
  );
  assert.equal(byKey.get("number:8").result.isError, undefined);
  assert.equal(byKey.get("number:8").result.content[0].text, "result:good");
  assert.equal(
    JSON.parse(byKey.get("string:8").result.content[0].text).status,
    "loaded",
  );
  assert.deepEqual(byKey.get("string:7").result.tools, baselineTools);
  assert.deepEqual(byKey.get("string:08").result.tools, baselineTools);
});
