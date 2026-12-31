import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { replayRoundOpeningState } from "../packages/core/src/event-round-opening-state.ts";
import { projectRoundActivity } from "../packages/core/src/round-activity.ts";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";
import { createCommandEventDelivery } from "../packages/server/src/command-event-delivery.ts";
import { createCommandEventRecorder } from "../packages/server/src/command-event-records.ts";

const time = "2026-12-30T12:00:00.000Z";

async function session(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "round-refusal-")));
  t.after(() => rm(root, { recursive: true, force: true }));

  function openLog() {
    const files = nodeEventFiles();
    // The production directory privacy check requires POSIX permissions.
    if (process.platform === "win32") {
      files.mkdir = async (path) => {
        await mkdir(path, { recursive: true });
      };
    }
    return openSessionEvents({
      root,
      sessionId: "fixture-rounds",
      files,
      now: () => new Date(time),
    });
  }

  const log = await openLog();
  async function checkHistory(live, expected, writer = log) {
    assert.deepEqual(live, expected);
    assert.deepEqual(writer.list(), expected);
    const names = await readdir(root);
    assert.equal(names.length, 1);
    assert.match(names[0], /\.jsonl$/);
    const raw = await readFile(join(root, names[0]), "utf8");
    const rows = raw
      .trimEnd()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));
    assert.deepEqual(rows, expected);
    const reopened = await openLog();
    assert.deepEqual(reopened.list(), live);
    return reopened;
  }
  return { log, checkHistory };
}

const jsonResult = (body) => ({
  content: [{ type: "text", text: JSON.stringify(body) }],
});

test("a refused unload keeps the tool available and only the successful retry records first use", async (t) => {
  const { log, checkHistory } = await session(t);
  const live = [];
  const observed = {
    async record(input) {
      const stored = await log.record(input);
      if (stored !== null) live.push(stored);
      return stored;
    },
  };
  const delivery = createCommandEventDelivery(observed);
  const tool = { kind: "tool", server: "fixture", name: "count", shown: "" };
  const skill = { kind: "skill", name: "notes", shown: "" };
  const empty = { loads: {}, inContext: {} };
  const explicit = { loads: { kit: [tool] }, inContext: {} };
  const both = { loads: { kit: [tool], notes: [skill] }, inContext: {} };
  const automatic = { loads: { notes: [skill] }, inContext: {} };

  await delivery.record({
    command: "load",
    name: "kit",
    cause: "user",
    isBelt: true,
    before: empty,
    after: explicit,
    result: jsonResult({ status: "loaded" }),
  });
  await delivery.record({
    command: "load",
    name: "notes",
    cause: "automatic",
    isBelt: false,
    before: explicit,
    after: both,
    result: jsonResult({ status: "loaded" }),
  });

  const beltRef = { kind: "belt", id: "belt:kit" };
  const toolRef = { kind: "tool", id: "tool:fixture/count" };
  const skillRef = { kind: "skill", id: "skill:notes" };
  const loads = [
    { type: "load", item: beltRef, cause: "user", time, round: 1 },
    { type: "load", item: toolRef, cause: "user", time, round: 1 },
    { type: "load", item: skillRef, cause: "automatic", time, round: 1 },
  ];
  await checkHistory(live, loads);

  // A proposed change in membership is insufficient without a successful result.
  const unload = {
    command: "unload",
    name: "kit",
    belts: ["kit"],
    before: both,
    after: automatic,
  };
  await delivery.record({
    ...unload,
    result: jsonResult({ status: "refused" }),
  });
  await checkHistory(live, loads);

  const run = { command: "run_tool", server: tool.server, name: tool.name };
  await delivery.record({ ...run, result: { isError: true } });
  await checkHistory(live, loads);

  const used = [...loads, { type: "use", item: toolRef, time, round: 1 }];
  await delivery.record({ ...run, result: { isError: false } });
  await checkHistory(live, used);
  await delivery.record({ ...run, result: { isError: false } });
  await checkHistory(live, used);

  await observed.record({ type: "round-end" });
  const finished = [...used, { type: "round-end", time, round: 1 }];
  const reopened = await checkHistory(live, finished);
  const history = reopened.list();
  assert.deepEqual(projectRoundActivity(history)[0], {
    round: 1,
    completed: true,
    userLoads: [beltRef, toolRef],
    automaticLoads: [skillRef],
    unloads: [],
    firstUses: [toolRef],
  });
  const members = [
    { item: beltRef, cause: "user", eventPosition: 0 },
    { item: toolRef, cause: "user", eventPosition: 1 },
    { item: skillRef, cause: "automatic", eventPosition: 2 },
  ];
  assert.deepEqual(replayRoundOpeningState(history, 2), {
    round: 2,
    completed: false,
    opening: members,
    added: [],
    closing: members,
  });

  const next = createCommandEventRecorder(reopened);
  assert.deepEqual(await next.recordOutcome({ ...run, status: "ok" }), []);
  const firstRead = await next.recordOutcome({
    command: "read_skill",
    name: skill.name,
    status: "ok",
  });
  const removed = await next.recordOutcome({
    command: "unload",
    status: "unloaded",
    belts: ["kit"],
    removed: [tool],
  });
  await checkHistory(
    [...live, ...firstRead, ...removed],
    [
      ...finished,
      { type: "use", item: skillRef, time, round: 2 },
      { type: "unload", item: beltRef, time, round: 2 },
      { type: "unload", item: toolRef, time, round: 2 },
    ],
    reopened,
  );
});

test("a round with only unsuccessful commands records just its end", async (t) => {
  const { log, checkHistory } = await session(t);
  const recorder = createCommandEventRecorder(log);
  const live = [];
  for (const outcome of [
    { command: "load", status: "refused", name: "kit", isBelt: true },
    { command: "load", status: "failed", name: "notes", cause: "automatic" },
    { command: "unload", status: "refused" },
    { command: "run_tool", status: "error" },
    { command: "read_skill", status: "error" },
  ]) {
    const batch = await recorder.recordOutcome(outcome);
    assert.deepEqual(batch, []);
    live.push(...batch);
    assert.deepEqual(log.list(), []);
  }

  live.push(await log.record({ type: "round-end" }));
  const reopened = await checkHistory(live, [
    { type: "round-end", time, round: 1 },
  ]);
  assert.deepEqual(replayRoundOpeningState(reopened.list(), 2), {
    round: 2,
    completed: false,
    opening: [],
    added: [],
    closing: [],
  });
});
