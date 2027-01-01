import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";
import { summarizeRoundFirstUseCohorts } from "../packages/core/src/round-first-use-cohorts.ts";

const target = { kind: "skill", id: "synthetic-shared" };
const namesake = { kind: "tool", id: "synthetic-shared" };
const sessionId = "synthetic-round-use-cause-exchange";
const files = nodeEventFiles();

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "round-use-cohort-cause-exchange-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function open(root) {
  return openSessionEvents({
    root,
    sessionId,
    files,
    now: () => new Date("2027-01-01T12:00:00.000Z"),
  });
}

async function recordHistory(root, useAfterReload, reopenAtBoundaries) {
  let session = await open(root);
  const boundarySnapshots = [];
  const record = async (event) => {
    await session.record(event);
    if (event.type !== "round-end") return;

    const beforeReopen = session.list();
    const summaryBeforeReopen = summarizeRoundFirstUseCohorts(beforeReopen);
    if (reopenAtBoundaries) {
      session = await open(root);
      assert.deepEqual(session.list(), beforeReopen);
      assert.deepEqual(
        summarizeRoundFirstUseCohorts(session.list()),
        summaryBeforeReopen,
      );
    }
    boundarySnapshots.push(summaryBeforeReopen);
  };

  await record({ type: "load", item: target, cause: "user" });
  await record({ type: "load", item: namesake, cause: "automatic" });
  if (!useAfterReload) await record({ type: "use", item: target });
  await record({ type: "use", item: namesake });
  await record({ type: "round-end" });

  await record({ type: "unload", item: target });
  await record({ type: "load", item: target, cause: "automatic" });
  if (useAfterReload) await record({ type: "use", item: target });
  await record({ type: "round-end" });

  return {
    events: session.list(),
    summary: summarizeRoundFirstUseCohorts(session.list()),
    boundarySnapshots,
  };
}

test("reopened round cohorts retain first-use attribution across a cause exchange", async (t) => {
  const beforeRoot = await makeRoot(t);
  const beforeReopenedRoot = await makeRoot(t);
  const afterRoot = await makeRoot(t);
  const afterReopenedRoot = await makeRoot(t);

  const before = await recordHistory(beforeRoot, false, false);
  const beforeReopened = await recordHistory(beforeReopenedRoot, false, true);
  const after = await recordHistory(afterRoot, true, false);
  const afterReopened = await recordHistory(afterReopenedRoot, true, true);

  assert.deepEqual(beforeReopened.events, before.events);
  assert.deepEqual(beforeReopened.summary, before.summary);
  assert.deepEqual(afterReopened.events, after.events);
  assert.deepEqual(afterReopened.summary, after.summary);
  assert.equal(
    before.events.filter((event) => event.type === "load").length,
    3,
  );
  assert.equal(after.events.filter((event) => event.type === "load").length, 3);
  assert.equal(before.events.filter((event) => event.type === "use").length, 2);
  assert.equal(after.events.filter((event) => event.type === "use").length, 2);

  assert.deepEqual(before.summary, [
    {
      round: 1,
      cause: "automatic",
      loaded: 1,
      usedInLoadRound: 1,
      usedLater: 0,
      usedBeforeLoad: 0,
      unloadedWithoutUse: 0,
      awaitingUse: 0,
    },
    {
      round: 1,
      cause: "user",
      loaded: 1,
      usedInLoadRound: 1,
      usedLater: 0,
      usedBeforeLoad: 0,
      unloadedWithoutUse: 0,
      awaitingUse: 0,
    },
    {
      round: 2,
      cause: "automatic",
      loaded: 1,
      usedInLoadRound: 0,
      usedLater: 0,
      usedBeforeLoad: 1,
      unloadedWithoutUse: 0,
      awaitingUse: 0,
    },
  ]);
  assert.deepEqual(after.summary, [
    {
      round: 1,
      cause: "automatic",
      loaded: 1,
      usedInLoadRound: 1,
      usedLater: 0,
      usedBeforeLoad: 0,
      unloadedWithoutUse: 0,
      awaitingUse: 0,
    },
    {
      round: 1,
      cause: "user",
      loaded: 1,
      usedInLoadRound: 0,
      usedLater: 0,
      usedBeforeLoad: 0,
      unloadedWithoutUse: 1,
      awaitingUse: 0,
    },
    {
      round: 2,
      cause: "automatic",
      loaded: 1,
      usedInLoadRound: 1,
      usedLater: 0,
      usedBeforeLoad: 0,
      unloadedWithoutUse: 0,
      awaitingUse: 0,
    },
  ]);
  assert.deepEqual(
    before.boundarySnapshots[0],
    beforeReopened.boundarySnapshots[0],
  );
  assert.deepEqual(
    before.boundarySnapshots[1],
    beforeReopened.boundarySnapshots[1],
  );
  assert.deepEqual(
    after.boundarySnapshots[0],
    afterReopened.boundarySnapshots[0],
  );
  assert.deepEqual(
    after.boundarySnapshots[1],
    afterReopened.boundarySnapshots[1],
  );
  for (const history of [before.events, after.events]) {
    const finalTargetEvent = history
      .filter(
        (event) =>
          "item" in event &&
          event.item.kind === target.kind &&
          event.item.id === target.id,
      )
      .at(-1);
    assert.notEqual(finalTargetEvent.type, "unload");
  }
});
