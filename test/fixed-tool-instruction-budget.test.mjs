import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createServer,
  ownToolTokens,
} from "../packages/server/src/mcp-server.ts";
import { serverInstructions } from "../packages/server/src/search-guidance.ts";

const MAX_INSTRUCTIONS = 250;
const EXPECTED_TOOL_NAMES = [
  "search",
  "load",
  "unload",
  "run_tool",
  "read_skill",
  "status",
];

async function makeTempRoot(t, prefix) {
  const raw = await mkdtemp(join(tmpdir(), prefix));
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function makeInertBackend(catalog) {
  const calls = {
    search: [],
    load: [],
    unload: [],
    runTool: [],
    readSkill: [],
    status: [],
  };

  return {
    calls,
    value: {
      async search(args) {
        calls.search.push(args);
        throw new Error("search must not be called");
      },
      async load(name, options) {
        calls.load.push({ name, cause: options?.cause });
        const entry = catalog[name];
        if (!entry) {
          return {
            status: "refused",
            message: `private-missing-reason-${name}`,
          };
        }
        if (entry.kind === "throw") {
          throw new Error(entry.message);
        }
        if (entry.kind === "delay") {
          return new Promise((resolve, reject) => {
            const onAbort = () => {
              clearTimeout(timer);
              reject(new Error(`aborted-private-reason-${name}`));
            };
            const timer = setTimeout(() => {
              options?.signal?.removeEventListener("abort", onAbort);
              resolve(entry.response);
            }, entry.ms);
            options?.signal?.addEventListener("abort", onAbort, { once: true });
          });
        }
        return entry.response;
      },
      async unload(items) {
        calls.unload.push(items);
        throw new Error("unload must not be called");
      },
      async runTool(server, name, args) {
        calls.runTool.push({ server, name, args });
        throw new Error("runTool must not be called");
      },
      async readSkill(name, file) {
        calls.readSkill.push({ name, file });
        throw new Error("readSkill must not be called");
      },
      async status(state) {
        const snapshot = structuredClone(state.loads);
        calls.status.push(snapshot);
        const belts = Object.keys(snapshot);
        const items = Object.entries(snapshot).flatMap(([belt, entries]) =>
          entries.map((entry) =>
            entry.kind === "tool"
              ? `${belt}:${entry.server}/${entry.name}`
              : `${belt}:${entry.name}`,
          ),
        );
        return `Loaded belts: ${belts.join(", ") || "none"}\nLoaded items: ${items.join(", ") || "none"}`;
      },
    },
  };
}

function makeClient(server) {
  let nextId = 1;
  const send = async (method, params) => {
    const id = nextId++;
    const message = { jsonrpc: "2.0", id, method };
    if (params !== undefined) message.params = params;
    const response = await server.handle(message);
    assert.ok(response, `Expected response for ${method}`);
    assert.equal(response.id, id);
    return response;
  };
  return {
    async initialize() {
      const response = await send("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "in-memory-test-client", version: "0.0.0" },
      });
      return response.result;
    },
    async listTools() {
      const response = await send("tools/list");
      return response.result.tools;
    },
    async callTool(name, args = {}) {
      const response = await send("tools/call", { name, arguments: args });
      return response.result;
    },
  };
}

function assertInstructionInvariants(text) {
  assert.equal(typeof text, "string");
  assert.doesNotMatch(text, /[\r\n]/, "instructions must be a single line");
  assert.ok(
    text.length <= MAX_INSTRUCTIONS,
    `instructions exceeded ${MAX_INSTRUCTIONS} UTF-16 code units (${text.length}): ${text}`,
  );
  assert.ok(
    [...text].length <= MAX_INSTRUCTIONS,
    `instructions exceeded ${MAX_INSTRUCTIONS} code points (${[...text].length}): ${text}`,
  );
  assert.ok(
    text.startsWith(serverInstructions),
    `instructions must preserve essential search guidance prefix: ${text}`,
  );
}

test("instructions stay single-line and within 250 chars across competing pin orders and display-safe name lengths", async (t) => {
  const skill = (name) => ({ kind: "skill", name, shown: `skill ${name}` });
  const tool = (server, name) => ({
    kind: "tool",
    server,
    name,
    shown: `tool ${server}/${name}`,
  });

  const catalog = {
    "s-ok": {
      kind: "return",
      response: { status: "loaded", items: [skill("alpha")] },
    },
    "m-ok": {
      kind: "return",
      response: {
        status: "loaded",
        items: [skill("medium-length-skill-one"), skill("medium-two")],
      },
    },
    "t-ok": {
      kind: "return",
      response: {
        status: "loaded",
        items: [tool("srv-a", "format_doc"), tool("srv-b", "check_links")],
      },
    },
    "long-200": {
      kind: "return",
      response: {
        status: "loaded",
        items: [skill("l".repeat(200))],
      },
    },
    "w-short": {
      kind: "return",
      response: {
        status: "waiting",
        message: "secret-approval-detail-w-short",
      },
    },
    "r-mid": {
      kind: "return",
      response: {
        status: "refused",
        message: "secret-policy-detail-r-mid",
      },
    },
    "f-err": {
      kind: "throw",
      message: "secret-thrown-detail-f-err",
    },
    "d-slow": {
      kind: "delay",
      ms: 200,
      response: { status: "loaded", items: [skill("never-arrives")] },
    },
  };

  // A valid tool identity can reach the exact boundary while each component
  // remains within the belt schema's 64-character server and 128-character
  // tool-name limits.
  const exactToolPrefix = `${serverInstructions} Pinned tools; definitions unavailable in normal mode: `;
  const exactToolLen = MAX_INSTRUCTIONS - exactToolPrefix.length - 1;
  const exactServer = "s".repeat(27);
  const exactToolName = "t".repeat(exactToolLen - exactServer.length - 1);
  assert.ok(exactToolName.length > 0);
  assert.ok(exactServer.length <= 64 && exactToolName.length <= 128);
  const exactTool = `${exactServer}/${exactToolName}`;
  assert.equal(exactTool.length, exactToolLen);

  catalog["exact-fit"] = {
    kind: "return",
    response: { status: "loaded", items: [tool(exactServer, exactToolName)] },
  };
  const overSkillLen =
    MAX_INSTRUCTIONS - serverInstructions.length - " Already loaded: ".length;
  const overSkill = `e${"x".repeat(overSkillLen - 1)}`;
  catalog["one-over"] = {
    kind: "return",
    response: { status: "loaded", items: [skill(overSkill)] },
  };

  const cases = [
    {
      name: "valid tool identity hits exact 250-char boundary",
      belts: ["exact-fit"],
      expectedLoaded: ["exact-fit"],
      assertText(text) {
        assert.equal(text.length, MAX_INSTRUCTIONS);
        assert.equal(text, `${exactToolPrefix}${exactTool}.`);
      },
    },
    {
      name: "single skill one char past 250 falls back without truncating base",
      belts: ["one-over"],
      expectedLoaded: ["one-over"],
      assertText(text) {
        assert.equal(text, `${serverInstructions} Pinned items loaded.`);
        assert.ok(!text.includes(overSkill));
      },
    },
    {
      name: "out-of-contract 200-char skill name stays display-safe and discoverable in status",
      belts: ["long-200"],
      expectedLoaded: ["long-200"],
      assertText(text) {
        assert.equal(text, `${serverInstructions} Pinned items loaded.`);
        assert.ok(!text.includes("l".repeat(200)));
      },
    },
    {
      name: "unavailable first then loaded skills and tools",
      belts: ["w-short", "r-mid", "f-err", "s-ok", "t-ok", "m-ok"],
      expectedLoaded: ["s-ok", "t-ok", "m-ok"],
      assertText(text) {
        assert.match(text, /Not loaded:.*w-short \(waiting\)/);
        assert.match(text, /and \d+ more\./);
        assert.doesNotMatch(text, /secret-/);
      },
    },
    {
      name: "loaded skills and tools first then unavailable pins",
      belts: ["m-ok", "t-ok", "s-ok", "f-err", "r-mid", "w-short"],
      expectedLoaded: ["m-ok", "t-ok", "s-ok"],
      assertText(text) {
        assert.match(text, /Not loaded:/);
        assert.match(text, /and \d+ more\./);
        assert.doesNotMatch(text, /secret-/);
      },
    },
    {
      name: "long loaded name interleaved with short unavailable and loaded pins",
      belts: ["s-ok", "long-200", "w-short", "t-ok"],
      expectedLoaded: ["s-ok", "long-200", "t-ok"],
      assertText(text) {
        assert.match(text, /Not loaded: w-short \(waiting\)/);
        assert.match(text, /and \d+ more\./);
        assert.doesNotMatch(text, /secret-/);
      },
    },
    {
      name: "timed-out pin mixed with successful pins stays bounded",
      belts: ["d-slow", "s-ok", "long-200"],
      timeoutMs: 15,
      expectedLoaded: ["s-ok", "long-200"],
      assertText(text) {
        assert.match(text, /Not loaded: d-slow \(timed-out\)/);
        assert.match(text, /and \d+ more\./);
        assert.doesNotMatch(text, /aborted-private-reason/);
        assert.doesNotMatch(text, /never-arrives/);
      },
    },
  ];

  for (let i = 0; i < cases.length; i++) {
    const scenario = cases[i];
    await t.test(scenario.name, async (st) => {
      const root = await makeTempRoot(st, `inst-budget-${i}-`);
      const backend = makeInertBackend(catalog);
      const server = await createServer({
        backend: backend.value,
        root,
        sessionId: `budget-session-${i}`,
        pinned: {
          belts: scenario.belts,
          ...(scenario.timeoutMs ? { timeoutMs: scenario.timeoutMs } : {}),
        },
      });
      const client = makeClient(server);

      const init = await client.initialize();
      assert.equal(init.capabilities.tools.listChanged, false);
      assertInstructionInvariants(init.instructions);
      scenario.assertText(init.instructions);

      const statusResult = await client.callTool("status");
      assert.equal(statusResult.isError, undefined);
      const statusText = statusResult.content[0].text;
      assert.match(
        statusText,
        new RegExp(`Own tools: ${ownToolTokens(false)} tokens`),
      );

      const recordedState = backend.calls.status.at(-1);
      assert.deepEqual(Object.keys(recordedState), scenario.expectedLoaded);

      for (const belt of scenario.expectedLoaded) {
        for (const item of catalog[belt].response.items) {
          const label =
            item.kind === "tool"
              ? `${belt}:${item.server}/${item.name}`
              : `${belt}:${item.name}`;
          assert.ok(
            statusText.includes(label),
            `status must expose loaded item ${label} even when omitted from instructions`,
          );
        }
      }

      assert.equal(backend.calls.search.length, 0);
      assert.equal(backend.calls.unload.length, 0);
      assert.equal(backend.calls.runTool.length, 0);
      assert.equal(backend.calls.readSkill.length, 0);
    });
  }
});

test("six advertised tool descriptors stay identical before load, after synthetic loads, and after session reopen", async (t) => {
  const root = await makeTempRoot(t, "inst-budget-tools-");
  const sessionId = "stable-tool-descriptors";
  const catalog = {
    "pinned-belt": {
      kind: "return",
      response: {
        status: "loaded",
        items: [
          {
            kind: "skill",
            name: "p".repeat(180),
            shown: "pinned skill",
          },
        ],
      },
    },
    "extra-skill-belt": {
      kind: "return",
      response: {
        status: "loaded",
        items: [
          {
            kind: "skill",
            name: "notes-style",
            shown: "notes style skill",
          },
        ],
      },
    },
    "extra-tool-belt": {
      kind: "return",
      response: {
        status: "loaded",
        items: [
          {
            kind: "tool",
            server: "alpha",
            name: "check_links",
            shown: "alpha/check_links",
          },
        ],
      },
    },
    "blocked-pin": {
      kind: "return",
      response: {
        status: "waiting",
        message: "private-approval-text",
      },
    },
  };

  const backend = makeInertBackend(catalog);
  const firstServer = await createServer({
    backend: backend.value,
    root,
    sessionId,
    pinned: { belts: ["blocked-pin", "pinned-belt"] },
  });
  const firstClient = makeClient(firstServer);

  const firstInit = await firstClient.initialize();
  assertInstructionInvariants(firstInit.instructions);
  assert.doesNotMatch(firstInit.instructions, /private-approval-text/);

  const beforeLoad = await firstClient.listTools();
  assert.deepEqual(
    beforeLoad.map((tool) => tool.name),
    EXPECTED_TOOL_NAMES,
  );
  assert.equal(beforeLoad.length, 6);

  const loadSkill = await firstClient.callTool("load", {
    name: "extra-skill-belt",
  });
  assert.equal(loadSkill.isError, undefined);
  const loadTool = await firstClient.callTool("load", {
    name: "extra-tool-belt",
  });
  assert.equal(loadTool.isError, undefined);

  const afterLoad = await firstClient.listTools();
  assert.deepEqual(afterLoad, beforeLoad);

  // Reopen the same temporary session without re-pinning.
  const reopenedBackend = makeInertBackend(catalog);
  const reopenedServer = await createServer({
    backend: reopenedBackend.value,
    root,
    sessionId,
  });
  const reopenedClient = makeClient(reopenedServer);

  const reopenedInit = await reopenedClient.initialize();
  assertInstructionInvariants(reopenedInit.instructions);
  assert.equal(reopenedInit.instructions, serverInstructions);

  const afterReopen = await reopenedClient.listTools();
  assert.deepEqual(afterReopen, beforeLoad);

  const reopenedStatus = await reopenedClient.callTool("status");
  assert.equal(reopenedStatus.isError, undefined);
  const reopenedText = reopenedStatus.content[0].text;
  assert.ok(reopenedText.includes(`pinned-belt:${"p".repeat(180)}`));
  assert.ok(reopenedText.includes("extra-skill-belt:notes-style"));
  assert.ok(reopenedText.includes("extra-tool-belt:alpha/check_links"));

  assert.equal(reopenedBackend.calls.load.length, 0);
  assert.equal(reopenedBackend.calls.search.length, 0);
  assert.equal(reopenedBackend.calls.unload.length, 0);
  assert.equal(reopenedBackend.calls.runTool.length, 0);
  assert.equal(reopenedBackend.calls.readSkill.length, 0);
  assert.equal(backend.calls.search.length, 0);
  assert.equal(backend.calls.unload.length, 0);
  assert.equal(backend.calls.runTool.length, 0);
  assert.equal(backend.calls.readSkill.length, 0);
});
