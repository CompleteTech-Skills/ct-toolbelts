import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";
import { createCommandEventDelivery } from "../packages/server/src/command-event-delivery.ts";

const EXPECTED_KEYS = {
  load: ["cause", "item", "round", "time", "type"],
  unload: ["item", "round", "time", "type"],
  use: ["item", "round", "time", "type"],
  "round-end": ["round", "time", "type"],
};

const SENTINELS = [
  "synthetic-private-shared-skill-body",
  "synthetic-private-alpha-tool-schema",
  "synthetic-private-beta-tool-schema",
  "synthetic-private-direct-skill-body",
  "synthetic-private-load-response-text",
  "synthetic-private-tool-output-text",
  "synthetic-private-skill-output-text",
  "synthetic-private-error-output-text",
  "synthetic-private-unload-response-text",
  "synthetic-private-waiting-detail",
  "synthetic-private-conversation-note",
];

async function temporaryRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "round-history-load-origin-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function eventFilesForPlatform() {
  const base = nodeEventFiles();
  if (process.platform !== "win32") return base;
  return {
    ...base,
    async mkdir(dir) {
      await mkdir(dir, { recursive: true });
    },
  };
}

function deterministicClock(startMs = Date.parse("2026-12-30T12:00:00.000Z")) {
  let step = 0;
  return () => new Date(startMs + step++ * 1000);
}

function sessionLogPath(root, sessionId) {
  const fileName = `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`;
  return join(root, fileName);
}

async function readJsonl(root, sessionId) {
  const raw = await readFile(sessionLogPath(root, sessionId), "utf8");
  assert.equal(raw.endsWith("\n"), true);
  const lines = raw.trimEnd().split(/\r?\n/u);
  return {
    raw,
    events: lines.map((line) => JSON.parse(line)),
  };
}

function assertDocumentedFieldsOnly(events, raw) {
  for (const event of events) {
    const expected = EXPECTED_KEYS[event.type];
    assert.ok(expected, `unexpected event type: ${event.type}`);
    assert.deepEqual(
      Object.keys(event).sort(),
      expected,
      `unexpected keys on ${event.type} event`,
    );
    assert.equal(typeof event.time, "string");
    assert.equal(new Date(event.time).toISOString(), event.time);
    assert.equal(Number.isSafeInteger(event.round) && event.round >= 1, true);
    if (event.type === "load") {
      assert.equal(event.cause === "user" || event.cause === "automatic", true);
    }
    if (event.type !== "round-end") {
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
      assert.equal(
        event.item.kind === "skill" ||
          event.item.kind === "tool" ||
          event.item.kind === "belt",
        true,
      );
      assert.equal(
        typeof event.item.id === "string" && event.item.id.length > 0,
        true,
      );
    }
  }
  for (const sentinel of SENTINELS) {
    assert.equal(
      raw.includes(sentinel),
      false,
      `event log leaked sentinel text: ${sentinel}`,
    );
  }
}

const jsonResponse = (body) => ({
  content: [{ type: "text", text: JSON.stringify(body) }],
});

const state = (loads) => ({ loads, inContext: {} });

function buildSyntheticFixtures() {
  const sharedSkill = {
    kind: "skill",
    name: "shared-guide",
    shown: "synthetic-private-shared-skill-body",
  };
  const alphaTool = {
    kind: "tool",
    server: "alpha-server",
    name: "inspect",
    shown: "synthetic-private-alpha-tool-schema",
  };
  const betaTool = {
    kind: "tool",
    server: "beta-server",
    name: "format",
    shown: "synthetic-private-beta-tool-schema",
  };
  const directSkill = {
    kind: "skill",
    name: "direct-helper",
    shown: "synthetic-private-direct-skill-body",
  };

  const empty = state({});
  const afterAutoAlpha = state({
    "belt-alpha": [sharedSkill, alphaTool],
  });
  const afterUserBeta = state({
    "belt-alpha": [sharedSkill, alphaTool],
    "belt-beta": [sharedSkill, betaTool],
  });
  const afterDirectLoad = state({
    "belt-alpha": [sharedSkill, alphaTool],
    "belt-beta": [sharedSkill, betaTool],
    "shared-guide": [sharedSkill],
    "direct-helper": [directSkill],
  });
  const afterUnloadAlpha = state({
    "belt-beta": [sharedSkill, betaTool],
    "shared-guide": [sharedSkill],
    "direct-helper": [directSkill],
  });
  const afterUnloadBeta = state({
    "shared-guide": [sharedSkill],
    "direct-helper": [directSkill],
  });
  const afterUnloadSharedDirect = state({
    "direct-helper": [directSkill],
  });
  const afterAutoRestore = state({
    "direct-helper": [directSkill],
    "belt-alpha": [sharedSkill, alphaTool],
  });

  const steps = [
    // Round 1: automatic belt load restores shared-guide and alpha-server/inspect.
    {
      kind: "command",
      exchange: {
        command: "load",
        name: "belt-alpha",
        cause: "automatic",
        isBelt: true,
        before: empty,
        after: afterAutoAlpha,
        result: jsonResponse({
          status: "loaded",
          note: "synthetic-private-load-response-text",
        }),
      },
    },
    // Same round: overlapping explicit user belt load includes the already-restored shared-guide.
    {
      kind: "command",
      exchange: {
        command: "load",
        name: "belt-beta",
        cause: "user",
        isBelt: true,
        before: afterAutoAlpha,
        after: afterUserBeta,
        result: jsonResponse({
          status: "loaded",
          note: "synthetic-private-load-response-text",
        }),
      },
    },
    // Same round: explicit direct item load (not a belt) of shared-guide and direct-helper.
    {
      kind: "command",
      exchange: {
        command: "load",
        name: "shared-guide",
        cause: "user",
        isBelt: false,
        before: afterUserBeta,
        after: state({
          ...afterUserBeta.loads,
          "shared-guide": [sharedSkill],
        }),
        result: jsonResponse({
          status: "loaded",
          note: "synthetic-private-load-response-text",
        }),
      },
    },
    {
      kind: "command",
      exchange: {
        command: "load",
        name: "direct-helper",
        cause: "user",
        isBelt: false,
        before: state({
          ...afterUserBeta.loads,
          "shared-guide": [sharedSkill],
        }),
        after: afterDirectLoad,
        result: jsonResponse({
          status: "loaded",
          note: "synthetic-private-conversation-note",
        }),
      },
    },
    // Non-loaded waiting response must record no events.
    {
      kind: "command",
      exchange: {
        command: "load",
        name: "belt-waiting",
        cause: "user",
        isBelt: true,
        before: afterDirectLoad,
        after: afterDirectLoad,
        result: jsonResponse({
          status: "waiting",
          detail: "synthetic-private-waiting-detail",
        }),
      },
    },
    // First use of shared-guide and alpha-server/inspect; duplicate and error uses are ignored.
    {
      kind: "command",
      exchange: {
        command: "read_skill",
        name: "shared-guide",
        result: {
          content: [
            { type: "text", text: "synthetic-private-skill-output-text" },
          ],
        },
      },
    },
    {
      kind: "command",
      exchange: {
        command: "read_skill",
        name: "shared-guide",
        result: {
          content: [
            { type: "text", text: "synthetic-private-skill-output-text" },
          ],
        },
      },
    },
    {
      kind: "command",
      exchange: {
        command: "run_tool",
        server: "alpha-server",
        name: "inspect",
        result: {
          content: [
            { type: "text", text: "synthetic-private-tool-output-text" },
          ],
        },
      },
    },
    {
      kind: "command",
      exchange: {
        command: "run_tool",
        server: "beta-server",
        name: "format",
        result: {
          isError: true,
          content: [
            { type: "text", text: "synthetic-private-error-output-text" },
          ],
        },
      },
    },
    // End round 1.
    { kind: "round-end" },
    // Round 2: remove belt-alpha (shared-guide stays loaded via belt-beta & direct load).
    {
      kind: "command",
      exchange: {
        command: "unload",
        name: "belt-alpha",
        belts: ["belt-alpha"],
        before: afterDirectLoad,
        after: afterUnloadAlpha,
        result: jsonResponse({
          unloaded: "belt-alpha",
          note: "synthetic-private-unload-response-text",
        }),
      },
    },
    // Error unload records nothing.
    {
      kind: "command",
      exchange: {
        command: "unload",
        name: "belt-beta",
        belts: ["belt-beta"],
        before: afterUnloadAlpha,
        after: afterUnloadAlpha,
        result: {
          isError: true,
          content: [
            { type: "text", text: "synthetic-private-error-output-text" },
          ],
        },
      },
    },
    // Remove belt-beta (beta-server/format removed; shared-guide still held by direct load).
    {
      kind: "command",
      exchange: {
        command: "unload",
        name: "belt-beta",
        belts: ["belt-beta"],
        before: afterUnloadAlpha,
        after: afterUnloadBeta,
        result: jsonResponse({
          unloaded: "belt-beta",
          note: "synthetic-private-unload-response-text",
        }),
      },
    },
    // Remove the direct shared-guide load so shared-guide is fully unloaded.
    {
      kind: "command",
      exchange: {
        command: "unload",
        name: "shared-guide",
        before: afterUnloadBeta,
        after: afterUnloadSharedDirect,
        result: jsonResponse({
          unloaded: "shared-guide",
          note: "synthetic-private-unload-response-text",
        }),
      },
    },
    // Another automatic load restores belt-alpha in round 2.
    {
      kind: "command",
      exchange: {
        command: "load",
        name: "belt-alpha",
        cause: "automatic",
        isBelt: true,
        before: afterUnloadSharedDirect,
        after: afterAutoRestore,
        result: jsonResponse({
          status: "loaded",
          note: "synthetic-private-load-response-text",
        }),
      },
    },
    // Re-reading shared-guide or re-running alpha-server/inspect must not emit a second use event.
    {
      kind: "command",
      exchange: {
        command: "read_skill",
        name: "shared-guide",
        result: {
          content: [
            { type: "text", text: "synthetic-private-skill-output-text" },
          ],
        },
      },
    },
    {
      kind: "command",
      exchange: {
        command: "run_tool",
        server: "alpha-server",
        name: "inspect",
        result: {
          content: [
            { type: "text", text: "synthetic-private-tool-output-text" },
          ],
        },
      },
    },
    // First use of direct-helper happens in round 2.
    {
      kind: "command",
      exchange: {
        command: "read_skill",
        name: "direct-helper",
        result: {
          content: [
            { type: "text", text: "synthetic-private-skill-output-text" },
          ],
        },
      },
    },
    { kind: "round-end" },
  ];

  return {
    sharedSkill,
    alphaTool,
    betaTool,
    directSkill,
    empty,
    steps,
  };
}

async function runUninterrupted(root, sessionId, files, steps) {
  const now = deterministicClock();
  const log = await openSessionEvents({ root, sessionId, files, now });
  const delivery = createCommandEventDelivery(log);
  for (const step of steps) {
    if (step.kind === "round-end") {
      await log.record({ type: "round-end" });
    } else {
      await delivery.record(step.exchange);
    }
  }
  return log.list();
}

async function runWithReopen(root, sessionId, files, steps) {
  const now = deterministicClock();
  for (const step of steps) {
    const log = await openSessionEvents({ root, sessionId, files, now });
    if (step.kind === "round-end") {
      await log.record({ type: "round-end" });
    } else {
      const delivery = createCommandEventDelivery(log);
      await delivery.record(step.exchange);
    }
  }
  const finalLog = await openSessionEvents({ root, sessionId, files, now });
  return finalLog.list();
}

test("reopened event store matches uninterrupted delivery for automatic-then-user load origin", async (t) => {
  const root = await temporaryRoot(t);
  const files = eventFilesForPlatform();
  const fixtures = buildSyntheticFixtures();

  const reopenedSession = "synthetic-session-reopened";
  const uninterruptedSession = "synthetic-session-uninterrupted";

  const reopenedEvents = await runWithReopen(
    root,
    reopenedSession,
    files,
    fixtures.steps,
  );
  const uninterruptedEvents = await runUninterrupted(
    root,
    uninterruptedSession,
    files,
    fixtures.steps,
  );

  assert.deepEqual(reopenedEvents, uninterruptedEvents);

  const reopenedDisk = await readJsonl(root, reopenedSession);
  const uninterruptedDisk = await readJsonl(root, uninterruptedSession);
  assert.deepEqual(reopenedDisk.events, reopenedEvents);
  assert.deepEqual(uninterruptedDisk.events, uninterruptedEvents);
  assertDocumentedFieldsOnly(reopenedDisk.events, reopenedDisk.raw);
  assertDocumentedFieldsOnly(uninterruptedDisk.events, uninterruptedDisk.raw);

  // Strip timestamp only to assert exact semantic sequence, cause and round numbers.
  const shape = reopenedEvents.map((event) => ({
    type: event.type,
    ...(event.item ? { item: event.item } : {}),
    ...(event.cause ? { cause: event.cause } : {}),
    round: event.round,
  }));

  assert.deepEqual(shape, [
    // Round 1: automatic belt load
    {
      type: "load",
      item: { kind: "belt", id: "belt:belt-alpha" },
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
      item: { kind: "tool", id: "tool:alpha-server/inspect" },
      cause: "automatic",
      round: 1,
    },
    // Round 1: overlapping explicit user belt load
    {
      type: "load",
      item: { kind: "belt", id: "belt:belt-beta" },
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
      item: { kind: "tool", id: "tool:beta-server/format" },
      cause: "user",
      round: 1,
    },
    // Round 1: explicit direct item loads (no belt event)
    {
      type: "load",
      item: { kind: "skill", id: "skill:shared-guide" },
      cause: "user",
      round: 1,
    },
    {
      type: "load",
      item: { kind: "skill", id: "skill:direct-helper" },
      cause: "user",
      round: 1,
    },
    // Round 1: first uses only (duplicate read_skill and error run_tool omitted)
    {
      type: "use",
      item: { kind: "skill", id: "skill:shared-guide" },
      round: 1,
    },
    {
      type: "use",
      item: { kind: "tool", id: "tool:alpha-server/inspect" },
      round: 1,
    },
    { type: "round-end", round: 1 },
    // Round 2: unload belt-alpha (shared-guide remains loaded)
    {
      type: "unload",
      item: { kind: "belt", id: "belt:belt-alpha" },
      round: 2,
    },
    {
      type: "unload",
      item: { kind: "tool", id: "tool:alpha-server/inspect" },
      round: 2,
    },
    // Round 2: unload belt-beta (shared-guide still held by direct load)
    {
      type: "unload",
      item: { kind: "belt", id: "belt:belt-beta" },
      round: 2,
    },
    {
      type: "unload",
      item: { kind: "tool", id: "tool:beta-server/format" },
      round: 2,
    },
    // Round 2: unload direct shared-guide load removes shared-guide
    {
      type: "unload",
      item: { kind: "skill", id: "skill:shared-guide" },
      round: 2,
    },
    // Round 2: second automatic belt load restores belt-alpha
    {
      type: "load",
      item: { kind: "belt", id: "belt:belt-alpha" },
      cause: "automatic",
      round: 2,
    },
    {
      type: "load",
      item: { kind: "skill", id: "skill:shared-guide" },
      cause: "automatic",
      round: 2,
    },
    {
      type: "load",
      item: { kind: "tool", id: "tool:alpha-server/inspect" },
      cause: "automatic",
      round: 2,
    },
    // Round 2: only direct-helper records a first use; previously used items stay suppressed
    {
      type: "use",
      item: { kind: "skill", id: "skill:direct-helper" },
      round: 2,
    },
    { type: "round-end", round: 2 },
  ]);

  // Verify the automatically restored item explicitly carries both causes in order in round 1.
  const sharedLoads = reopenedEvents.filter(
    (e) =>
      e.type === "load" &&
      e.item.kind === "skill" &&
      e.item.id === "skill:shared-guide",
  );
  assert.deepEqual(
    sharedLoads.map((e) => ({ cause: e.cause, round: e.round })),
    [
      { cause: "automatic", round: 1 },
      { cause: "user", round: 1 },
      { cause: "user", round: 1 },
      { cause: "automatic", round: 2 },
    ],
  );
});

test("keeps load causes, first uses and round numbers separate for a second session with matching item IDs", async (t) => {
  const root = await temporaryRoot(t);
  const files = eventFilesForPlatform();
  const { sharedSkill, alphaTool, empty } = buildSyntheticFixtures();
  const clockA = deterministicClock(Date.parse("2026-12-30T13:00:00.000Z"));
  const clockB = deterministicClock(Date.parse("2026-12-30T14:00:00.000Z"));

  const sessionA = "synthetic-matching-ids-first";
  const sessionB = "synthetic-matching-ids-second";
  assert.notEqual(
    sessionLogPath(root, sessionA),
    sessionLogPath(root, sessionB),
  );

  // Session A: automatic load, use, round-end, then explicit user load in round 2.
  const logA1 = await openSessionEvents({
    root,
    sessionId: sessionA,
    files,
    now: clockA,
  });
  const deliveryA1 = createCommandEventDelivery(logA1);
  const loadedA = state({ "belt-alpha": [sharedSkill, alphaTool] });
  await deliveryA1.record({
    command: "load",
    name: "belt-alpha",
    cause: "automatic",
    isBelt: true,
    before: empty,
    after: loadedA,
    result: jsonResponse({ status: "loaded" }),
  });
  await deliveryA1.record({
    command: "read_skill",
    name: "shared-guide",
    result: {
      content: [{ type: "text", text: "synthetic-private-skill-output-text" }],
    },
  });
  await logA1.record({ type: "round-end" });

  // Session B starts with matching item IDs: must start at round 1 and record its own first use.
  const logB1 = await openSessionEvents({
    root,
    sessionId: sessionB,
    files,
    now: clockB,
  });
  const deliveryB1 = createCommandEventDelivery(logB1);
  const loadedB = state({ "shared-guide": [sharedSkill] });
  await deliveryB1.record({
    command: "load",
    name: "shared-guide",
    cause: "user",
    isBelt: false,
    before: empty,
    after: loadedB,
    result: jsonResponse({ status: "loaded" }),
  });
  await deliveryB1.record({
    command: "read_skill",
    name: "shared-guide",
    result: {
      content: [{ type: "text", text: "synthetic-private-skill-output-text" }],
    },
  });
  // Reopen Session B and confirm duplicate use is suppressed within Session B only.
  const logB2 = await openSessionEvents({
    root,
    sessionId: sessionB,
    files,
    now: clockB,
  });
  await createCommandEventDelivery(logB2).record({
    command: "read_skill",
    name: "shared-guide",
    result: {
      content: [{ type: "text", text: "synthetic-private-skill-output-text" }],
    },
  });
  await logB2.record({ type: "round-end" });

  // Reopen Session A: still in round 2, user load adds explicit origin; shared-guide use stays suppressed.
  const logA2 = await openSessionEvents({
    root,
    sessionId: sessionA,
    files,
    now: clockA,
  });
  const deliveryA2 = createCommandEventDelivery(logA2);
  await deliveryA2.record({
    command: "load",
    name: "shared-guide",
    cause: "user",
    isBelt: false,
    before: loadedA,
    after: state({
      "belt-alpha": [sharedSkill, alphaTool],
      "shared-guide": [sharedSkill],
    }),
    result: jsonResponse({ status: "loaded" }),
  });
  await deliveryA2.record({
    command: "read_skill",
    name: "shared-guide",
    result: {
      content: [{ type: "text", text: "synthetic-private-skill-output-text" }],
    },
  });
  await deliveryA2.record({
    command: "run_tool",
    server: "alpha-server",
    name: "inspect",
    result: {
      content: [{ type: "text", text: "synthetic-private-tool-output-text" }],
    },
  });
  await logA2.record({ type: "round-end" });

  const diskA = await readJsonl(root, sessionA);
  const diskB = await readJsonl(root, sessionB);
  assertDocumentedFieldsOnly(diskA.events, diskA.raw);
  assertDocumentedFieldsOnly(diskB.events, diskB.raw);

  assert.deepEqual(
    diskA.events.map((e) => ({
      type: e.type,
      ...(e.item ? { item: e.item } : {}),
      ...(e.cause ? { cause: e.cause } : {}),
      round: e.round,
    })),
    [
      {
        type: "load",
        item: { kind: "belt", id: "belt:belt-alpha" },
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
        item: { kind: "tool", id: "tool:alpha-server/inspect" },
        cause: "automatic",
        round: 1,
      },
      {
        type: "use",
        item: { kind: "skill", id: "skill:shared-guide" },
        round: 1,
      },
      { type: "round-end", round: 1 },
      {
        type: "load",
        item: { kind: "skill", id: "skill:shared-guide" },
        cause: "user",
        round: 2,
      },
      {
        type: "use",
        item: { kind: "tool", id: "tool:alpha-server/inspect" },
        round: 2,
      },
      { type: "round-end", round: 2 },
    ],
  );

  assert.deepEqual(
    diskB.events.map((e) => ({
      type: e.type,
      ...(e.item ? { item: e.item } : {}),
      ...(e.cause ? { cause: e.cause } : {}),
      round: e.round,
    })),
    [
      {
        type: "load",
        item: { kind: "skill", id: "skill:shared-guide" },
        cause: "user",
        round: 1,
      },
      {
        type: "use",
        item: { kind: "skill", id: "skill:shared-guide" },
        round: 1,
      },
      { type: "round-end", round: 1 },
    ],
  );
});
