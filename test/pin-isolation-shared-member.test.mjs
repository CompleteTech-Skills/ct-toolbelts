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

const SHARED = {
  kind: "skill",
  name: "shared-skill",
  shown: "skill shared-skill: Synthetic shared item",
};
const CODEX_ONLY = {
  kind: "skill",
  name: "codex-only",
  shown: "skill codex-only: Synthetic Codex item",
};
const ANTIGRAVITY_ONLY = {
  kind: "skill",
  name: "antigravity-only",
  shown: "skill antigravity-only: Synthetic Antigravity item",
};
let startSequence = 0;

async function projectInventory(project) {
  const files = [];
  async function walk(folder) {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) {
        await walk(path);
      } else if (entry.isFile()) {
        const bytes = await readFile(path);
        files.push([
          relative(project, path),
          createHash("sha256").update(bytes).digest("hex"),
        ]);
      }
    }
  }
  await walk(project);
  return files.sort(([left], [right]) => left.localeCompare(right));
}

function makeBackend(itemsByBelt, loads) {
  return {
    async search() {
      return "synthetic fixture search";
    },
    async load(belt, options) {
      assert.equal(options.cause, "automatic");
      loads.push(belt);
      return { status: "loaded", items: itemsByBelt[belt] };
    },
    async runTool() {
      throw new Error("fixture has no tools");
    },
    async readSkill(name) {
      return `Synthetic skill ${name}`;
    },
    async status(state) {
      const belts = Object.keys(state.loads).join(", ") || "nothing";
      const items = Object.values(state.loads)
        .flat()
        .map((item) => item.name)
        .join(", ");
      return `Loaded: ${belts}\nItems: ${items || "nothing"}`;
    },
  };
}

async function startAgent({ agent, root, project, store, itemsByBelt }) {
  const belts = await store.forSession(agent, project);
  const loads = [];
  const server = await createServer({
    backend: makeBackend(itemsByBelt, loads),
    root: join(root, "sessions", agent),
    sessionId: `${agent}-session-${++startSequence}`,
    pinned: { belts },
  });
  const initialized = await server.handle({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: {} },
  });
  const statusResponse = await server.handle({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "status", arguments: {} },
  });
  return {
    server,
    belts,
    loads,
    instructions: initialized.result.instructions,
    status: statusResponse.result.content[0].text,
  };
}

test("Codex and Antigravity keep shared pinned members within their own sessions", async (t) => {
  const rawRoot = await mkdtemp(join(tmpdir(), "ct-pin-isolation-"));
  const root = await realpath(rawRoot);
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = resolve(join(root, "disposable-project"));
  const settings = join(root, "disposable-settings");
  const placeholder = join(project, ".agents", "skills", "placeholder.md");
  await mkdir(join(project, ".agents", "skills"), { recursive: true });
  await mkdir(join(project, "src"), { recursive: true });
  await writeFile(placeholder, "pre-existing placeholder\r\n", "utf8");
  await writeFile(join(project, "src", "app.js"), "export {}\r\n", "utf8");

  const store = openPinStore(nodePinFile(settings, project));
  const savePin = async (pin) => {
    await store.pin({
      belt: pin.belt,
      project: pin.project,
      madeIn: pin.agent,
    });
  };
  const codex = createCodexAdapter({
    threadId: "fixture-codex",
    openPage: async () => "opened",
    savePin,
    manualWindow: async () => null,
  }).adapter;
  const antigravity = createAntigravityAdapter({
    surface: "terminal",
    conversationId: "fixture-antigravity",
    openPage: async () => "opened",
    savePin,
  }).adapter;
  const codexBelts = {
    "codex/selected": [SHARED, CODEX_ONLY],
  };
  const antigravityBelts = {
    "antigravity/selected": [SHARED, ANTIGRAVITY_ONLY],
  };
  const inventoryBefore = await projectInventory(project);
  const pin = (belt, agent) => ({ belt, agent, project });

  assert.deepEqual(await pinBelt(codex, pin("codex/selected", "codex")), {
    by: "server",
  });
  assert.deepEqual(
    await pinBelt(antigravity, pin("antigravity/selected", "antigravity")),
    { by: "server" },
  );
  assert.deepEqual(await projectInventory(project), inventoryBefore);
  assert.equal(
    await readFile(placeholder, "utf8"),
    "pre-existing placeholder\r\n",
  );

  let codexRun = await startAgent({
    agent: "codex",
    root,
    project,
    store,
    itemsByBelt: codexBelts,
  });
  let antigravityRun = await startAgent({
    agent: "antigravity",
    root,
    project,
    store,
    itemsByBelt: antigravityBelts,
  });
  assert.deepEqual(codexRun.belts, ["codex/selected"]);
  assert.deepEqual(antigravityRun.belts, ["antigravity/selected"]);
  assert.deepEqual(codexRun.loads, ["codex/selected"]);
  assert.deepEqual(antigravityRun.loads, ["antigravity/selected"]);
  assert.match(codexRun.instructions, /shared-skill/);
  assert.match(codexRun.instructions, /codex-only/);
  assert.doesNotMatch(codexRun.instructions, /antigravity-only/);
  assert.match(antigravityRun.instructions, /shared-skill/);
  assert.match(antigravityRun.instructions, /antigravity-only/);
  assert.doesNotMatch(antigravityRun.instructions, /codex-only/);
  assert.match(codexRun.status, /codex\/selected/);
  assert.match(codexRun.status, /shared-skill/);
  assert.match(codexRun.status, /codex-only/);
  assert.match(antigravityRun.status, /antigravity\/selected/);
  assert.match(antigravityRun.status, /shared-skill/);
  assert.match(antigravityRun.status, /antigravity-only/);

  assert.equal(await store.unpin(pin("codex/selected", "codex")), true);
  codexRun = await startAgent({
    agent: "codex",
    root,
    project,
    store,
    itemsByBelt: codexBelts,
  });
  assert.deepEqual(codexRun.belts, []);
  assert.deepEqual(codexRun.loads, []);
  assert.doesNotMatch(codexRun.instructions, /shared-skill|codex-only/);
  assert.doesNotMatch(codexRun.status, /shared-skill|codex-only/);
  assert.match(antigravityRun.instructions, /shared-skill/);
  assert.match(antigravityRun.status, /shared-skill/);
  assert.deepEqual(await projectInventory(project), inventoryBefore);

  assert.deepEqual(await pinBelt(codex, pin("codex/selected", "codex")), {
    by: "server",
  });
  codexRun = await startAgent({
    agent: "codex",
    root,
    project,
    store,
    itemsByBelt: codexBelts,
  });
  assert.match(codexRun.instructions, /shared-skill/);
  assert.match(codexRun.status, /shared-skill/);
  assert.match(antigravityRun.instructions, /shared-skill/);

  assert.equal(
    await store.unpin(pin("antigravity/selected", "antigravity")),
    true,
  );
  antigravityRun = await startAgent({
    agent: "antigravity",
    root,
    project,
    store,
    itemsByBelt: antigravityBelts,
  });
  assert.deepEqual(antigravityRun.belts, []);
  assert.deepEqual(antigravityRun.loads, []);
  assert.doesNotMatch(
    antigravityRun.instructions,
    /shared-skill|antigravity-only/,
  );
  assert.doesNotMatch(antigravityRun.status, /shared-skill|antigravity-only/);
  assert.match(codexRun.instructions, /shared-skill/);
  assert.match(codexRun.status, /shared-skill/);
  assert.deepEqual(await projectInventory(project), inventoryBefore);
});
