import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import test from "node:test";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

function memoryEventFiles() {
  const store = new Map();
  const locks = new Map();
  const createdDirs = new Set();

  return {
    store,
    files: {
      async mkdir(path) {
        createdDirs.add(path);
      },
      async read(path) {
        return store.has(path) ? store.get(path) : null;
      },
      async append(path, text) {
        const previous = store.get(path) ?? "";
        store.set(path, previous + text);
      },
      async truncate(path, byteLength) {
        const current = store.get(path) ?? "";
        const bytes = Buffer.from(current, "utf8");
        store.set(path, bytes.subarray(0, byteLength).toString("utf8"));
      },
      async withLock(path, action) {
        const previous = locks.get(path) ?? Promise.resolve();
        let release;
        const current = new Promise((done) => {
          release = done;
        });
        locks.set(path, current);
        await previous;
        try {
          return await action();
        } finally {
          if (locks.get(path) === current) locks.delete(path);
          release();
        }
      },
    },
  };
}

function codePointCount(text) {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

const skillItem = { kind: "skill", id: "skill:guide" };
const toolItem = { kind: "tool", id: "tool:srv/search" };

const sentinels = {
  guideSummary: "GUIDE-SUMMARY-SENTINEL-001",
  guidePart1: "GUIDE-PART-ONE-SENTINEL-002-ABCD",
  guidePart2: "GUIDE-PART-TWO-SENTINEL-003-WXYZ",
  guideRetainedUpdate: "GUIDE-RETAINED-UPDATE-SENTINEL-004",
  toolDefInitial: "TOOL-DEF-SENTINEL-101-ABCDEFGH",
  toolCallFirst: "TOOL-CALL-SENTINEL-102-PAYLOAD",
  toolCallSecond: "TOOL-CALL-EXTRA-SENTINEL-103-DATA",
  toolDefResized: "TOOL-DEF-SMALL-104",
};

test("session event recorder and estimated usage agree across first use, reload, rounds, and retained unload", async () => {
  const root = resolve("memory-session-events");
  const sessionId = "synthetic-event-usage-agreement";
  const journalPath = join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
  const { store, files } = memoryEventFiles();
  let tick = 0;
  const now = () => new Date(Date.UTC(2026, 11, 30, 10, 0, tick++));

  const recorder = await openSessionEvents({ root, sessionId, files, now });

  // Scripted steps keep session-event inputs and usage observation inputs strictly separate.
  const script = [
    {
      label: "user loads guide skill",
      sessionEvent: { type: "load", item: skillItem, cause: "user" },
      expectRecorded: true,
      usageEvent: {
        kind: "skill",
        name: "guide",
        event: "loaded",
        text: sentinels.guideSummary,
        textMode: "current",
      },
    },
    {
      label: "user loads code-mode search tool without definition text",
      sessionEvent: { type: "load", item: toolItem, cause: "user" },
      expectRecorded: true,
      usageEvent: {
        kind: "tool",
        serverId: "srv",
        name: "search",
        event: "loaded",
        codeMode: true,
      },
    },
    {
      label: "tool definition shown before any use",
      sessionEvent: null,
      usageEvent: {
        kind: "tool",
        serverId: "srv",
        name: "search",
        event: "definition-shown",
        text: sentinels.toolDefInitial,
        textMode: "current",
      },
    },
    {
      label: "guide first read in round 1 records first use",
      sessionEvent: { type: "use", item: skillItem },
      expectRecorded: true,
      usageEvent: {
        kind: "skill",
        name: "guide",
        event: "instructions-read",
        text: sentinels.guidePart1,
        textMode: "additional",
        part: "SKILL.md",
      },
    },
    {
      label: "first tool call in round 1 records first use",
      sessionEvent: { type: "use", item: toolItem },
      expectRecorded: true,
      usageEvent: {
        kind: "tool",
        serverId: "srv",
        name: "search",
        event: "called",
        text: sentinels.toolCallFirst,
        textMode: "additional",
        part: "call-1",
      },
    },
    {
      label: "repeated identical tool call does not duplicate use",
      sessionEvent: { type: "use", item: toolItem },
      expectRecorded: false,
      usageEvent: {
        kind: "tool",
        serverId: "srv",
        name: "search",
        event: "called",
        text: sentinels.toolCallFirst,
        textMode: "additional",
        part: "call-1",
      },
    },
    {
      label:
        "repeated tool call with new output adds usage without duplicate use",
      sessionEvent: { type: "use", item: toolItem },
      expectRecorded: false,
      usageEvent: {
        kind: "tool",
        serverId: "srv",
        name: "search",
        event: "called",
        text: sentinels.toolCallSecond,
        textMode: "additional",
        part: "call-2",
      },
    },
    {
      label: "end round 1",
      sessionEvent: { type: "round-end" },
      expectRecorded: true,
      usageEvent: null,
    },
    {
      label: "guide second read in round 2 adds usage without duplicate use",
      sessionEvent: { type: "use", item: skillItem },
      expectRecorded: false,
      usageEvent: {
        kind: "skill",
        name: "guide",
        event: "instructions-read",
        text: sentinels.guidePart2,
        textMode: "additional",
        part: "reference.md",
      },
    },
    {
      label: "unload search tool before automatic reload",
      sessionEvent: { type: "unload", item: toolItem },
      expectRecorded: true,
      usageEvent: {
        kind: "tool",
        serverId: "srv",
        name: "search",
        event: "unloaded",
      },
    },
    {
      label: "automatic reload of search tool in round 2",
      sessionEvent: { type: "load", item: toolItem, cause: "automatic" },
      expectRecorded: true,
      usageEvent: {
        kind: "tool",
        serverId: "srv",
        name: "search",
        event: "loaded",
      },
    },
    {
      label: "unload guide skill while retaining instructions",
      sessionEvent: { type: "unload", item: skillItem },
      expectRecorded: true,
      usageEvent: {
        kind: "skill",
        name: "guide",
        event: "unloaded",
      },
    },
    {
      label:
        "size-only instruction update after unload adds no load or use event",
      sessionEvent: null,
      usageEvent: {
        kind: "skill",
        name: "guide",
        event: "instructions-read",
        text: sentinels.guideRetainedUpdate,
        textMode: "additional",
        part: "appendix.md",
      },
    },
    {
      label: "size-only tool definition shrink adds no load or use event",
      sessionEvent: null,
      usageEvent: {
        kind: "tool",
        serverId: "srv",
        name: "search",
        event: "definition-shown",
        text: sentinels.toolDefResized,
        textMode: "current",
      },
    },
    {
      label: "end round 2",
      sessionEvent: { type: "round-end" },
      expectRecorded: true,
      usageEvent: null,
    },
  ];

  const recordedDirectly = [];
  const usageEvents = [];

  for (const step of script) {
    if (step.sessionEvent !== null) {
      const stored = await recorder.record(step.sessionEvent);
      if (step.expectRecorded) {
        assert.ok(
          stored !== null,
          `expected event recorded for: ${step.label}`,
        );
        recordedDirectly.push(stored);
      } else {
        assert.equal(
          stored,
          null,
          `expected deduplicated null for: ${step.label}`,
        );
      }
    }
    if (step.usageEvent !== null) {
      usageEvents.push(step.usageEvent);
    }
  }

  // Verify exact expected history including causes and round boundaries.
  const expectedHistory = [
    {
      type: "load",
      item: skillItem,
      cause: "user",
      time: "2026-12-30T10:00:00.000Z",
      round: 1,
    },
    {
      type: "load",
      item: toolItem,
      cause: "user",
      time: "2026-12-30T10:00:01.000Z",
      round: 1,
    },
    {
      type: "use",
      item: skillItem,
      time: "2026-12-30T10:00:02.000Z",
      round: 1,
    },
    {
      type: "use",
      item: toolItem,
      time: "2026-12-30T10:00:03.000Z",
      round: 1,
    },
    {
      type: "round-end",
      time: "2026-12-30T10:00:04.000Z",
      round: 1,
    },
    {
      type: "unload",
      item: toolItem,
      time: "2026-12-30T10:00:05.000Z",
      round: 2,
    },
    {
      type: "load",
      item: toolItem,
      cause: "automatic",
      time: "2026-12-30T10:00:06.000Z",
      round: 2,
    },
    {
      type: "unload",
      item: skillItem,
      time: "2026-12-30T10:00:07.000Z",
      round: 2,
    },
    {
      type: "round-end",
      time: "2026-12-30T10:00:08.000Z",
      round: 2,
    },
  ];

  assert.deepEqual(recordedDirectly, expectedHistory);
  assert.deepEqual(recorder.list(), expectedHistory);

  // Size changes and definition-shown must not manufacture load or use events.
  assert.equal(
    expectedHistory.filter((event) => event.type === "load").length,
    3,
  );
  assert.equal(
    expectedHistory.filter((event) => event.type === "use").length,
    2,
  );

  // Replaying from in-memory storage preserves causes and round boundaries.
  const replayed = await openSessionEvents({ root, sessionId, files, now });
  assert.deepEqual(replayed.list(), expectedHistory);
  assert.deepEqual(await replayed.refresh(), expectedHistory);

  // Compare estimated usage against explicit per-item code-point totals.
  const usage = contextUsage({ events: usageEvents, trace: true });
  assert.equal(usage.basis, "estimated");

  const expectedGuideTokens = Math.ceil(
    (codePointCount(sentinels.guideSummary) +
      codePointCount(sentinels.guidePart1) +
      codePointCount(sentinels.guidePart2) +
      codePointCount(sentinels.guideRetainedUpdate)) /
      4,
  );
  const expectedToolTokens = Math.ceil(
    codePointCount(sentinels.toolDefResized) / 4,
  );

  assert.deepEqual(usage.items, [
    {
      kind: "skill",
      name: "guide",
      tokens: expectedGuideTokens,
      loaded: false,
      resident: false,
      inContext: true,
    },
    {
      kind: "tool",
      serverId: "srv",
      name: "search",
      tokens: expectedToolTokens,
      loaded: true,
      resident: false,
      inContext: true,
      definitionInContext: true,
    },
  ]);

  // Verify trace token deltas sum to each item's final total.
  const guideDeltaSum = usage.eventTrace
    .filter((entry) => entry.kind === "skill" && entry.name === "guide")
    .reduce((sum, entry) => sum + entry.tokenDelta, 0);
  const toolDeltaSum = usage.eventTrace
    .filter(
      (entry) =>
        entry.kind === "tool" &&
        entry.serverId === "srv" &&
        entry.name === "search",
    )
    .reduce((sum, entry) => sum + entry.tokenDelta, 0);

  assert.equal(guideDeltaSum, expectedGuideTokens);
  assert.equal(toolDeltaSum, expectedToolTokens);

  // Check key trace content effects for repeated call and size-only updates.
  const repeatedCallTrace = usage.eventTrace[5];
  assert.equal(repeatedCallTrace.event, "called");
  assert.equal(repeatedCallTrace.contentEffect, "repeated");
  assert.equal(repeatedCallTrace.tokenDelta, 0);

  const shrunkDefTrace = usage.eventTrace.at(-1);
  assert.equal(shrunkDefTrace.event, "definition-shown");
  assert.equal(shrunkDefTrace.contentEffect, "replaced");
  assert.equal(shrunkDefTrace.afterTokens, expectedToolTokens);
  assert.ok(shrunkDefTrace.tokenDelta < 0);

  // Inspect the serialized event fixture for absence of any delivery text.
  const rawJournal = store.get(journalPath);
  assert.equal(typeof rawJournal, "string");
  const serializedList = JSON.stringify(replayed.list());
  const serializedTrace = JSON.stringify(usage.eventTrace);

  for (const text of Object.values(sentinels)) {
    assert.equal(rawJournal.includes(text), false, `journal leaked ${text}`);
    assert.equal(
      serializedList.includes(text),
      false,
      `event list leaked ${text}`,
    );
    assert.equal(
      serializedTrace.includes(text),
      false,
      `usage trace leaked ${text}`,
    );
  }

  // Every persisted line has only the documented schema keys.
  const lines = rawJournal.trim().split("\n");
  assert.equal(lines.length, expectedHistory.length);
  for (const line of lines) {
    const parsed = JSON.parse(line);
    const allowedKeys =
      parsed.type === "round-end"
        ? ["type", "time", "round"]
        : parsed.type === "load"
          ? ["type", "item", "cause", "time", "round"]
          : ["type", "item", "time", "round"];
    assert.deepEqual(Object.keys(parsed).sort(), allowedKeys.sort());
  }
});

test("recorder and estimated usage keep input formats separate without side effects", async () => {
  const root = resolve("memory-session-format-check");
  const sessionId = "synthetic-format-separation";
  const { store, files } = memoryEventFiles();
  const now = () => new Date(Date.UTC(2026, 11, 30, 11, 0, 0));

  const recorder = await openSessionEvents({ root, sessionId, files, now });

  await assert.rejects(
    () =>
      recorder.record({
        kind: "skill",
        name: "guide",
        event: "loaded",
        text: sentinels.guideSummary,
      }),
    TypeError,
  );
  assert.deepEqual(recorder.list(), []);
  assert.equal(store.size, 0);

  assert.throws(
    () =>
      contextUsage({
        events: [{ type: "load", item: skillItem, cause: "user" }],
      }),
    TypeError,
  );
});
