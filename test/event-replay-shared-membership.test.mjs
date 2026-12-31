import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  appendFile,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import {
  beltItemRef,
  createCommandEventRecorder,
  toItemRef,
} from "../packages/server/src/command-event-records.ts";
import { planUnload } from "../packages/server/src/unload-plan.ts";

const BASE_TIME_MS = Date.UTC(2026, 0, 1, 0, 0, 0);

function createClock() {
  let tick = 0;
  return () => new Date(BASE_TIME_MS + tick++ * 1000);
}

function createTempEventFiles() {
  const locks = new Map();
  return {
    async mkdir(dir) {
      await mkdir(dir, { recursive: true });
    },
    async read(file) {
      try {
        return await readFile(file, "utf8");
      } catch (error) {
        if (error && error.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(file, text) {
      await appendFile(file, text, "utf8");
    },
    async truncate(file, byteLength) {
      const handle = await open(file, "r+");
      try {
        await handle.truncate(byteLength);
      } finally {
        await handle.close();
      }
    },
    async withLock(file, action) {
      const previous = locks.get(file) ?? Promise.resolve();
      let release;
      const current = new Promise((resolve) => {
        release = resolve;
      });
      locks.set(file, current);
      await previous;
      try {
        return await action();
      } finally {
        if (locks.get(file) === current) locks.delete(file);
        release();
      }
    },
  };
}

async function removeTempRoot(root) {
  for (let attempt = 0; ; attempt++) {
    try {
      await rm(root, { recursive: true, force: true });
      return;
    } catch (error) {
      if (error?.code !== "ENOTEMPTY" || attempt === 4) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

async function createTempRoot(t) {
  const raw = await mkdtemp(join(tmpdir(), "event-replay-shared-membership-"));
  const root = await realpath(raw);
  t.after(async () => {
    await removeTempRoot(root);
  });
  return root;
}

function sessionFilePath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

async function readPersistedLog(root, sessionId) {
  const raw = await readFile(sessionFilePath(root, sessionId), "utf8");
  const lines = raw.split(/\r?\n/).filter((line) => line.length > 0);
  return {
    raw,
    events: lines.map((line) => JSON.parse(line)),
  };
}

function assertAllowedMetadataOnly(events) {
  const validKinds = new Set(["skill", "tool", "belt"]);
  const validCauses = new Set(["user", "automatic"]);

  for (const event of events) {
    assert.equal(typeof event, "object");
    assert.notEqual(event, null);
    assert.equal(Array.isArray(event), false);

    if (event.type === "round-end") {
      assert.deepEqual(Object.keys(event).sort(), ["round", "time", "type"]);
    } else if (event.type === "load") {
      assert.deepEqual(Object.keys(event).sort(), [
        "cause",
        "item",
        "round",
        "time",
        "type",
      ]);
      assert.equal(validCauses.has(event.cause), true);
    } else if (event.type === "unload" || event.type === "use") {
      assert.deepEqual(Object.keys(event).sort(), [
        "item",
        "round",
        "time",
        "type",
      ]);
    } else {
      assert.fail(`Unexpected event type: ${String(event.type)}`);
    }

    if ("item" in event) {
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
      assert.equal(validKinds.has(event.item.kind), true);
      assert.equal(typeof event.item.id, "string");
      assert.ok(event.item.id.length > 0);
    }

    assert.equal(typeof event.time, "string");
    assert.equal(new Date(event.time).toISOString(), event.time);
    assert.equal(Number.isSafeInteger(event.round) && event.round >= 1, true);
  }
}

function buildFixtures() {
  const sharedSkill = {
    kind: "skill",
    name: "shared-guide",
    shown: "SECRET_SKILL_SHOWN",
  };
  const alphaTool = {
    kind: "tool",
    server: "server-a",
    name: "inspect",
    shown: "SECRET_ALPHA_SHOWN",
  };
  const betaTool = {
    kind: "tool",
    server: "server-b",
    name: "inspect",
    shown: "SECRET_BETA_SHOWN",
  };
  return { sharedSkill, alphaTool, betaTool };
}

const SECRET_MARKERS = [
  "SECRET_SKILL_SHOWN",
  "SECRET_ALPHA_SHOWN",
  "SECRET_BETA_SHOWN",
  "SECRET_INSTRUCTIONS",
  "SECRET_CONVERSATION",
  "SECRET_ARGUMENTS",
  "SECRET_OUTPUT",
  "secret-skipped-belt",
];

async function runScenario({ root, sessionId, files, reopenBetweenSteps }) {
  const now = createClock();
  const { sharedSkill, alphaTool, betaTool } = buildFixtures();

  let events = await openSessionEvents({ root, sessionId, files, now });
  let recorder = createCommandEventRecorder(events);

  const reopenIfNeeded = async () => {
    if (!reopenBetweenSteps) return;
    events = await openSessionEvents({ root, sessionId, files, now });
    recorder = createCommandEventRecorder(events);
  };

  // Load two overlapping belts: shared skill + identically named tools on different servers.
  const loadAlpha = await recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "belt-alpha",
    cause: "user",
    isBelt: true,
    items: [sharedSkill, alphaTool],
    instructions: "SECRET_INSTRUCTIONS",
    conversation: "SECRET_CONVERSATION",
  });
  assert.equal(loadAlpha.length, 3);

  const loadBeta = await recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "belt-beta",
    cause: "automatic",
    isBelt: true,
    items: [sharedSkill, betaTool],
    instructions: "SECRET_INSTRUCTIONS",
  });
  assert.equal(loadBeta.length, 3);

  // Confirm same-named tools stay distinct by server identity.
  assert.notEqual(toItemRef(alphaTool).id, toItemRef(betaTool).id);
  assert.equal(toItemRef(alphaTool).id, "tool:server-a/inspect");
  assert.equal(toItemRef(betaTool).id, "tool:server-b/inspect");

  // Unsuccessful outcomes have no side effects.
  for (const status of ["waiting", "refused", "failed", "timed-out"]) {
    assert.deepEqual(
      await recorder.recordOutcome({
        command: "load",
        status,
        name: "secret-skipped-belt",
        cause: "user",
        isBelt: true,
      }),
      [],
    );
  }
  assert.deepEqual(
    await recorder.recordOutcome({ command: "unload", status: "refused" }),
    [],
  );
  assert.deepEqual(
    await recorder.recordOutcome({ command: "run_tool", status: "error" }),
    [],
  );
  assert.deepEqual(
    await recorder.recordOutcome({ command: "read_skill", status: "error" }),
    [],
  );

  await reopenIfNeeded();

  // Record first use of the shared skill and both same-named tools.
  const useSkillFirst = await recorder.recordOutcome({
    command: "read_skill",
    status: "ok",
    name: sharedSkill.name,
    output: "SECRET_OUTPUT",
    conversation: "SECRET_CONVERSATION",
  });
  const useAlphaFirst = await recorder.recordOutcome({
    command: "run_tool",
    status: "ok",
    server: alphaTool.server,
    name: alphaTool.name,
    arguments: { target: "SECRET_ARGUMENTS" },
    output: "SECRET_OUTPUT",
  });
  const useBetaFirst = await recorder.recordOutcome({
    command: "run_tool",
    status: "ok",
    server: betaTool.server,
    name: betaTool.name,
    arguments: { target: "SECRET_ARGUMENTS" },
    output: "SECRET_OUTPUT",
  });

  assert.equal(useSkillFirst.length, 1);
  assert.equal(useAlphaFirst.length, 1);
  assert.equal(useBetaFirst.length, 1);

  // Duplicate use inside the same round is suppressed.
  assert.deepEqual(
    await recorder.recordOutcome({
      command: "read_skill",
      status: "ok",
      name: sharedSkill.name,
    }),
    [],
  );

  // Unload only belt-alpha; shared-guide stays owned by belt-beta.
  const initialState = {
    loads: {
      "belt-alpha": [sharedSkill, alphaTool],
      "belt-beta": [sharedSkill, betaTool],
    },
    inContext: {},
  };
  const planAlpha = planUnload(initialState, "belt-alpha");
  assert.deepEqual(planAlpha.sharedKept, ["shared-guide"]);
  assert.deepEqual(planAlpha.removed, [alphaTool]);

  const unloadAlpha = await recorder.recordOutcome({
    command: "unload",
    status: "unloaded",
    belts: ["belt-alpha"],
    removed: planAlpha.removed,
  });
  assert.deepEqual(
    unloadAlpha.map((entry) => entry.item),
    [beltItemRef("belt-alpha"), toItemRef(alphaTool)],
  );

  // server-a/inspect is now unloaded and rejected without appending.
  const beforeRejectedAlpha = events.list().length;
  await assert.rejects(
    recorder.recordOutcome({
      command: "run_tool",
      status: "ok",
      server: alphaTool.server,
      name: alphaTool.name,
    }),
    /not loaded/i,
  );
  assert.equal(events.list().length, beforeRejectedAlpha);

  // Finish round 1 and reopen before round 2.
  const round1End = await events.record({ type: "round-end" });
  assert.equal(round1End?.round, 1);
  await reopenIfNeeded();

  // In round 2, shared-guide and server-b/inspect remain loaded, so reuse stays suppressed.
  assert.deepEqual(
    await recorder.recordOutcome({
      command: "read_skill",
      status: "ok",
      name: sharedSkill.name,
    }),
    [],
  );
  assert.deepEqual(
    await recorder.recordOutcome({
      command: "run_tool",
      status: "ok",
      server: betaTool.server,
      name: betaTool.name,
    }),
    [],
  );

  // Finally unload the last owner (belt-beta), genuinely removing shared-guide and server-b/inspect.
  const afterAlpha = { loads: planAlpha.loads, inContext: {} };
  const planBeta = planUnload(afterAlpha, "belt-beta");
  assert.deepEqual(planBeta.sharedKept, []);
  assert.deepEqual(planBeta.removed, [sharedSkill, betaTool]);

  const unloadBeta = await recorder.recordOutcome({
    command: "unload",
    status: "unloaded",
    belts: ["belt-beta"],
    removed: planBeta.removed,
  });
  assert.deepEqual(
    unloadBeta.map((entry) => entry.item),
    [beltItemRef("belt-beta"), toItemRef(sharedSkill), toItemRef(betaTool)],
  );

  // Both items are genuinely removed and rejected until reloaded.
  const beforeRejectedRemoved = events.list().length;
  await assert.rejects(
    recorder.recordOutcome({
      command: "read_skill",
      status: "ok",
      name: sharedSkill.name,
    }),
    /not loaded/i,
  );
  await assert.rejects(
    recorder.recordOutcome({
      command: "run_tool",
      status: "ok",
      server: betaTool.server,
      name: betaTool.name,
    }),
    /not loaded/i,
  );
  assert.equal(events.list().length, beforeRejectedRemoved);

  // Finish round 2, reopen, and reload shared-guide in the same session.
  const round2End = await events.record({ type: "round-end" });
  assert.equal(round2End?.round, 2);
  await reopenIfNeeded();

  const reloadShared = await recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: sharedSkill.name,
    cause: "user",
    items: [sharedSkill],
  });
  assert.equal(reloadShared.length, 1);

  // Current session-events behavior keeps `use` suppressed across unload and reload
  // within the same session (callable again without throwing, returns no new event).
  const useAfterReloadSameSession = await recorder.recordOutcome({
    command: "read_skill",
    status: "ok",
    name: sharedSkill.name,
  });
  assert.deepEqual(useAfterReloadSameSession, []);

  const { raw, events: persisted } = await readPersistedLog(root, sessionId);
  assert.deepEqual(persisted, events.list());
  assertAllowedMetadataOnly(persisted);
  assert.equal(raw.includes(sessionId), false);
  for (const marker of SECRET_MARKERS) {
    assert.equal(raw.includes(marker), false, `log must omit ${marker}`);
  }
  return persisted;
}

test("reopened and uninterrupted histories match for overlapping belts, shared skill, and same-named tools", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();

  const uninterrupted = await runScenario({
    root,
    sessionId: "synthetic-shared-uninterrupted",
    files,
    reopenBetweenSteps: false,
  });
  const reopened = await runScenario({
    root,
    sessionId: "synthetic-shared-reopened",
    files,
    reopenBetweenSteps: true,
  });

  assert.deepEqual(reopened, uninterrupted);
  assert.deepEqual(
    reopened.map(({ type, item, cause, round }) => ({
      type,
      ...(item ? { item } : {}),
      ...(cause ? { cause } : {}),
      round,
    })),
    [
      {
        type: "load",
        item: { kind: "belt", id: "belt:belt-alpha" },
        cause: "user",
        round: 1,
      },
      {
        type: "load",
        item: { kind: "skill", id: "skill:shared-guide" },
        cause: "user",
        round: 1,
      },
      {
        type: "load",
        item: { kind: "tool", id: "tool:server-a/inspect" },
        cause: "user",
        round: 1,
      },
      {
        type: "load",
        item: { kind: "belt", id: "belt:belt-beta" },
        cause: "automatic",
        round: 1,
      },
      {
        type: "load",
        item: { kind: "skill", id: "skill:shared-guide" },
        cause: "automatic",
        round: 1,
      },
      {
        type: "load",
        item: { kind: "tool", id: "tool:server-b/inspect" },
        cause: "automatic",
        round: 1,
      },
      {
        type: "use",
        item: { kind: "skill", id: "skill:shared-guide" },
        round: 1,
      },
      {
        type: "use",
        item: { kind: "tool", id: "tool:server-a/inspect" },
        round: 1,
      },
      {
        type: "use",
        item: { kind: "tool", id: "tool:server-b/inspect" },
        round: 1,
      },
      {
        type: "unload",
        item: { kind: "belt", id: "belt:belt-alpha" },
        round: 1,
      },
      {
        type: "unload",
        item: { kind: "tool", id: "tool:server-a/inspect" },
        round: 1,
      },
      { type: "round-end", round: 1 },
      {
        type: "unload",
        item: { kind: "belt", id: "belt:belt-beta" },
        round: 2,
      },
      {
        type: "unload",
        item: { kind: "skill", id: "skill:shared-guide" },
        round: 2,
      },
      {
        type: "unload",
        item: { kind: "tool", id: "tool:server-b/inspect" },
        round: 2,
      },
      { type: "round-end", round: 2 },
      {
        type: "load",
        item: { kind: "skill", id: "skill:shared-guide" },
        cause: "user",
        round: 3,
      },
    ],
  );
});

test("a new session records a fresh first use for the same shared skill after load", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const { sharedSkill } = buildFixtures();
  const now = createClock();

  const firstSession = await openSessionEvents({
    root,
    sessionId: "synthetic-session-first",
    files,
    now,
  });
  const firstRecorder = createCommandEventRecorder(firstSession);
  await firstRecorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: sharedSkill.name,
    cause: "user",
    items: [sharedSkill],
  });
  const firstUse = await firstRecorder.recordOutcome({
    command: "read_skill",
    status: "ok",
    name: sharedSkill.name,
  });
  assert.equal(firstUse.length, 1);

  const secondSession = await openSessionEvents({
    root,
    sessionId: "synthetic-session-second",
    files,
    now,
  });
  const secondRecorder = createCommandEventRecorder(secondSession);
  await secondRecorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: sharedSkill.name,
    cause: "automatic",
    items: [sharedSkill],
  });
  const renewedInNewSession = await secondRecorder.recordOutcome({
    command: "read_skill",
    status: "ok",
    name: sharedSkill.name,
  });
  assert.equal(renewedInNewSession.length, 1);
  assert.equal(renewedInNewSession[0].round, 1);
  assert.deepEqual(renewedInNewSession[0].item, toItemRef(sharedSkill));

  const { events: persisted } = await readPersistedLog(
    root,
    "synthetic-session-second",
  );
  assertAllowedMetadataOnly(persisted);
});
