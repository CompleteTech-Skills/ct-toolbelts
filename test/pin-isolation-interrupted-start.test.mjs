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
import { tmpdir } from "node:os";
import { basename, join, relative, resolve, sep } from "node:path";
import test from "node:test";
import { createAntigravityAdapter } from "../packages/adapters/antigravity/src/adapter.ts";
import { createCodexAdapter } from "../packages/adapters/codex/src/adapter.ts";
import { pinBelt } from "../packages/adapters/src/adapter-contract.ts";
import { nodePinFile, openPinStore } from "../packages/core/src/pin-store.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";

const INSTRUCTION_BUDGET = 250;

const DIRECTIONS = [
  { failingAgent: "codex", healthyAgent: "antigravity" },
  { failingAgent: "antigravity", healthyAgent: "codex" },
];

const FAILURE_MODES = [
  { name: "rejected load", expectedStatus: "failed", kind: "reject" },
  { name: "refused load", expectedStatus: "refused", kind: "refuse" },
];

let sessionSequence = 0;

function deferred() {
  let resolvePromise;
  let rejectPromise;
  const promise = new Promise((res, rej) => {
    resolvePromise = res;
    rejectPromise = rej;
  });
  return { promise, resolve: resolvePromise, reject: rejectPromise };
}

async function assertSavedPins(root, settings, pins) {
  const expectedPath = join(settings, "pins.json");
  assert.deepEqual(JSON.parse(await readFile(expectedPath, "utf8")), {
    format: 1,
    pins,
  });
  const entries = await readdir(root, { recursive: true });
  assert.deepEqual(
    entries.filter((entry) => basename(entry).toLowerCase() === "pins.json"),
    [relative(root, expectedPath)],
  );
}

async function treeSnapshot(root) {
  const entries = [];
  async function walk(folder) {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const absolute = join(folder, entry.name);
      const name = relative(root, absolute).split(sep).join("/");
      if (entry.isDirectory()) {
        entries.push(["directory", name]);
        await walk(absolute);
      } else if (entry.isFile()) {
        const digest = createHash("sha256")
          .update(await readFile(absolute))
          .digest("hex");
        entries.push(["file", name, digest]);
      } else {
        entries.push(["other", name, entry.isSymbolicLink() ? "link" : ""]);
      }
    }
  }
  await walk(root);
  return entries.sort(([kindA, nameA], [kindB, nameB]) => {
    if (kindA !== kindB) return kindA < kindB ? -1 : 1;
    return nameA < nameB ? -1 : nameA > nameB ? 1 : 0;
  });
}

function makeBackend({ itemsByBelt, heldBelt, onLoadStarted }) {
  const loadCalls = [];
  const readSkillCalls = [];
  const runToolCalls = [];
  const backend = {
    async search() {
      return "synthetic offline search";
    },
    async load(belt, options) {
      assert.equal(options?.cause, "automatic");
      assert.equal(options?.signal?.aborted, false);
      loadCalls.push(belt);
      if (heldBelt && belt === heldBelt.belt) {
        onLoadStarted?.();
        return heldBelt.deferred.promise;
      }
      const items = itemsByBelt[belt];
      return items
        ? { status: "loaded", items }
        : { status: "refused", message: `Unknown synthetic belt: ${belt}` };
    },
    async readSkill(name) {
      readSkillCalls.push(name);
      return `Synthetic skill body: ${name}`;
    },
    async runTool(server, name, args) {
      runToolCalls.push({ server, name, args });
      return { content: [{ type: "text", text: `ran ${server}/${name}` }] };
    },
    async lookUpTool({ server, name }) {
      return { server, name, schema: {} };
    },
    async runScript() {
      return { ok: true };
    },
    async status(state) {
      const belts = Object.keys(state.loads).sort();
      const items = Object.values(state.loads)
        .flat()
        .map((entry) =>
          entry.kind === "tool" ? `${entry.server}/${entry.name}` : entry.name,
        )
        .sort();
      return `Belts: ${belts.join(", ") || "none"}; Items: ${items.join(", ") || "none"}`;
    },
  };
  return { backend, loadCalls, readSkillCalls, runToolCalls };
}

function makeClient(server) {
  let id = 0;
  return async (method, params) => {
    const reqId = `interrupted-${++id}`;
    const response = await server.handle({
      jsonrpc: "2.0",
      id: reqId,
      method,
      ...(params === undefined ? {} : { params }),
    });
    assert.ok(response);
    assert.equal(response.id, reqId);
    assert.equal(response.error, undefined);
    return response.result;
  };
}

function makeAdapters(savePin) {
  return {
    codex: createCodexAdapter({
      threadId: "simulated-codex-thread",
      openPage: async () => "opened",
      savePin,
      manualWindow: async () => null,
    }).adapter,
    antigravity: createAntigravityAdapter({
      surface: "terminal",
      conversationId: "simulated-antigravity-conversation",
      openPage: async () => "opened",
      savePin,
    }).adapter,
  };
}

function beltFixtures(failingAgent, healthyAgent) {
  const failingBelt = `team/${failingAgent}-failing`;
  const healthyBelt = `team/${healthyAgent}-healthy`;
  const failingSkill = `${failingAgent}-fail-skill`;
  const healthySkill = `${healthyAgent}-ok-skill`;
  const failingTool = { server: `${failingAgent}fail`, name: "check" };
  const healthyTool = { server: `${healthyAgent}ok`, name: "check" };
  return {
    failingBelt,
    healthyBelt,
    failingSkill,
    healthySkill,
    failingTool,
    healthyTool,
    itemsByBelt: {
      [failingBelt]: [
        {
          kind: "skill",
          name: failingSkill,
          shown: `skill ${failingSkill}: Synthetic failing item`,
        },
        {
          kind: "tool",
          server: failingTool.server,
          name: failingTool.name,
          shown: `tool ${failingTool.server}/${failingTool.name}: Synthetic failing tool`,
        },
      ],
      [healthyBelt]: [
        {
          kind: "skill",
          name: healthySkill,
          shown: `skill ${healthySkill}: Synthetic healthy item`,
        },
        {
          kind: "tool",
          server: healthyTool.server,
          name: healthyTool.name,
          shown: `tool ${healthyTool.server}/${healthyTool.name}: Synthetic healthy tool`,
        },
      ],
    },
  };
}

function assertHealthySession({ init, statusText, fx }) {
  assert.ok(init.instructions.length <= INSTRUCTION_BUDGET);
  assert.match(init.instructions, new RegExp(fx.healthySkill));
  assert.match(
    init.instructions,
    new RegExp(`${fx.healthyTool.server}/${fx.healthyTool.name}`),
  );
  assert.doesNotMatch(init.instructions, /Not loaded|failed|refused/);
  assert.doesNotMatch(
    init.instructions,
    new RegExp(
      `${fx.failingBelt}|${fx.failingSkill}|${fx.failingTool.server}/${fx.failingTool.name}`,
    ),
  );
  assert.equal(
    statusText,
    `Belts: ${fx.healthyBelt}; Items: ${fx.healthySkill}, ${fx.healthyTool.server}/${fx.healthyTool.name}\n` +
      statusText.slice(statusText.indexOf("\n") + 1),
  );
  assert.doesNotMatch(
    statusText,
    new RegExp(
      `${fx.failingBelt}|${fx.failingSkill}|${fx.failingTool.server}/${fx.failingTool.name}`,
    ),
  );
}

test("interrupted startup keeps failed pin isolated from healthy agent in both directions", async (t) => {
  for (const { failingAgent, healthyAgent } of DIRECTIONS) {
    for (const mode of FAILURE_MODES) {
      await t.test(
        `${failingAgent} fails (${mode.name}) while ${healthyAgent} starts cleanly`,
        async (sub) => {
          const rawRoot = await mkdtemp(
            join(tmpdir(), "ct-pin-interrupted-start-"),
          );
          const root = await realpath(rawRoot);
          const heldLoad = deferred();
          let failingServerPromise;
          sub.after(async () => {
            // Release the pending startup even if an overlap assertion fails.
            heldLoad.resolve({ status: "refused", message: "Test cleanup" });
            try {
              await failingServerPromise;
            } finally {
              await rm(root, { recursive: true, force: true });
            }
          });

          const project = resolve(join(root, "shared-project"));
          const settings = resolve(join(root, "settings"));
          const fixtureSkillPath = join(
            project,
            ".agents",
            "skills",
            "existing-skill",
            "SKILL.md",
          );
          await mkdir(join(project, ".agents", "skills", "existing-skill"), {
            recursive: true,
          });
          await mkdir(join(project, "src"), { recursive: true });
          await writeFile(
            fixtureSkillPath,
            "# Preexisting project skill\r\n",
            "utf8",
          );
          await writeFile(
            join(project, "src", "app.js"),
            "export {};\r\n",
            "utf8",
          );

          const treeBefore = await treeSnapshot(project);
          const fx = beltFixtures(failingAgent, healthyAgent);
          const failingPin = {
            belt: fx.failingBelt,
            agent: failingAgent,
            project,
          };
          const healthyPin = {
            belt: fx.healthyBelt,
            agent: healthyAgent,
            project,
          };

          const bothPins = [failingPin, healthyPin];
          const expectedWrites = [[failingPin], bothPins, [healthyPin]];
          let writeCount = 0;
          const file = nodePinFile(settings, project);
          const store = openPinStore({
            ...file,
            async replace(text) {
              await file.replace(text);
              await assertSavedPins(root, settings, expectedWrites[writeCount]);
              writeCount++;
            },
          });
          const adapters = makeAdapters(async (pin) => {
            await store.pin({
              belt: pin.belt,
              project: pin.project,
              madeIn: pin.agent,
            });
          });

          // Pin one project belt for each simulated agent.
          assert.deepEqual(await pinBelt(adapters[failingAgent], failingPin), {
            by: "server",
          });
          assert.equal(writeCount, 1);
          assert.deepEqual(await treeSnapshot(project), treeBefore);
          assert.deepEqual(await pinBelt(adapters[healthyAgent], healthyPin), {
            by: "server",
          });
          assert.equal(writeCount, 2);
          assert.deepEqual(await store.list(), bothPins);
          assert.deepEqual(await treeSnapshot(project), treeBefore);

          // Hold the failing agent's automatic startup load pending.
          const loadStarted = deferred();
          const failingBelts = await store.forSession(failingAgent, project);
          assert.deepEqual(failingBelts, [fx.failingBelt]);
          const failingBackend = makeBackend({
            itemsByBelt: fx.itemsByBelt,
            heldBelt: { belt: fx.failingBelt, deferred: heldLoad },
            onLoadStarted: () => loadStarted.resolve(),
          });
          failingServerPromise = createServer({
            backend: failingBackend.backend,
            root: join(root, "sessions", failingAgent),
            sessionId: `${failingAgent}-start-${++sessionSequence}`,
            codeMode: true,
            pinned: { belts: failingBelts },
          });
          await loadStarted.promise;
          assert.deepEqual(await treeSnapshot(project), treeBefore);

          // Let the healthy agent finish starting while the first load is pending.
          const healthyBelts = await store.forSession(healthyAgent, project);
          assert.deepEqual(healthyBelts, [fx.healthyBelt]);
          const healthyBackend = makeBackend({ itemsByBelt: fx.itemsByBelt });
          const healthyServer = await createServer({
            backend: healthyBackend.backend,
            root: join(root, "sessions", healthyAgent),
            sessionId: `${healthyAgent}-start-${++sessionSequence}`,
            codeMode: true,
            pinned: { belts: healthyBelts },
          });
          const healthyClient = makeClient(healthyServer);
          const healthyInit = await healthyClient("initialize", {});
          const healthyStatus = await healthyClient("tools/call", {
            name: "status",
            arguments: {},
          });
          const healthyStatusText = healthyStatus.content[0].text;
          assert.deepEqual(healthyBackend.loadCalls, [fx.healthyBelt]);
          assertHealthySession({
            init: healthyInit,
            statusText: healthyStatusText,
            fx,
          });

          assert.deepEqual(await treeSnapshot(project), treeBefore);
          await assertSavedPins(root, settings, bothPins);

          // Healthy agent can use its own items and is denied the failing belt's items.
          const ownSkill = await healthyClient("tools/call", {
            name: "read_skill",
            arguments: { name: fx.healthySkill },
          });
          assert.equal(ownSkill.isError, undefined);
          assert.equal(
            ownSkill.content[0].text,
            `Synthetic skill body: ${fx.healthySkill}`,
          );
          const deniedHealthyTool = await healthyClient("tools/call", {
            name: "run_tool",
            arguments: {
              name: `${fx.failingTool.server}/${fx.failingTool.name}`,
              arguments: {},
            },
          });
          assert.equal(deniedHealthyTool.isError, true);
          assert.match(
            deniedHealthyTool.content[0].text,
            new RegExp(`${fx.failingTool.server}/${fx.failingTool.name}`),
          );
          assert.deepEqual(healthyBackend.runToolCalls, []);
          assert.deepEqual(healthyBackend.readSkillCalls, [fx.healthySkill]);

          // Resolve the held load as a failure.
          if (mode.kind === "reject") {
            heldLoad.reject(new Error("Synthetic interrupted load failure"));
          } else {
            heldLoad.resolve({
              status: "refused",
              message: "Synthetic interrupted load refusal",
            });
          }
          const failingServer = await failingServerPromise;
          const failingClient = makeClient(failingServer);
          const failingInit = await failingClient("initialize", {});
          assert.ok(failingInit.instructions.length <= INSTRUCTION_BUDGET);
          assert.match(
            failingInit.instructions,
            new RegExp(
              `Not loaded: ${fx.failingBelt} \\(${mode.expectedStatus}\\)\\.`,
            ),
          );
          assert.doesNotMatch(
            failingInit.instructions,
            new RegExp(
              `${fx.healthyBelt}|${fx.healthySkill}|${fx.failingSkill}`,
            ),
          );

          const failingStatus = await failingClient("tools/call", {
            name: "status",
            arguments: {},
          });
          assert.match(
            failingStatus.content[0].text,
            /^Belts: none; Items: none\n/,
          );
          const deniedFailRead = await failingClient("tools/call", {
            name: "read_skill",
            arguments: { name: fx.healthySkill },
          });
          assert.equal(deniedFailRead.isError, true);
          assert.deepEqual(failingBackend.readSkillCalls, []);
          assert.deepEqual(failingBackend.runToolCalls, []);

          // Healthy agent's instructions, inventory, and saved pins remain untouched.
          const freshClient = makeClient(healthyServer);
          const healthyInitAfterFailure = await freshClient("initialize", {});
          assert.equal(
            healthyInitAfterFailure.instructions,
            healthyInit.instructions,
          );
          const healthyStatusAfterFailure = await healthyClient("tools/call", {
            name: "status",
            arguments: {},
          });
          assert.equal(
            healthyStatusAfterFailure.content[0].text,
            healthyStatusText,
          );
          assert.deepEqual(await store.list(), bothPins);

          // The failing side cannot erase the healthy pin.
          assert.deepEqual(await treeSnapshot(project), treeBefore);
          await assertSavedPins(root, settings, bothPins);
          assert.equal(
            await store.unpin({
              belt: fx.healthyBelt,
              agent: failingAgent,
              project,
            }),
            false,
          );
          assert.equal(writeCount, 2);
          assert.deepEqual(await store.list(), bothPins);

          // Unpin the affected belt and confirm only the healthy pin remains.
          assert.deepEqual(await treeSnapshot(project), treeBefore);
          assert.equal(await store.unpin(failingPin), true);
          assert.equal(writeCount, expectedWrites.length);
          assert.deepEqual(await store.list(), [healthyPin]);
          assert.equal(await store.unpin(failingPin), false);

          // Restart both simulated sessions against a freshly reopened pin store.
          const reopened = openPinStore(nodePinFile(settings, project));
          const restartedFailingBelts = await reopened.forSession(
            failingAgent,
            project,
          );
          const restartedHealthyBelts = await reopened.forSession(
            healthyAgent,
            project,
          );
          assert.deepEqual(restartedFailingBelts, []);
          assert.deepEqual(restartedHealthyBelts, [fx.healthyBelt]);

          const restartedFailingBackend = makeBackend({
            itemsByBelt: fx.itemsByBelt,
          });
          const restartedFailingServer = await createServer({
            backend: restartedFailingBackend.backend,
            root: join(root, "sessions", failingAgent),
            sessionId: `${failingAgent}-restart-${++sessionSequence}`,
            codeMode: true,
            pinned: { belts: restartedFailingBelts },
          });
          const restartedFailingClient = makeClient(restartedFailingServer);
          const restartedFailingInit = await restartedFailingClient(
            "initialize",
            {},
          );
          const restartedFailingStatus = await restartedFailingClient(
            "tools/call",
            { name: "status", arguments: {} },
          );
          assert.deepEqual(restartedFailingBackend.loadCalls, []);
          assert.doesNotMatch(
            restartedFailingInit.instructions,
            new RegExp(
              `${fx.failingBelt}|${fx.healthyBelt}|${fx.failingSkill}|${fx.healthySkill}`,
            ),
          );
          assert.match(
            restartedFailingStatus.content[0].text,
            /^Belts: none; Items: none\n/,
          );

          const restartedHealthyBackend = makeBackend({
            itemsByBelt: fx.itemsByBelt,
          });
          const restartedHealthyServer = await createServer({
            backend: restartedHealthyBackend.backend,
            root: join(root, "sessions", healthyAgent),
            sessionId: `${healthyAgent}-restart-${++sessionSequence}`,
            codeMode: true,
            pinned: { belts: restartedHealthyBelts },
          });
          const restartedHealthyClient = makeClient(restartedHealthyServer);
          const restartedHealthyInit = await restartedHealthyClient(
            "initialize",
            {},
          );
          const restartedHealthyStatus = await restartedHealthyClient(
            "tools/call",
            { name: "status", arguments: {} },
          );
          assert.deepEqual(restartedHealthyBackend.loadCalls, [fx.healthyBelt]);
          assertHealthySession({
            init: restartedHealthyInit,
            statusText: restartedHealthyStatus.content[0].text,
            fx,
          });

          assert.equal(writeCount, expectedWrites.length);
          await assertSavedPins(root, settings, [healthyPin]);

          // Verify the shared project tree (including .agents/skills fixture) is unchanged.
          assert.deepEqual(await treeSnapshot(project), treeBefore);
          assert.equal(
            await readFile(fixtureSkillPath, "utf8"),
            "# Preexisting project skill\r\n",
          );
        },
      );
    }
  }
});
