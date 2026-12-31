import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import {
  addedItems,
  openSaveMemory,
} from "../packages/core/src/save-question-timing.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

function memoryEventFiles() {
  let log = "";
  return {
    async mkdir() {},
    async read() {
      return log || null;
    },
    async append(_path, text) {
      log += text;
    },
    async truncate() {
      assert.fail("The recorded history should replay without repair");
    },
    async withLock(_path, action) {
      return action();
    },
  };
}

test("rotating belt membership remembers only the candidate set asked about until project opt-out", async () => {
  const project = "site-review";
  const audit = { kind: "skill", id: "skill:audit" };
  const review = { kind: "skill", id: "skill:review" };
  const links = { kind: "tool", id: "tool:site/links" };
  const images = { kind: "tool", id: "tool:site/images" };

  const original = { beltItems: [review, images], items: [audit, links] };
  const rotated = { beltItems: [review, links], items: [audit, images] };
  const returned = { beltItems: [images, review], items: [audit, links] };

  const session = {
    root: resolve("events"),
    sessionId: "membership-rotation",
    files: memoryEventFiles(),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  };
  const history = await openSessionEvents(session);
  for (const item of [links, review, images, audit]) {
    await history.record({ type: "load", item, cause: "user" });
  }
  await history.record({ type: "round-end" });
  const firstRound = history.list();
  await history.record({ type: "use", item: links });
  await history.record({ type: "round-end" });
  const secondRound = history.list();

  let saved;
  let writes = 0;
  const file = {
    async read() {
      return saved;
    },
    async replace(text) {
      saved = text;
      writes++;
    },
  };

  async function check(
    memory,
    events,
    { beltItems, items },
    reason,
    scope = project,
  ) {
    const before = writes;
    assert.deepEqual(addedItems(events, beltItems), items);
    const decision = await memory.shouldAsk({
      project: scope,
      events,
      beltItems,
    });
    assert.deepEqual(decision, { ask: reason === "ask", reason, items });
    assert.equal(writes, before, "Checking eligibility must not change memory");
    return decision.items;
  }

  const memory = openSaveMemory(file);
  for (const membership of [original, rotated]) {
    await check(memory, firstRound, membership, "too-early");
  }
  await check(
    memory,
    secondRound,
    { beltItems: [review, links, images], items: [audit] },
    "too-few",
  );
  await check(memory, secondRound, rotated, "ask");
  const asked = await check(memory, secondRound, original, "ask");
  await memory.markAsked(project, asked);

  async function checkRotation(store, events) {
    await check(store, events, rotated, "ask");
    await check(store, events, returned, "already-asked");
    await check(store, events, rotated, "ask");
  }
  await checkRotation(memory, secondRound);

  const replay = (await openSessionEvents(session)).list();
  assert.deepEqual(replay, secondRound);
  const reopened = openSaveMemory(file);
  await checkRotation(reopened, replay);

  await reopened.optOut(project);
  for (const store of [reopened, openSaveMemory(file)]) {
    await check(store, replay, returned, "opted-out");
    await check(store, replay, rotated, "opted-out");
    await check(store, replay, original, "ask", "other-project");
  }
});
