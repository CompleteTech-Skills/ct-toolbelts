import test from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const writer = { kind: "skill", id: "writer" };
const search = { kind: "tool", id: "search" };
const calendar = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function localClock(instant) {
  return calendar.format(new Date(instant));
}

function eventShape(event) {
  const item =
    "item" in event ? { kind: event.item.kind, id: event.item.id } : {};
  return {
    type: event.type,
    ...item,
    ...(event.cause ? { cause: event.cause } : {}),
    round: event.round,
  };
}

function createEventFiles() {
  const contents = new Map();
  const locks = new Map();
  return {
    async mkdir() {},
    async read(path) {
      return contents.get(path) ?? null;
    },
    async append(path, text) {
      contents.set(path, (contents.get(path) ?? "") + text);
    },
    async truncate(path, byteLength) {
      contents.set(
        path,
        Buffer.from(contents.get(path) ?? "")
          .subarray(0, byteLength)
          .toString(),
      );
    },
    async withLock(path, action) {
      const previous = locks.get(path) ?? Promise.resolve();
      let release;
      const current = new Promise((resolve) => {
        release = resolve;
      });
      locks.set(
        path,
        previous.then(() => current),
      );
      await previous;
      try {
        return await action();
      } finally {
        release();
      }
    },
  };
}

async function recordTimeline({
  root,
  files,
  sessionId,
  timestamps,
  reopenAt,
}) {
  let timeIndex = 0;
  const open = () =>
    openSessionEvents({
      root,
      sessionId,
      files,
      now: () => new Date(timestamps[timeIndex++]),
    });
  let events = await open();
  const decisions = [];
  const record = async (input) => {
    const result = await events.record(input);
    decisions.push(result === null ? null : result.type);
    return result;
  };

  await record({ type: "load", item: writer, cause: "user" });
  await record({ type: "use", item: writer });
  await record({ type: "unload", item: writer });
  await record({ type: "round-end" });
  await record({ type: "load", item: writer, cause: "automatic" });
  if (reopenAt === 5) {
    events = await open();
  }
  await record({ type: "use", item: writer });
  await record({ type: "load", item: search, cause: "automatic" });
  await record({ type: "use", item: search });
  await record({ type: "unload", item: writer });
  await record({ type: "round-end" });

  return { events: events.list().map(eventShape), decisions };
}

test("session event order and first use do not depend on local DST transitions", async () => {
  const root = tmpdir();
  const files = createEventFiles();

  const timelines = {
    ordinary: [
      "2026-02-10T14:00:00.000Z",
      "2026-02-10T14:01:00.000Z",
      "2026-02-10T14:02:00.000Z",
      "2026-02-10T14:03:00.000Z",
      "2026-02-10T14:04:00.000Z",
      "2026-02-10T14:05:00.000Z",
      "2026-02-10T14:06:00.000Z",
      "2026-02-10T14:07:00.000Z",
      "2026-02-10T14:08:00.000Z",
      "2026-02-10T14:09:00.000Z",
    ],
    springForward: [
      "2026-03-08T06:58:00.000Z",
      "2026-03-08T06:59:00.000Z",
      "2026-03-08T07:00:00.000Z",
      "2026-03-08T07:01:00.000Z",
      "2026-03-08T07:02:00.000Z",
      "2026-03-08T07:03:00.000Z",
      "2026-03-08T07:04:00.000Z",
      "2026-03-08T07:05:00.000Z",
      "2026-03-08T07:06:00.000Z",
      "2026-03-08T07:07:00.000Z",
    ],
    fallBack: [
      "2026-11-01T05:58:00.000Z",
      "2026-11-01T05:59:00.000Z",
      "2026-11-01T06:00:00.000Z",
      "2026-11-01T06:01:00.000Z",
      "2026-11-01T06:02:00.000Z",
      "2026-11-01T06:03:00.000Z",
      "2026-11-01T06:04:00.000Z",
      "2026-11-01T06:05:00.000Z",
      "2026-11-01T06:06:00.000Z",
      "2026-11-01T06:07:00.000Z",
    ],
  };

  assert.equal(localClock(timelines.springForward[1]), "01:59");
  assert.equal(localClock(timelines.springForward[2]), "03:00");
  assert.equal(localClock(timelines.fallBack[1]), "01:59");
  assert.equal(localClock(timelines.fallBack[2]), "01:00");
  assert.equal(
    localClock(timelines.fallBack[2]),
    localClock("2026-11-01T05:00:00.000Z"),
  );
  assert.notEqual(timelines.fallBack[2], "2026-11-01T05:00:00.000Z");

  const ordinary = await recordTimeline({
    root,
    files,
    sessionId: "ordinary",
    timestamps: timelines.ordinary,
  });
  const springForward = await recordTimeline({
    root,
    files,
    sessionId: "spring-forward",
    timestamps: timelines.springForward,
  });
  const fallBack = await recordTimeline({
    root,
    files,
    sessionId: "fall-back",
    timestamps: timelines.fallBack,
    reopenAt: 5,
  });

  assert.deepEqual(springForward, ordinary);
  assert.deepEqual(fallBack, ordinary);
  assert.deepEqual(ordinary.decisions, [
    "load",
    "use",
    "unload",
    "round-end",
    "load",
    null,
    "load",
    "use",
    "unload",
    "round-end",
  ]);
  assert.deepEqual(
    ordinary.events.map((event) => event.round),
    [1, 1, 1, 1, 2, 2, 2, 2, 2],
  );
  assert.deepEqual(
    ordinary.events
      .filter((event) => event.type === "load")
      .map((event) => event.cause),
    ["user", "automatic", "automatic"],
  );
});
