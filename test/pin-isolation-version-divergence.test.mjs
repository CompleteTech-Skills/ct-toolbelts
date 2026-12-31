import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import test from "node:test";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { createAntigravityAdapter } from "../packages/adapters/antigravity/src/adapter.ts";
import { createCodexAdapter } from "../packages/adapters/codex/src/adapter.ts";
import { pinBelt } from "../packages/adapters/src/adapter-contract.ts";
import { nodePinFile, openPinStore } from "../packages/core/src/pin-store.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";

const BELT = "shared/revisioned";
const INVENTORIES = {
  "codex-r1": {
    skill: "codex-r1-skill",
    description: "Codex revision one skill description",
    body: "Synthetic Codex revision one skill body.",
    tool: "codex_r1_tool",
  },
  "codex-r2": {
    skill: "codex-r2-skill",
    description: "Codex revision two skill description",
    body: "Synthetic Codex revision two skill body.",
    tool: "codex_r2_tool",
  },
  "antigravity-r1": {
    skill: "antigravity-r1-skill",
    description: "Antigravity revision one skill description",
    body: "Synthetic Antigravity revision one skill body.",
    tool: "antigravity_r1_tool",
  },
  "antigravity-r2": {
    skill: "antigravity-r2-skill",
    description: "Antigravity revision two skill description",
    body: "Synthetic Antigravity revision two skill body.",
    tool: "antigravity_r2_tool",
  },
};

let sessionSequence = 0;

async function treeSnapshot(root) {
  const entries = [];
  async function walk(folder) {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      const name = relative(root, path).split("\\").join("/");
      if (entry.isDirectory()) {
        entries.push([name, "directory"]);
        await walk(path);
      } else if (entry.isFile()) {
        const digest = createHash("sha256")
          .update(await readFile(path))
          .digest("hex");
        entries.push([name, digest]);
      } else {
        entries.push([name, entry.isSymbolicLink() ? "symlink" : "other"]);
      }
    }
  }
  await walk(root);
  return entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

function makeBackend(inventory) {
  const item = {
    kind: "skill",
    name: inventory.skill,
    shown: `skill ${inventory.skill}: ${inventory.description}`,
  };
  const tool = {
    kind: "tool",
    server: "fixture-server",
    name: inventory.tool,
    shown: `tool fixture-server/${inventory.tool}: Synthetic fixture tool`,
  };
  return {
    async search() {
      return "synthetic search";
    },
    async load(belt) {
      assert.equal(belt, BELT);
      return { status: "loaded", items: [item, tool] };
    },
    async runTool(server, name) {
      assert.equal(server, "fixture-server");
      assert.equal(name, inventory.tool);
      return { content: [{ type: "text", text: `result ${name}` }] };
    },
    async readSkill(name) {
      assert.equal(name, inventory.skill);
      return inventory.body;
    },
    async status(state) {
      const loaded = Object.values(state.loads).flat();
      return [
        `Belts: ${Object.keys(state.loads).join(", ") || "none"}`,
        `Inventory: ${loaded.map((entry) => entry.shown).join(" | ") || "none"}`,
      ].join("\n");
    },
  };
}

function makeClient(server) {
  const send = (method, params) =>
    server.handle({
      jsonrpc: "2.0",
      id: 1,
      method,
      ...(params ? { params } : {}),
    });
  return {
    async initialize() {
      return send("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: {},
      });
    },
    async call(name, args = {}) {
      const response = await send("tools/call", { name, arguments: args });
      assert.equal(response.error, undefined, response.error?.message);
      return response.result.content[0].text;
    },
  };
}

test("same belt pins keep divergent revisions isolated across sessions", async (t) => {
  const rawRoot = await mkdtemp(join(tmpdir(), "ct-pin-divergence-"));
  const root = await realpath(rawRoot);
  t.after(() => rm(root, { recursive: true, force: true }));

  const project = resolve(join(root, "project"));
  const settings = join(root, "settings");
  await mkdir(join(project, ".agents", "skills", "preexisting"), {
    recursive: true,
  });
  await mkdir(join(project, "src"), { recursive: true });
  await mkdir(join(project, "case"), { recursive: true });
  await writeFile(
    join(project, ".agents", "skills", "preexisting", "SKILL.md"),
    "Existing project skill.\r\n",
    "utf8",
  );
  await writeFile(join(project, "src", "app.js"), "export {};\r\n", "utf8");
  await writeFile(join(project, "case", "a"), "lowercase", "utf8");
  await writeFile(join(project, "case", "B"), "uppercase", "utf8");
  const initialTree = await treeSnapshot(project);
  assert.deepEqual(
    initialTree.filter(([name]) => name.startsWith("case/")),
    [
      ["case/B", createHash("sha256").update("uppercase").digest("hex")],
      ["case/a", createHash("sha256").update("lowercase").digest("hex")],
    ],
    "tree snapshots use locale-independent path ordering",
  );
  const store = openPinStore(nodePinFile(settings, project));
  const savePin = async (pin) =>
    store.pin({ belt: pin.belt, project: pin.project, madeIn: pin.agent });
  const codex = createCodexAdapter({
    threadId: "offline-codex-fixture",
    openPage: async () => "opened",
    savePin,
    manualWindow: async () => null,
  }).adapter;
  const antigravity = createAntigravityAdapter({
    surface: "terminal",
    conversationId: "offline-antigravity-fixture",
    openPage: async () => "opened",
    savePin,
  }).adapter;

  const pin = (agent) => ({ belt: BELT, agent, project });
  const assertProjectUnchanged = async (step) =>
    assert.deepEqual(await treeSnapshot(project), initialTree, step);
  const pinWithAdapter = async (adapter, agent, step) => {
    assert.deepEqual(await pinBelt(adapter, pin(agent)), { by: "server" });
    await assertProjectUnchanged(step);
  };
  const openSession = async (agent, revision) => {
    const belts = await store.forSession(agent, project);
    const server = await createServer({
      backend: makeBackend(INVENTORIES[revision]),
      root: join(root, "sessions", agent),
      sessionId: `${agent}-${++sessionSequence}`,
      pinned: { belts },
    });
    const client = makeClient(server);
    const initialized = await client.initialize();
    assert.equal(initialized.error, undefined, initialized.error?.message);
    return client;
  };
  const assertInventory = async (client, revision) => {
    const inventory = INVENTORIES[revision];
    const status = await client.call("status");
    assert.match(
      status,
      new RegExp(BELT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    );
    assert.match(status, new RegExp(inventory.skill));
    assert.match(status, new RegExp(inventory.description));
    for (const other of Object.values(INVENTORIES)) {
      if (other === inventory) continue;
      assert.doesNotMatch(status, new RegExp(other.skill));
      assert.doesNotMatch(status, new RegExp(other.description));
      assert.doesNotMatch(status, new RegExp(other.tool));
    }
    assert.equal(
      await client.call("read_skill", { name: inventory.skill }),
      inventory.body,
    );
    assert.equal(
      await client.call("run_tool", {
        name: `fixture-server/${inventory.tool}`,
        arguments: {},
      }),
      `result ${inventory.tool}`,
    );
  };

  await pinWithAdapter(codex, "codex", "project tree after Codex pin");
  await pinWithAdapter(
    antigravity,
    "antigravity",
    "project tree after Antigravity pin",
  );
  let codexSession = await openSession("codex", "codex-r1");
  const antigravitySession = await openSession("antigravity", "antigravity-r1");
  await assertInventory(codexSession, "codex-r1");
  await assertInventory(antigravitySession, "antigravity-r1");
  await assertProjectUnchanged("project tree after opening both sessions");

  codexSession = await openSession("codex", "codex-r2");
  await assertInventory(codexSession, "codex-r2");
  await assertInventory(antigravitySession, "antigravity-r1");
  await assertProjectUnchanged(
    "project tree after reopening Codex at revision two",
  );

  assert.equal(await store.unpin(pin("codex")), true);
  await assertProjectUnchanged("project tree after unpinning Codex");
  const unpinnedCodex = await openSession("codex", "codex-r2");
  assert.match(await unpinnedCodex.call("status"), /Belts: none/);
  assert.doesNotMatch(await unpinnedCodex.call("status"), /codex-r2-skill/);
  await assertInventory(antigravitySession, "antigravity-r1");

  await pinWithAdapter(codex, "codex", "project tree after re-pinning Codex");
  codexSession = await openSession("codex", "codex-r1");
  await assertInventory(codexSession, "codex-r1");
  const antigravitySessionR2 = await openSession(
    "antigravity",
    "antigravity-r2",
  );
  await assertInventory(antigravitySessionR2, "antigravity-r2");
  await assertInventory(codexSession, "codex-r1");
  await assertProjectUnchanged(
    "project tree after reopening Antigravity at revision two",
  );

  assert.equal(await store.unpin(pin("antigravity")), true);
  await assertProjectUnchanged("project tree after unpinning Antigravity");
  const unpinnedAntigravity = await openSession(
    "antigravity",
    "antigravity-r2",
  );
  assert.match(await unpinnedAntigravity.call("status"), /Belts: none/);
  assert.doesNotMatch(
    await unpinnedAntigravity.call("status"),
    /antigravity-r2-skill/,
  );
  await assertInventory(codexSession, "codex-r1");
  await assertProjectUnchanged("final project tree snapshot");
});
