import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createServer,
  ownToolTokens,
} from "../packages/server/src/mcp-server.ts";

const NORMAL_TOOL_NAMES = [
  "search",
  "load",
  "unload",
  "run_tool",
  "read_skill",
  "status",
];

function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function createMemoryBackend({ belts, skills, onLoad }) {
  const calls = [];
  const unloaded = [];

  return {
    calls,
    unloaded,
    value: {
      async search(args) {
        calls.push(["search", args]);
        return Object.keys(belts).sort().join(", ");
      },
      async load(name) {
        calls.push(["load", name]);
        if (onLoad) await onLoad(name);
        const items = belts[name];
        if (!items) {
          return { status: "refused", message: `${name} is not available` };
        }
        return { status: "loaded", items };
      },
      async unload(items) {
        calls.push(["unload", items]);
        unloaded.push(items);
      },
      async runTool(server, name, args) {
        calls.push(["runTool", server, name, args]);
        return {
          content: [{ type: "text", text: `ran:${server}/${name}` }],
        };
      },
      async readSkill(name, file) {
        calls.push(["readSkill", name, file]);
        if (!(name in skills)) {
          throw new Error(`unexpected backend delivery for ${name}`);
        }
        return skills[name];
      },
      async status(state) {
        const loadedBelts = Object.keys(state.loads).sort();
        const activeNames = new Set(
          Object.values(state.loads)
            .flat()
            .map((item) =>
              item.kind === "tool" ? `${item.server}/${item.name}` : item.name,
            ),
        );
        const loadedItems = [...activeNames].sort();
        const retained = Object.values(state.inContext)
          .filter((entry) => !activeNames.has(entry.name))
          .map((entry) => entry.name)
          .sort();
        const inContext = Object.values(state.inContext)
          .map((entry) => entry.name)
          .sort();
        return [
          `Loaded belts: ${loadedBelts.join(", ") || "none"}`,
          `Loaded items: ${loadedItems.join(", ") || "none"}`,
          `Retained in context: ${retained.join(", ") || "none"}`,
          `In context: ${inContext.join(", ") || "none"}`,
        ].join("\n");
      },
    },
  };
}

function createClient(server) {
  let nextId = 1;
  const send = (method, params) =>
    server.handle({
      jsonrpc: "2.0",
      id: nextId++,
      method,
      ...(params === undefined ? {} : { params }),
    });
  const listToolNames = async () => {
    const response = await send("tools/list");
    return response.result.tools.map((tool) => tool.name);
  };
  const callTool = async (name, args = {}) =>
    (await send("tools/call", { name, arguments: args })).result;
  const callText = async (name, args = {}) =>
    (await callTool(name, args)).content[0].text;
  const callJson = async (name, args = {}) =>
    JSON.parse(await callText(name, args));
  return { send, listToolNames, callTool, callText, callJson };
}

function parseStatus(text) {
  const lines = Object.fromEntries(
    text.split(/\r?\n/).map((line) => {
      const idx = line.indexOf(": ");
      return [line.slice(0, idx), line.slice(idx + 2)];
    }),
  );
  const splitList = (value) =>
    value === "none" ? [] : value.split(", ").filter(Boolean);
  return {
    loadedBelts: splitList(lines["Loaded belts"]),
    loadedItems: splitList(lines["Loaded items"]),
    retained: splitList(lines["Retained in context"]),
    inContext: splitList(lines["In context"]),
    ownTools: lines["Own tools"],
  };
}

test("separate sessions stay isolated across interleaved loads, single-session unload, and restarts", async (t) => {
  const rawRoot = await mkdtemp(join(tmpdir(), "ct-toolbelts-sessions-"));
  const root = await realpath(rawRoot);
  t.after(() => rm(root, { recursive: true, force: true }));

  const alphaSpec = {
    belts: {
      "shared-belt": [
        {
          kind: "skill",
          name: "alpha-skill",
          shown: "skill alpha-skill: Alpha drafting guide",
        },
        {
          kind: "tool",
          server: "alpha_srv",
          name: "alpha_tool",
          shown: "tool alpha_tool(): Alpha helper",
        },
      ],
    },
    skills: {
      "alpha-skill": "Alpha full instructions for session alpha.",
    },
  };
  const betaSpec = {
    belts: {
      "shared-belt": [
        {
          kind: "skill",
          name: "beta-skill",
          shown: "skill beta-skill: Beta review guide",
        },
        {
          kind: "tool",
          server: "beta_srv",
          name: "beta_tool",
          shown: "tool beta_tool(): Beta helper",
        },
      ],
    },
    skills: {
      "beta-skill": "Beta full instructions for session beta.",
    },
  };

  const alphaEntered = deferred();
  const releaseAlpha = deferred();
  const betaEntered = deferred();

  const alphaBackend1 = createMemoryBackend({
    ...alphaSpec,
    async onLoad(name) {
      if (name === "shared-belt") {
        alphaEntered.resolve();
        await releaseAlpha.promise;
      }
    },
  });
  const betaBackend1 = createMemoryBackend({
    ...betaSpec,
    async onLoad(name) {
      if (name === "shared-belt") {
        betaEntered.resolve();
      }
    },
  });

  const alphaServer1 = await createServer({
    backend: alphaBackend1.value,
    root,
    sessionId: "session-alpha",
  });
  const betaServer1 = await createServer({
    backend: betaBackend1.value,
    root,
    sessionId: "session-beta",
  });
  const alpha1 = createClient(alphaServer1);
  const beta1 = createClient(betaServer1);

  assert.deepEqual(await alpha1.listToolNames(), NORMAL_TOOL_NAMES);
  assert.deepEqual(await beta1.listToolNames(), NORMAL_TOOL_NAMES);

  // Interleave loads of the same belt name with different contents.
  const alphaLoadPromise = alpha1.callJson("load", { name: "shared-belt" });
  await alphaEntered.promise;

  const betaLoadPromise = beta1.callJson("load", { name: "shared-belt" });
  await betaEntered.promise;
  const betaLoaded = await betaLoadPromise;

  assert.equal(betaLoaded.status, "loaded");
  assert.deepEqual(
    betaLoaded.items.map((item) => item.name),
    ["beta-skill", "beta_srv/beta_tool"],
  );

  // Read beta's skill while alpha's load is still in flight.
  assert.equal(
    await beta1.callText("read_skill", { name: "beta-skill" }),
    betaSpec.skills["beta-skill"],
  );

  // Now finish alpha's load and read alpha's skill.
  releaseAlpha.resolve();
  const alphaLoaded = await alphaLoadPromise;
  assert.equal(alphaLoaded.status, "loaded");
  assert.deepEqual(
    alphaLoaded.items.map((item) => item.name),
    ["alpha-skill", "alpha_srv/alpha_tool"],
  );
  assert.equal(
    await alpha1.callText("read_skill", { name: "alpha-skill" }),
    alphaSpec.skills["alpha-skill"],
  );

  // Absent skills fail before backend delivery in each session.
  const alphaReadBeta = await alpha1.callTool("read_skill", {
    name: "beta-skill",
  });
  assert.equal(alphaReadBeta.isError, true);
  assert.match(alphaReadBeta.content[0].text, /not loaded/);

  const betaReadAlpha = await beta1.callTool("read_skill", {
    name: "alpha-skill",
  });
  assert.equal(betaReadAlpha.isError, true);
  assert.match(betaReadAlpha.content[0].text, /not loaded/);

  assert.deepEqual(
    alphaBackend1.calls
      .filter(([kind]) => kind === "readSkill")
      .map(([, name]) => name),
    ["alpha-skill"],
  );
  assert.deepEqual(
    betaBackend1.calls
      .filter(([kind]) => kind === "readSkill")
      .map(([, name]) => name),
    ["beta-skill"],
  );

  // Unload in only session alpha; session beta stays loaded.
  const alphaUnloaded = await alpha1.callJson("unload", {
    name: "shared-belt",
  });
  assert.equal(alphaUnloaded.unloaded, "shared-belt");
  assert.deepEqual(alphaUnloaded.stillLoaded, []);
  assert.deepEqual(
    alphaUnloaded.staysInContext.map((entry) => entry.name).sort(),
    ["alpha-skill", "alpha_srv/alpha_tool"],
  );

  // Recreate both servers against the same shared root with fresh backends.
  const alphaBackend2 = createMemoryBackend(alphaSpec);
  const betaBackend2 = createMemoryBackend(betaSpec);
  const alphaServer2 = await createServer({
    backend: alphaBackend2.value,
    root,
    sessionId: "session-alpha",
  });
  const betaServer2 = await createServer({
    backend: betaBackend2.value,
    root,
    sessionId: "session-beta",
  });
  const alpha2 = createClient(alphaServer2);
  const beta2 = createClient(betaServer2);

  // Status after restart reflects each session's own items and retained context.
  const alphaStatus = parseStatus(await alpha2.callText("status"));
  assert.deepEqual(alphaStatus.loadedBelts, []);
  assert.deepEqual(alphaStatus.loadedItems, []);
  assert.deepEqual(alphaStatus.retained, [
    "alpha-skill",
    "alpha_srv/alpha_tool",
  ]);
  assert.deepEqual(alphaStatus.inContext, [
    "alpha-skill",
    "alpha_srv/alpha_tool",
  ]);
  assert.equal(alphaStatus.ownTools, `${ownToolTokens(false)} tokens`);

  const betaStatus = parseStatus(await beta2.callText("status"));
  assert.deepEqual(betaStatus.loadedBelts, ["shared-belt"]);
  assert.deepEqual(betaStatus.loadedItems, [
    "beta-skill",
    "beta_srv/beta_tool",
  ]);
  assert.deepEqual(betaStatus.retained, []);
  assert.deepEqual(betaStatus.inContext, ["beta-skill", "beta_srv/beta_tool"]);
  assert.equal(betaStatus.ownTools, `${ownToolTokens(false)} tokens`);

  // After restart, reading an unloaded or foreign skill fails before backend delivery.
  const alphaReadOwnAfterUnload = await alpha2.callTool("read_skill", {
    name: "alpha-skill",
  });
  assert.equal(alphaReadOwnAfterUnload.isError, true);
  assert.match(alphaReadOwnAfterUnload.content[0].text, /not loaded/);

  const alphaReadBetaAfterRestart = await alpha2.callTool("read_skill", {
    name: "beta-skill",
  });
  assert.equal(alphaReadBetaAfterRestart.isError, true);
  assert.match(alphaReadBetaAfterRestart.content[0].text, /not loaded/);

  const betaReadAlphaAfterRestart = await beta2.callTool("read_skill", {
    name: "alpha-skill",
  });
  assert.equal(betaReadAlphaAfterRestart.isError, true);
  assert.match(betaReadAlphaAfterRestart.content[0].text, /not loaded/);

  assert.deepEqual(
    alphaBackend2.calls.filter(([kind]) => kind === "readSkill"),
    [],
  );

  // Session beta still reads its own skill and runs its own tool after restart.
  assert.equal(
    await beta2.callText("read_skill", { name: "beta-skill" }),
    betaSpec.skills["beta-skill"],
  );
  assert.equal(
    await beta2.callText("run_tool", {
      name: "beta_srv/beta_tool",
      arguments: {},
    }),
    "ran:beta_srv/beta_tool",
  );
  assert.deepEqual(
    betaBackend2.calls
      .filter(([kind]) => kind === "readSkill")
      .map(([, name]) => name),
    ["beta-skill"],
  );

  // The six normal tool names are unchanged after all operations and restarts.
  assert.deepEqual(await alpha2.listToolNames(), NORMAL_TOOL_NAMES);
  assert.deepEqual(await beta2.listToolNames(), NORMAL_TOOL_NAMES);
});
