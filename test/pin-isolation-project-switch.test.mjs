import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import test from "node:test";
import { createAntigravityAdapter } from "../packages/adapters/antigravity/src/adapter.ts";
import { createCodexAdapter } from "../packages/adapters/codex/src/adapter.ts";
import { pinBelt } from "../packages/adapters/src/adapter-contract.ts";
import { nodePinFile, openPinStore } from "../packages/core/src/pin-store.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";

async function temporaryRoot(t, name) {
  const root = await mkdtemp(join(tmpdir(), `ct-switch-${name}-`));
  t.after(() => rm(root, { recursive: true, force: true }));
  return realpath(root);
}

async function projectSnapshot(project) {
  const tree = new Map();
  const entries = await readdir(project, {
    recursive: true,
    withFileTypes: true,
  });
  for (const entry of entries) {
    const path = join(entry.parentPath, entry.name);
    const name = relative(project, path);
    if (entry.isDirectory()) tree.set(name, "directory");
    else if (entry.isFile()) tree.set(name, await readFile(path));
    else assert.fail(`Unexpected project entry ${name}`);
  }
  return tree;
}

const skills = {
  "team/build": "compile-project",
  "team/review": "review-changes",
};

async function openSession(app, phase, agent, project, expected) {
  const sessionId = `${phase}-${agent}`;
  const store = openPinStore(nodePinFile(app, project));
  const belts = await store.forSession(agent, project);
  assert.deepEqual(belts, expected, `${sessionId} pin selection`);

  const calls = [];
  const server = await createServer({
    root: join(app, "sessions"),
    sessionId,
    pinned: { belts },
    backend: {
      async load(belt, options) {
        calls.push([belt, options.cause]);
        const name = skills[belt];
        return {
          status: "loaded",
          items: [{ kind: "skill", name, shown: name }],
        };
      },
      async status(state) {
        return JSON.stringify(state.loads);
      },
      search: assert.fail,
      runTool: assert.fail,
      readSkill: assert.fail,
    },
  });

  const init = await server.handle({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: {} },
  });
  assert.equal(init.error, undefined);
  assert.deepEqual(
    calls,
    expected.map((belt) => [belt, "automatic"]),
    sessionId,
  );
  for (const [belt, skill] of Object.entries(skills)) {
    assert.equal(
      init.result.instructions.includes(skill),
      expected.includes(belt),
      `${sessionId} startup skill ${skill}`,
    );
  }

  return async function checkStatus() {
    const status = await server.handle({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "status", arguments: {} },
    });
    assert.equal(status.error, undefined);
    assert.ok(!status.result.isError);
    const [loads] = status.result.content[0].text.split(/\r?\n/);
    const inventory = JSON.parse(loads);
    assert.deepEqual(Object.keys(inventory), expected, `${sessionId} status`);
    for (const belt of expected) {
      assert.deepEqual(
        inventory[belt].map((item) => item.name),
        [skills[belt]],
        sessionId,
      );
    }
  };
}

test("project pins stay with Codex and Antigravity when they trade projects and return", async (t) => {
  const first = await temporaryRoot(t, "first");
  const second = await temporaryRoot(t, "second");
  const app = await temporaryRoot(t, "state");
  for (const [project, label] of [
    [first, "first"],
    [second, "second"],
  ]) {
    const skill = join(project, ".agents", "skills", "existing");
    await mkdir(skill, { recursive: true });
    await writeFile(join(skill, "SKILL.md"), `# Existing ${label} skill\r\n`);
    await writeFile(join(project, "notes.txt"), `${label} project\n`);
  }
  const snapshot = () =>
    Promise.all([projectSnapshot(first), projectSnapshot(second)]);
  const before = await snapshot();

  const savePin = async ({ agent, belt, project }) => {
    const store = openPinStore(nodePinFile(app, project));
    await store.pin({ madeIn: agent, belt, project });
  };
  const codex = createCodexAdapter({
    threadId: "fixture-thread",
    openPage: assert.fail,
    manualWindow: async () => null,
    savePin,
  }).adapter;
  const antigravity = createAntigravityAdapter({
    surface: "terminal",
    conversationId: "fixture-conversation",
    openPage: assert.fail,
    savePin,
  }).adapter;

  const build = { agent: "codex", project: first, belt: "team/build" };
  const review = { agent: "antigravity", project: second, belt: "team/review" };
  assert.deepEqual(await pinBelt(codex, build), { by: "server" });
  assert.deepEqual(await snapshot(), before, "after pinning in Codex");
  assert.deepEqual(await pinBelt(antigravity, review), { by: "server" });
  assert.deepEqual(await snapshot(), before, "after pinning in Antigravity");

  async function checkPair(
    phase,
    codexProject,
    codexBelts,
    antigravityProject,
    antigravityBelts,
  ) {
    const checkCodex = await openSession(
      app,
      phase,
      "codex",
      codexProject,
      codexBelts,
    );
    const checkAntigravity = await openSession(
      app,
      phase,
      "antigravity",
      antigravityProject,
      antigravityBelts,
    );
    await checkCodex();
    await checkAntigravity();
    assert.deepEqual(await snapshot(), before, phase);
  }

  await checkPair("original", first, [build.belt], second, [review.belt]);
  await checkPair("exchanged", second, [], first, []);

  const store = openPinStore(nodePinFile(app, first));
  assert.equal(await store.unpin(build), true);
  assert.deepEqual(await store.list(), [review]);
  assert.deepEqual(
    await snapshot(),
    before,
    "after removing only the Codex pin",
  );
  await checkPair("returned", first, [], second, [review.belt]);
});
