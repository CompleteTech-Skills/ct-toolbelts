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
import test from "node:test";
import { subscribeRoundEvents } from "../packages/adapters/src/round-event-subscription.ts";
import { addedItems } from "../packages/core/src/save-question-timing.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import { createCommandEventDelivery } from "../packages/server/src/command-event-delivery.ts";
import { planUnload } from "../packages/server/src/unload-plan.ts";

const BASE_TIME_MS = Date.UTC(2026, 11, 30, 12, 0, 0);

function createClock() {
  let tick = 0;
  return () => new Date(BASE_TIME_MS + tick++ * 1000);
}

function isoAt(tick) {
  return new Date(BASE_TIME_MS + tick * 1000).toISOString();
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
        if (error?.code === "ENOENT") return null;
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

function createFakeRoundAdapter() {
  const listeners = new Set();
  return {
    adapter: {
      rounds: {
        supported: true,
        use(onEnd) {
          listeners.add(onEnd);
          return () => {
            listeners.delete(onEnd);
          };
        },
      },
    },
    emit(event) {
      for (const listener of [...listeners]) {
        listener(event);
      }
    },
    listenerCount() {
      return listeners.size;
    },
  };
}

async function createTempRoot(t) {
  const raw = await mkdtemp(join(tmpdir(), "event-cmd-round-reconcile-"));
  const root = await realpath(raw);
  t.after(async () => {
    for (let attempt = 0; ; attempt++) {
      try {
        await rm(root, { recursive: true, force: true });
        return;
      } catch (error) {
        if (error?.code !== "ENOTEMPTY" || attempt === 4) throw error;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }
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

function jsonResult(body, isError = false) {
  return {
    ...(isError ? { isError: true } : {}),
    content: [{ type: "text", text: JSON.stringify(body) }],
  };
}

function assertStoredFieldsOnly(events) {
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

const SYNTHETIC_CONVERSATION_MARKERS = [
  "SYNTH_CONV_SHARED_SKILL_SHOWN",
  "SYNTH_CONV_ALPHA_SKILL_SHOWN",
  "SYNTH_CONV_ALPHA_TOOL_SHOWN",
  "SYNTH_CONV_BETA_SKILL_SHOWN",
  "SYNTH_CONV_BETA_TOOL_SHOWN",
  "SYNTH_CONV_AUTO_TOOL_SHOWN",
  "SYNTH_CONV_USER_PROMPT",
  "SYNTH_CONV_AUTO_RELOAD_PROSE",
  "SYNTH_CONV_SKILL_BODY",
  "SYNTH_CONV_TOOL_OUTPUT",
  "SYNTH_CONV_UNLOAD_REASON",
  "SYNTH_CONV_ROUND_SUMMARY",
  "SYNTH_CONV_REFUSED_LOAD",
  "SYNTH_CONV_OTHER_SESSION",
];

test("reconciles user load, overlapping automatic reload, reopen boundary, membership changes, and automatic-only round", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const now = createClock();
  const sessionId = "synthetic-command-to-round-session";

  const sharedSkill = {
    kind: "skill",
    name: "shared-guide",
    shown: "SYNTH_CONV_SHARED_SKILL_SHOWN",
  };
  const alphaSkill = {
    kind: "skill",
    name: "alpha-notes",
    shown: "SYNTH_CONV_ALPHA_SKILL_SHOWN",
  };
  const alphaTool = {
    kind: "tool",
    server: "alpha-server",
    name: "inspect",
    shown: "SYNTH_CONV_ALPHA_TOOL_SHOWN",
  };
  const betaSkill = {
    kind: "skill",
    name: "beta-checklist",
    shown: "SYNTH_CONV_BETA_SKILL_SHOWN",
  };
  const betaTool = {
    kind: "tool",
    server: "beta-server",
    name: "inspect",
    shown: "SYNTH_CONV_BETA_TOOL_SHOWN",
  };
  const autoOnlyTool = {
    kind: "tool",
    server: "auto-server",
    name: "sync",
    shown: "SYNTH_CONV_AUTO_TOOL_SHOWN",
  };

  // --- Round 1: user load, automatic reload with shared member, first use before boundary ---
  let events = await openSessionEvents({ root, sessionId, files, now });
  let delivery = createCommandEventDelivery(events);
  let roundAdapter = createFakeRoundAdapter();
  let roundSub = subscribeRoundEvents({
    adapter: roundAdapter.adapter,
    sessionId,
    events,
  });
  assert.equal(roundSub.subscribed, true);

  const emptyState = { loads: {}, inContext: {} };
  const afterAlphaLoad = {
    loads: { "alpha-belt": [sharedSkill, alphaSkill, alphaTool] },
    inContext: {},
  };

  await delivery.record({
    command: "load",
    name: "alpha-belt",
    cause: "user",
    isBelt: true,
    before: emptyState,
    after: afterAlphaLoad,
    result: jsonResult({
      status: "loaded",
      conversation: "SYNTH_CONV_USER_PROMPT",
    }),
  });

  // Refused load and mismatched session round-end produce no events.
  await delivery.record({
    command: "load",
    name: "refused-belt",
    cause: "user",
    isBelt: true,
    before: afterAlphaLoad,
    after: afterAlphaLoad,
    result: jsonResult(
      { status: "refused", conversation: "SYNTH_CONV_REFUSED_LOAD" },
      true,
    ),
  });
  roundAdapter.emit({
    sessionId: "other-session-id",
    summary: "SYNTH_CONV_OTHER_SESSION",
  });

  // Automatic reload in the same round adds a different set sharing sharedSkill.
  const afterBetaReload = {
    loads: {
      ...afterAlphaLoad.loads,
      "beta-belt": [sharedSkill, betaSkill, betaTool],
    },
    inContext: {},
  };
  await delivery.record({
    command: "load",
    name: "beta-belt",
    cause: "automatic",
    isBelt: true,
    before: afterAlphaLoad,
    after: afterBetaReload,
    result: jsonResult({
      status: "loaded",
      conversation: "SYNTH_CONV_AUTO_RELOAD_PROSE",
    }),
  });

  // First use before the round-1 boundary.
  await delivery.record({
    command: "read_skill",
    name: sharedSkill.name,
    result: {
      content: [{ type: "text", text: "SYNTH_CONV_SKILL_BODY" }],
    },
  });

  // Duplicate use inside the same round is suppressed.
  await delivery.record({
    command: "read_skill",
    name: sharedSkill.name,
    result: {
      content: [{ type: "text", text: "SYNTH_CONV_SKILL_BODY" }],
    },
  });

  // End round 1 and flush via dispose.
  roundAdapter.emit({
    sessionId,
    summary: "SYNTH_CONV_ROUND_SUMMARY",
  });
  await roundSub.dispose();
  assert.equal(roundAdapter.listenerCount(), 0);

  // --- Reopen event store between the two first uses ---
  events = await openSessionEvents({ root, sessionId, files, now });
  delivery = createCommandEventDelivery(events);
  roundAdapter = createFakeRoundAdapter();
  roundSub = subscribeRoundEvents({
    adapter: roundAdapter.adapter,
    sessionId,
    events,
  });

  // --- Round 2: first use immediately after boundary, then membership changes ---
  await delivery.record({
    command: "run_tool",
    server: betaTool.server,
    name: betaTool.name,
    result: {
      content: [{ type: "text", text: "SYNTH_CONV_TOOL_OUTPUT" }],
    },
  });

  // Unload alpha-belt: sharedSkill stays owned by beta-belt.
  const planAlpha = planUnload(afterBetaReload, "alpha-belt");
  assert.deepEqual(planAlpha.sharedKept, [sharedSkill.name]);
  assert.deepEqual(planAlpha.removed, [alphaSkill, alphaTool]);
  const afterAlphaUnload = { loads: planAlpha.loads, inContext: {} };

  await delivery.record({
    command: "unload",
    name: "alpha-belt",
    belts: ["alpha-belt"],
    before: afterBetaReload,
    after: afterAlphaUnload,
    result: jsonResult({
      unloaded: "alpha-belt",
      reason: "SYNTH_CONV_UNLOAD_REASON",
    }),
  });

  // Removed alpha tool cannot be used until reloaded.
  const countBeforeRejectedUse = events.list().length;
  await assert.rejects(
    delivery.record({
      command: "run_tool",
      server: alphaTool.server,
      name: alphaTool.name,
      result: {
        content: [{ type: "text", text: "SYNTH_CONV_TOOL_OUTPUT" }],
      },
    }),
    /not loaded/i,
  );
  assert.equal(events.list().length, countBeforeRejectedUse);

  // Unload beta-belt: now sharedSkill, betaSkill, and betaTool are all removed.
  const planBeta = planUnload(afterAlphaUnload, "beta-belt");
  assert.deepEqual(planBeta.sharedKept, []);
  assert.deepEqual(planBeta.removed, [sharedSkill, betaSkill, betaTool]);
  const afterBetaUnload = { loads: planBeta.loads, inContext: {} };

  await delivery.record({
    command: "unload",
    name: "beta-belt",
    belts: ["beta-belt"],
    before: afterAlphaUnload,
    after: afterBetaUnload,
    result: jsonResult({
      unloaded: "beta-belt",
      reason: "SYNTH_CONV_UNLOAD_REASON",
    }),
  });

  // End round 2 and flush.
  roundAdapter.emit({ sessionId, summary: "SYNTH_CONV_ROUND_SUMMARY" });
  await roundSub.dispose();

  // --- Reopen for round 3: automatic-only activity ---
  events = await openSessionEvents({ root, sessionId, files, now });
  delivery = createCommandEventDelivery(events);
  roundAdapter = createFakeRoundAdapter();
  roundSub = subscribeRoundEvents({
    adapter: roundAdapter.adapter,
    sessionId,
    events,
  });

  const afterAutoOnly = {
    loads: { "auto-only-belt": [autoOnlyTool] },
    inContext: {},
  };
  await delivery.record({
    command: "load",
    name: "auto-only-belt",
    cause: "automatic",
    isBelt: true,
    before: afterBetaUnload,
    after: afterAutoOnly,
    result: jsonResult({
      status: "loaded",
      conversation: "SYNTH_CONV_AUTO_RELOAD_PROSE",
    }),
  });
  await delivery.record({
    command: "run_tool",
    server: autoOnlyTool.server,
    name: autoOnlyTool.name,
    result: {
      content: [{ type: "text", text: "SYNTH_CONV_TOOL_OUTPUT" }],
    },
  });
  roundAdapter.emit({ sessionId, summary: "SYNTH_CONV_ROUND_SUMMARY" });
  await roundSub.dispose();

  const expectedTimeline = [
    // Round 1: user command loads alpha-belt and its three members.
    {
      type: "load",
      item: { kind: "belt", id: "belt:alpha-belt" },
      cause: "user",
      time: isoAt(0),
      round: 1,
    },
    {
      type: "load",
      item: { kind: "skill", id: "skill:shared-guide" },
      cause: "user",
      time: isoAt(1),
      round: 1,
    },
    {
      type: "load",
      item: { kind: "skill", id: "skill:alpha-notes" },
      cause: "user",
      time: isoAt(2),
      round: 1,
    },
    {
      type: "load",
      item: { kind: "tool", id: "tool:alpha-server/inspect" },
      cause: "user",
      time: isoAt(3),
      round: 1,
    },
    // Round 1: automatic reload adds beta-belt with shared-guide and two distinct members.
    {
      type: "load",
      item: { kind: "belt", id: "belt:beta-belt" },
      cause: "automatic",
      time: isoAt(4),
      round: 1,
    },
    {
      type: "load",
      item: { kind: "skill", id: "skill:shared-guide" },
      cause: "automatic",
      time: isoAt(5),
      round: 1,
    },
    {
      type: "load",
      item: { kind: "skill", id: "skill:beta-checklist" },
      cause: "automatic",
      time: isoAt(6),
      round: 1,
    },
    {
      type: "load",
      item: { kind: "tool", id: "tool:beta-server/inspect" },
      cause: "automatic",
      time: isoAt(7),
      round: 1,
    },
    // Round 1: first use before boundary, then round-end.
    {
      type: "use",
      item: { kind: "skill", id: "skill:shared-guide" },
      time: isoAt(8),
      round: 1,
    },
    { type: "round-end", time: isoAt(9), round: 1 },
    // Round 2 (after reopen): first use immediately after boundary.
    {
      type: "use",
      item: { kind: "tool", id: "tool:beta-server/inspect" },
      time: isoAt(10),
      round: 2,
    },
    // Round 2: unload alpha-belt keeps shared-guide while removing alpha members.
    {
      type: "unload",
      item: { kind: "belt", id: "belt:alpha-belt" },
      time: isoAt(11),
      round: 2,
    },
    {
      type: "unload",
      item: { kind: "skill", id: "skill:alpha-notes" },
      time: isoAt(12),
      round: 2,
    },
    {
      type: "unload",
      item: { kind: "tool", id: "tool:alpha-server/inspect" },
      time: isoAt(13),
      round: 2,
    },
    // Round 2: unload beta-belt removes shared-guide and beta members.
    {
      type: "unload",
      item: { kind: "belt", id: "belt:beta-belt" },
      time: isoAt(14),
      round: 2,
    },
    {
      type: "unload",
      item: { kind: "skill", id: "skill:shared-guide" },
      time: isoAt(15),
      round: 2,
    },
    {
      type: "unload",
      item: { kind: "skill", id: "skill:beta-checklist" },
      time: isoAt(16),
      round: 2,
    },
    {
      type: "unload",
      item: { kind: "tool", id: "tool:beta-server/inspect" },
      time: isoAt(17),
      round: 2,
    },
    { type: "round-end", time: isoAt(18), round: 2 },
    // Round 3: automatic-only activity stays distinguishable from user commands.
    {
      type: "load",
      item: { kind: "belt", id: "belt:auto-only-belt" },
      cause: "automatic",
      time: isoAt(19),
      round: 3,
    },
    {
      type: "load",
      item: { kind: "tool", id: "tool:auto-server/sync" },
      cause: "automatic",
      time: isoAt(20),
      round: 3,
    },
    {
      type: "use",
      item: { kind: "tool", id: "tool:auto-server/sync" },
      time: isoAt(21),
      round: 3,
    },
    { type: "round-end", time: isoAt(22), round: 3 },
  ];

  // Reopen once more to confirm persisted replay matches the explicit timeline.
  const replayed = await openSessionEvents({ root, sessionId, files, now });
  const { raw, events: persisted } = await readPersistedLog(root, sessionId);

  assert.deepEqual(replayed.list(), expectedTimeline);
  assert.deepEqual(persisted, expectedTimeline);
  assertStoredFieldsOnly(persisted);

  // Round-3 contains only automatic loads and never becomes a user-added candidate.
  const round1Loads = replayed
    .list()
    .filter((event) => event.round === 1 && event.type === "load");
  const round3Loads = replayed
    .list()
    .filter((event) => event.round === 3 && event.type === "load");
  assert.equal(
    round1Loads.some((event) => event.cause === "user"),
    true,
  );
  assert.equal(
    round1Loads.some((event) => event.cause === "automatic"),
    true,
  );
  assert.equal(round3Loads.length, 2);
  assert.equal(
    round3Loads.every((event) => event.cause === "automatic"),
    true,
  );
  assert.deepEqual(addedItems(replayed.list(), []), []);

  // Raw JSONL omits the sessionId and every synthetic conversation marker.
  assert.equal(raw.includes(sessionId), false);
  for (const marker of SYNTHETIC_CONVERSATION_MARKERS) {
    assert.equal(raw.includes(marker), false, `log must omit ${marker}`);
  }
});

test("automatic-only round stays distinguishable from a user-command round after replay", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const now = createClock();
  const tool = {
    kind: "tool",
    server: "fixture-server",
    name: "check",
    shown: "SYNTH_CONV_AUTO_TOOL_SHOWN",
  };
  const emptyState = { loads: {}, inContext: {} };
  const loadedState = { loads: { "solo-belt": [tool] }, inContext: {} };

  async function runSingleRound(sessionId, cause) {
    const events = await openSessionEvents({ root, sessionId, files, now });
    const delivery = createCommandEventDelivery(events);
    const roundAdapter = createFakeRoundAdapter();
    const roundSub = subscribeRoundEvents({
      adapter: roundAdapter.adapter,
      sessionId,
      events,
    });

    await delivery.record({
      command: "load",
      name: "solo-belt",
      cause,
      isBelt: true,
      before: emptyState,
      after: loadedState,
      result: jsonResult({
        status: "loaded",
        conversation: "SYNTH_CONV_USER_PROMPT",
      }),
    });
    await delivery.record({
      command: "run_tool",
      server: tool.server,
      name: tool.name,
      result: {
        content: [{ type: "text", text: "SYNTH_CONV_TOOL_OUTPUT" }],
      },
    });
    roundAdapter.emit({ sessionId, summary: "SYNTH_CONV_ROUND_SUMMARY" });
    await roundSub.dispose();

    const replayed = await openSessionEvents({ root, sessionId, files, now });
    const { raw, events: persisted } = await readPersistedLog(root, sessionId);
    assert.deepEqual(replayed.list(), persisted);
    assertStoredFieldsOnly(persisted);
    assert.equal(raw.includes(sessionId), false);
    for (const marker of SYNTHETIC_CONVERSATION_MARKERS) {
      assert.equal(raw.includes(marker), false, `log must omit ${marker}`);
    }
    return replayed.list();
  }

  const autoRound = await runSingleRound("synthetic-auto-only", "automatic");
  const userRound = await runSingleRound("synthetic-user-only", "user");

  assert.equal(
    autoRound
      .filter((event) => event.type === "load")
      .every((event) => event.cause === "automatic"),
    true,
  );
  assert.equal(
    userRound
      .filter((event) => event.type === "load")
      .every((event) => event.cause === "user"),
    true,
  );
  assert.deepEqual(addedItems(autoRound, []), []);
  assert.deepEqual(addedItems(userRound, []), [
    { kind: "tool", id: "tool:fixture-server/check" },
  ]);
});
