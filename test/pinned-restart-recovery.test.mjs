import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { nodePinFile, openPinStore } from "../packages/core/src/pin-store.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";
import { openSession } from "../packages/server/src/session-state.ts";

async function withFixture(run) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "ct-pinned-restart-recovery-")),
  );
  const settings = join(root, "settings");
  const project = join(root, "project");
  await Promise.all([
    mkdir(settings, { recursive: true }),
    mkdir(project, { recursive: true }),
  ]);
  try {
    return await run({ root, settings, project });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function createRecordingBackend(outcomes) {
  const loadCalls = [];
  const otherCalls = [];
  const backend = {
    async search() {
      otherCalls.push("search");
      return "";
    },
    async load(belt, options) {
      loadCalls.push({ belt, cause: options?.cause });
      const outcome = outcomes[belt];
      if (outcome instanceof Error) throw outcome;
      if (!outcome) {
        throw new Error(`unexpected belt: ${belt}`);
      }
      return outcome;
    },
    async unload() {
      otherCalls.push("unload");
    },
    async runTool() {
      otherCalls.push("runTool");
      return { content: [{ type: "text", text: "unused" }] };
    },
    async readSkill() {
      otherCalls.push("readSkill");
      return "unused";
    },
    async status(state) {
      const belts = Object.keys(state.loads).sort();
      const items = Object.values(state.loads)
        .flat()
        .map((item) =>
          item.kind === "tool" ? `${item.server}/${item.name}` : item.name,
        )
        .sort();
      return `Loaded belts: ${belts.join(", ") || "none"}. Items: ${items.join(", ") || "none"}.`;
    },
  };
  return { backend, loadCalls, otherCalls };
}

function callServer(server, method, params = {}) {
  return server.handle({
    jsonrpc: "2.0",
    id: 1,
    method,
    params,
  });
}

test("failed startup pin recovers in the next independent session after fixture fix and unpin", async () => {
  await withFixture(async ({ root, settings, project }) => {
    const store = openPinStore(nodePinFile(settings, project));
    await store.pin({ belt: "ready-belt", project, madeIn: "codex" });
    await store.pin({ belt: "waiting-belt", project, madeIn: "codex" });
    await store.pin({ belt: "unavailable-belt", project, madeIn: "codex" });

    const firstPins = await store.forSession("codex", project);
    assert.deepEqual(firstPins, [
      "ready-belt",
      "waiting-belt",
      "unavailable-belt",
    ]);

    const firstRecording = createRecordingBackend({
      "ready-belt": {
        status: "loaded",
        items: [
          {
            kind: "skill",
            name: "ready-belt/skill",
            shown: "Synthetic ready belt skill.",
          },
        ],
      },
      "waiting-belt": {
        status: "waiting",
        message: "approval is pending for waiting-belt",
      },
      "unavailable-belt": new Error("synthetic unavailable backend error"),
    });

    const firstServer = await createServer({
      backend: firstRecording.backend,
      root,
      sessionId: "startup-session-first",
      pinned: { belts: firstPins },
    });

    const firstInit = await callServer(firstServer, "initialize");
    const firstInstructions = firstInit.result.instructions;
    assert.ok(firstInstructions.length <= 250, firstInstructions);
    assert.doesNotMatch(firstInstructions, /[\r\n]/);
    assert.match(firstInstructions, /Already loaded: ready-belt\/skill\./);
    assert.match(
      firstInstructions,
      /Not loaded: waiting-belt \(waiting\), unavailable-belt \(failed\)\./,
    );
    assert.doesNotMatch(
      firstInstructions,
      /approval is pending|synthetic unavailable backend error/,
    );

    const firstStatus = await callServer(firstServer, "tools/call", {
      name: "status",
      arguments: {},
    });
    const firstStatusText = firstStatus.result.content[0].text;
    assert.equal(
      firstStatusText.split(/\r?\n/)[0],
      "Loaded belts: ready-belt. Items: ready-belt/skill.",
    );
    assert.doesNotMatch(firstStatusText, /waiting-belt|unavailable-belt/);

    assert.deepEqual(firstRecording.loadCalls, [
      { belt: "ready-belt", cause: "automatic" },
      { belt: "waiting-belt", cause: "automatic" },
      { belt: "unavailable-belt", cause: "automatic" },
    ]);
    assert.deepEqual(firstRecording.otherCalls, []);

    const firstStored = (await openSession(root, "startup-session-first"))
      .state;
    assert.deepEqual(Object.keys(firstStored.loads), ["ready-belt"]);

    const removed = await store.unpin({
      belt: "waiting-belt",
      agent: "codex",
      project,
    });
    assert.equal(removed, true);

    const reopenedStore = openPinStore(nodePinFile(settings, project));
    const secondPins = await reopenedStore.forSession("codex", project);
    assert.deepEqual(secondPins, ["ready-belt", "unavailable-belt"]);

    const secondRecording = createRecordingBackend({
      "ready-belt": {
        status: "loaded",
        items: [
          {
            kind: "skill",
            name: "ready-belt/skill",
            shown: "Synthetic ready belt skill.",
          },
        ],
      },
      "waiting-belt": {
        status: "waiting",
        message: "should never be requested after unpin",
      },
      "unavailable-belt": {
        status: "loaded",
        items: [
          {
            kind: "skill",
            name: "unavailable-belt/skill",
            shown: "Synthetic recovered belt skill.",
          },
        ],
      },
    });

    const secondServer = await createServer({
      backend: secondRecording.backend,
      root,
      sessionId: "startup-session-second",
      pinned: { belts: secondPins },
    });

    const secondInit = await callServer(secondServer, "initialize");
    const secondInstructions = secondInit.result.instructions;
    assert.ok(secondInstructions.length <= 250, secondInstructions);
    assert.doesNotMatch(secondInstructions, /[\r\n]/);
    assert.match(
      secondInstructions,
      /Already loaded: ready-belt\/skill, unavailable-belt\/skill\./,
    );
    assert.doesNotMatch(
      secondInstructions,
      /Not loaded|waiting-belt|waiting|failed|Skipped|approval is pending|synthetic unavailable backend error/,
    );

    const secondStatus = await callServer(secondServer, "tools/call", {
      name: "status",
      arguments: {},
    });
    const secondStatusText = secondStatus.result.content[0].text;
    assert.equal(
      secondStatusText.split(/\r?\n/)[0],
      "Loaded belts: ready-belt, unavailable-belt. Items: ready-belt/skill, unavailable-belt/skill.",
    );
    assert.doesNotMatch(
      secondStatusText,
      /waiting-belt|waiting|failed|Skipped|error/,
    );

    assert.deepEqual(secondRecording.loadCalls, [
      { belt: "ready-belt", cause: "automatic" },
      { belt: "unavailable-belt", cause: "automatic" },
    ]);
    assert.deepEqual(secondRecording.otherCalls, []);

    const secondStored = (await openSession(root, "startup-session-second"))
      .state;
    assert.deepEqual(Object.keys(secondStored.loads), [
      "ready-belt",
      "unavailable-belt",
    ]);

    const firstStoredAfter = (await openSession(root, "startup-session-first"))
      .state;
    assert.deepEqual(Object.keys(firstStoredAfter.loads), ["ready-belt"]);
  });
});
