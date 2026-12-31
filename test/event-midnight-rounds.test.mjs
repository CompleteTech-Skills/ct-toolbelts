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
import { projectRoundActivity } from "../packages/core/src/round-activity.ts";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";

function createLocalEventFiles() {
  const locks = new Map();
  return {
    async mkdir(path) {
      await mkdir(path, { recursive: true });
    },
    async read(path) {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if (error && error.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(path, text) {
      await appendFile(path, text, "utf8");
    },
    async truncate(path, byteLength) {
      const handle = await open(path, "r+");
      try {
        await handle.truncate(byteLength);
      } finally {
        await handle.close();
      }
    },
    async withLock(path, action) {
      const previous = locks.get(path) ?? Promise.resolve();
      let release;
      const current = new Promise((resolve) => {
        release = resolve;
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
  };
}

function createMemoryCacheFile() {
  let content;
  return {
    async read() {
      return content;
    },
    async replace(text) {
      content = text;
    },
  };
}

function createControlledClock(timestamps) {
  let index = 0;
  return {
    now() {
      assert.ok(
        index < timestamps.length,
        `Controlled clock exhausted at index ${index}`,
      );
      const value = timestamps[index];
      index += 1;
      return new Date(value);
    },
    remaining() {
      return timestamps.length - index;
    },
  };
}

async function createTempRoot(t) {
  const raw = await mkdtemp(join(tmpdir(), "event-midnight-rounds-"));
  const root = await realpath(raw);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

function sessionFilePath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

const EXPECTED_EVENT_KEYS = {
  load: ["cause", "item", "round", "time", "type"],
  unload: ["item", "round", "time", "type"],
  use: ["item", "round", "time", "type"],
  "round-end": ["round", "time", "type"],
};

function assertDocumentedHistory(rawText, expectedTimestamps) {
  assert.ok(rawText.endsWith("\n"), "history file must end with a newline");
  const lines = rawText.slice(0, -1).split("\n");
  assert.equal(lines.length, expectedTimestamps.length);

  let expectedRound = 1;
  const parsed = lines.map((line, index) => {
    assert.ok(line.length > 0, `line ${index} must not be empty`);
    const record = JSON.parse(line);
    assert.equal(typeof record, "object");
    assert.ok(record !== null && !Array.isArray(record));
    assert.ok(
      Object.hasOwn(EXPECTED_EVENT_KEYS, record.type),
      `unexpected event type: ${String(record.type)}`,
    );
    assert.deepEqual(
      Object.keys(record).sort(),
      EXPECTED_EVENT_KEYS[record.type],
    );
    assert.equal(record.time, expectedTimestamps[index]);
    assert.equal(new Date(record.time).toISOString(), record.time);
    assert.equal(record.round, expectedRound);

    if (record.type !== "round-end") {
      assert.equal(typeof record.item, "object");
      assert.ok(record.item !== null && !Array.isArray(record.item));
      assert.deepEqual(Object.keys(record.item).sort(), ["id", "kind"]);
      assert.ok(["skill", "tool", "belt"].includes(record.item.kind));
      assert.equal(typeof record.item.id, "string");
      assert.ok(record.item.id.length > 0);
    }

    if (record.type === "load") {
      assert.ok(["user", "automatic"].includes(record.cause));
    }

    if (record.type === "round-end") {
      expectedRound += 1;
    }

    return record;
  });

  return { lines, parsed };
}

function buildCandidates() {
  const commit = "0".repeat(40);
  const fingerprint = `sha256:${"0".repeat(64)}`;
  return [
    {
      ref: { kind: "skill", id: "alpha" },
      item: {
        kind: "skill",
        name: "alpha",
        repo: "github.com/example-org/sample-skills",
        path: "skills/alpha",
        commit,
      },
    },
    {
      ref: { kind: "tool", id: "beta" },
      item: {
        kind: "tool",
        server: "sample-tools",
        package: "npm:@example-org/sample-tools@1.0.0",
        tools: [{ name: "beta", fingerprint }],
      },
    },
    {
      ref: { kind: "skill", id: "gamma" },
      item: {
        kind: "skill",
        name: "gamma",
        repo: "github.com/example-org/sample-skills",
        path: "skills/gamma",
        commit,
      },
    },
    {
      ref: { kind: "skill", id: "auto-item" },
      item: {
        kind: "skill",
        name: "auto-item",
        repo: "github.com/example-org/sample-skills",
        path: "skills/auto-item",
        commit,
      },
    },
  ];
}

function createConsumerHarness(events) {
  const memory = openSaveMemory(createMemoryCacheFile());
  const presented = [];
  const coordinator = createRoundSaveCoordinator({
    project: "synthetic-project",
    events,
    memory,
    afterRounds: 1,
    beltItems: () => [],
    candidates: () => buildCandidates(),
    present: (question, eligibleItems) => {
      presented.push({
        items: eligibleItems.map((item) => ({ kind: item.kind, id: item.id })),
        optionCount: question.choices.length,
      });
      return { choice: "not-now" };
    },
  });
  return { memory, coordinator, presented };
}

async function runBoundarySequence({ root, sessionId, timestamps, reopen }) {
  const files = createLocalEventFiles();
  const clock = createControlledClock(timestamps);
  const openRecorder = () =>
    openSessionEvents({ root, sessionId, files, now: () => clock.now() });

  let recorder = await openRecorder();
  const suppressed = [];
  const checkPoints = [];

  const maybeReopen = async () => {
    if (reopen) {
      recorder = await openRecorder();
    }
  };

  // Round 1, before the date boundary.
  const firstUserLoad = await recorder.record({
    type: "load",
    item: { kind: "skill", id: "alpha" },
    cause: "user",
  });
  assert.equal(firstUserLoad?.round, 1);
  assert.equal(firstUserLoad?.cause, "user");
  assert.equal(firstUserLoad?.time, timestamps[0]);

  await maybeReopen();
  const autoLoad = await recorder.record({
    type: "load",
    item: { kind: "skill", id: "auto-item" },
    cause: "automatic",
  });
  assert.equal(autoLoad?.round, 1);
  assert.equal(autoLoad?.cause, "automatic");
  assert.equal(autoLoad?.time, timestamps[1]);

  const firstUseAlpha = await recorder.record({
    type: "use",
    item: { kind: "skill", id: "alpha" },
  });
  assert.equal(firstUseAlpha?.round, 1);
  assert.equal(firstUseAlpha?.time, timestamps[2]);

  // Cross the boundary without ending the round.
  await maybeReopen();

  const suppressedBeforeUnload = await recorder.record({
    type: "use",
    item: { kind: "skill", id: "alpha" },
  });
  assert.equal(suppressedBeforeUnload, null);
  suppressed.push("alpha-after-boundary");

  const secondUserLoad = await recorder.record({
    type: "load",
    item: { kind: "tool", id: "beta" },
    cause: "user",
  });
  assert.equal(secondUserLoad?.round, 1);
  assert.equal(secondUserLoad?.cause, "user");
  assert.equal(secondUserLoad?.time, timestamps[3]);

  await maybeReopen();
  const firstUseBeta = await recorder.record({
    type: "use",
    item: { kind: "tool", id: "beta" },
  });
  assert.equal(firstUseBeta?.round, 1);
  assert.equal(firstUseBeta?.time, timestamps[4]);

  const unloadAuto = await recorder.record({
    type: "unload",
    item: { kind: "skill", id: "auto-item" },
  });
  assert.equal(unloadAuto?.round, 1);
  assert.equal(unloadAuto?.time, timestamps[5]);

  // Round consumers must not advance or notify before an explicit round-end.
  const preEndHarness = createConsumerHarness(recorder);
  const preEndActivity = projectRoundActivity(recorder.list());
  assert.equal(preEndActivity.length, 1);
  assert.equal(preEndActivity[0].round, 1);
  assert.equal(preEndActivity[0].completed, false);
  const preEndDecision = await preEndHarness.memory.shouldAsk({
    project: "synthetic-project",
    events: recorder.list(),
    beltItems: [],
    afterRounds: 1,
  });
  assert.deepEqual(preEndDecision, {
    ask: false,
    items: [
      { kind: "skill", id: "alpha" },
      { kind: "tool", id: "beta" },
    ],
    reason: "too-early",
  });
  const preEndCheck = await preEndHarness.coordinator.check();
  assert.deepEqual(preEndCheck, { status: "skipped", reason: "too-early" });
  assert.equal(preEndHarness.presented.length, 0);
  checkPoints.push({
    stage: "before-round-end",
    outcome: preEndCheck,
    presentedCount: preEndHarness.presented.length,
  });

  // Explicit round-end completes round 1 and notifies consumers.
  await maybeReopen();
  const firstRoundEnd = await recorder.record({ type: "round-end" });
  assert.equal(firstRoundEnd?.round, 1);
  assert.equal(firstRoundEnd?.time, timestamps[6]);

  const postEndHarness = createConsumerHarness(recorder);
  const postEndActivity = projectRoundActivity(recorder.list());
  assert.equal(postEndActivity.length, 2);
  assert.equal(postEndActivity[0].round, 1);
  assert.equal(postEndActivity[0].completed, true);
  assert.equal(postEndActivity[1].round, 2);
  assert.equal(postEndActivity[1].completed, false);
  const postEndCheck = await postEndHarness.coordinator.check();
  assert.deepEqual(postEndCheck, {
    status: "presented",
    items: [
      { kind: "skill", id: "alpha" },
      { kind: "tool", id: "beta" },
    ],
    optedOut: false,
  });
  assert.equal(postEndHarness.presented.length, 1);
  checkPoints.push({
    stage: "after-round-end",
    outcome: postEndCheck,
    presentedCount: postEndHarness.presented.length,
  });

  // Next completed round (round 2) on the new date.
  await maybeReopen();
  const roundTwoUserLoad = await recorder.record({
    type: "load",
    item: { kind: "skill", id: "gamma" },
    cause: "user",
  });
  assert.equal(roundTwoUserLoad?.round, 2);
  assert.equal(roundTwoUserLoad?.cause, "user");
  assert.equal(roundTwoUserLoad?.time, timestamps[7]);

  const roundTwoAutoReload = await recorder.record({
    type: "load",
    item: { kind: "skill", id: "auto-item" },
    cause: "automatic",
  });
  assert.equal(roundTwoAutoReload?.round, 2);
  assert.equal(roundTwoAutoReload?.cause, "automatic");
  assert.equal(roundTwoAutoReload?.time, timestamps[8]);

  const suppressedNextRound = await recorder.record({
    type: "use",
    item: { kind: "skill", id: "alpha" },
  });
  assert.equal(suppressedNextRound, null);
  suppressed.push("alpha-in-round-2");

  const firstUseGamma = await recorder.record({
    type: "use",
    item: { kind: "skill", id: "gamma" },
  });
  assert.equal(firstUseGamma?.round, 2);
  assert.equal(firstUseGamma?.time, timestamps[9]);

  await maybeReopen();
  const secondRoundEnd = await recorder.record({ type: "round-end" });
  assert.equal(secondRoundEnd?.round, 2);
  assert.equal(secondRoundEnd?.time, timestamps[10]);

  assert.equal(clock.remaining(), 0, "all controlled timestamps must be used");

  const rawText = await readFile(sessionFilePath(root, sessionId), "utf8");
  const history = assertDocumentedHistory(rawText, timestamps);
  const events = recorder.list();
  assert.deepEqual(events, history.parsed);

  const activity = projectRoundActivity(events);
  return { events, activity, suppressed, checkPoints, rawLines: history.lines };
}

const BOUNDARY_CASES = [
  {
    name: "UTC midnight",
    timestamps: [
      "2026-06-14T23:59:57.000Z",
      "2026-06-14T23:59:58.000Z",
      "2026-06-14T23:59:59.000Z",
      "2026-06-15T00:00:00.000Z",
      "2026-06-15T00:00:01.000Z",
      "2026-06-15T00:00:02.000Z",
      "2026-06-15T00:00:03.000Z",
      "2026-06-15T00:00:04.000Z",
      "2026-06-15T00:00:05.000Z",
      "2026-06-15T00:00:06.000Z",
      "2026-06-15T00:00:07.000Z",
    ],
  },
  {
    name: "month change",
    timestamps: [
      "2026-01-31T23:59:57.000Z",
      "2026-01-31T23:59:58.000Z",
      "2026-01-31T23:59:59.000Z",
      "2026-02-01T00:00:00.000Z",
      "2026-02-01T00:00:01.000Z",
      "2026-02-01T00:00:02.000Z",
      "2026-02-01T00:00:03.000Z",
      "2026-02-01T00:00:04.000Z",
      "2026-02-01T00:00:05.000Z",
      "2026-02-01T00:00:06.000Z",
      "2026-02-01T00:00:07.000Z",
    ],
  },
  {
    name: "year change",
    timestamps: [
      "2026-12-31T23:59:57.000Z",
      "2026-12-31T23:59:58.000Z",
      "2026-12-31T23:59:59.000Z",
      "2027-01-01T00:00:00.000Z",
      "2027-01-01T00:00:01.000Z",
      "2027-01-01T00:00:02.000Z",
      "2027-01-01T00:00:03.000Z",
      "2027-01-01T00:00:04.000Z",
      "2027-01-01T00:00:05.000Z",
      "2027-01-01T00:00:06.000Z",
      "2027-01-01T00:00:07.000Z",
    ],
  },
  {
    name: "leap day entry",
    timestamps: [
      "2024-02-28T23:59:57.000Z",
      "2024-02-28T23:59:58.000Z",
      "2024-02-28T23:59:59.000Z",
      "2024-02-29T00:00:00.000Z",
      "2024-02-29T00:00:01.000Z",
      "2024-02-29T00:00:02.000Z",
      "2024-02-29T00:00:03.000Z",
      "2024-02-29T00:00:04.000Z",
      "2024-02-29T00:00:05.000Z",
      "2024-02-29T00:00:06.000Z",
      "2024-02-29T00:00:07.000Z",
    ],
  },
  {
    name: "leap day exit",
    timestamps: [
      "2024-02-29T23:59:57.000Z",
      "2024-02-29T23:59:58.000Z",
      "2024-02-29T23:59:59.000Z",
      "2024-03-01T00:00:00.000Z",
      "2024-03-01T00:00:01.000Z",
      "2024-03-01T00:00:02.000Z",
      "2024-03-01T00:00:03.000Z",
      "2024-03-01T00:00:04.000Z",
      "2024-03-01T00:00:05.000Z",
      "2024-03-01T00:00:06.000Z",
      "2024-03-01T00:00:07.000Z",
    ],
  },
];

test("events spanning date boundaries stay in one round across reopen", async (t) => {
  const root = await createTempRoot(t);

  for (const boundary of BOUNDARY_CASES) {
    await t.test(boundary.name, async () => {
      const slug = boundary.name.replaceAll(" ", "-");
      const uninterrupted = await runBoundarySequence({
        root,
        sessionId: `${slug}-uninterrupted`,
        timestamps: boundary.timestamps,
        reopen: false,
      });
      const reopened = await runBoundarySequence({
        root,
        sessionId: `${slug}-reopened`,
        timestamps: boundary.timestamps,
        reopen: true,
      });

      assert.deepEqual(reopened.events, uninterrupted.events);
      assert.deepEqual(reopened.activity, uninterrupted.activity);
      assert.deepEqual(reopened.suppressed, uninterrupted.suppressed);
      assert.deepEqual(reopened.checkPoints, uninterrupted.checkPoints);
      assert.deepEqual(reopened.rawLines, uninterrupted.rawLines);

      assert.deepEqual(
        reopened.events.map((event) => ({
          type: event.type,
          round: event.round,
          ...(event.type === "load" ? { cause: event.cause } : {}),
        })),
        [
          { type: "load", round: 1, cause: "user" },
          { type: "load", round: 1, cause: "automatic" },
          { type: "use", round: 1 },
          { type: "load", round: 1, cause: "user" },
          { type: "use", round: 1 },
          { type: "unload", round: 1 },
          { type: "round-end", round: 1 },
          { type: "load", round: 2, cause: "user" },
          { type: "load", round: 2, cause: "automatic" },
          { type: "use", round: 2 },
          { type: "round-end", round: 2 },
        ],
      );

      assert.equal(reopened.activity.length, 3);
      assert.equal(reopened.activity[0].completed, true);
      assert.equal(reopened.activity[1].completed, true);
      assert.equal(reopened.activity[2].completed, false);
    });
  }
});

test("single round spanning consecutive leap-day midnights stays in round 1", async (t) => {
  const root = await createTempRoot(t);
  const files = createLocalEventFiles();
  const timestamps = [
    "2024-02-28T23:59:59.000Z",
    "2024-02-29T00:00:01.000Z",
    "2024-02-29T23:59:59.000Z",
    "2024-03-01T00:00:01.000Z",
    "2024-03-01T00:00:02.000Z",
    "2024-03-01T00:00:03.000Z",
  ];
  const clock = createControlledClock(timestamps);
  const sessionId = "leap-span-single-round";
  const openRecorder = () =>
    openSessionEvents({ root, sessionId, files, now: () => clock.now() });

  let recorder = await openRecorder();
  await recorder.record({
    type: "load",
    item: { kind: "skill", id: "alpha" },
    cause: "user",
  });

  // Cross Feb 28 -> Feb 29 with a new recorder.
  recorder = await openRecorder();
  await recorder.record({
    type: "load",
    item: { kind: "skill", id: "auto-item" },
    cause: "automatic",
  });

  // Stay in round 1 through Feb 29.
  recorder = await openRecorder();
  await recorder.record({
    type: "use",
    item: { kind: "skill", id: "alpha" },
  });

  // Cross Feb 29 -> Mar 1 with another new recorder.
  recorder = await openRecorder();
  assert.equal(
    await recorder.record({
      type: "use",
      item: { kind: "skill", id: "alpha" },
    }),
    null,
  );
  await recorder.record({
    type: "unload",
    item: { kind: "skill", id: "auto-item" },
  });

  const beforeEnd = projectRoundActivity(recorder.list());
  assert.equal(beforeEnd.length, 1);
  assert.equal(beforeEnd[0].completed, false);

  await recorder.record({ type: "round-end" });
  const nextLoad = await recorder.record({
    type: "load",
    item: { kind: "tool", id: "beta" },
    cause: "user",
  });
  assert.equal(nextLoad?.round, 2);
  assert.equal(clock.remaining(), 0);

  const rawText = await readFile(sessionFilePath(root, sessionId), "utf8");
  const { parsed } = assertDocumentedHistory(rawText, timestamps);
  assert.deepEqual(
    parsed.map((event) => event.round),
    [1, 1, 1, 1, 1, 2],
  );
});
