import test from "node:test";
import assert from "node:assert/strict";
import { openCommandReminderCount } from "../packages/core/src/command-reminder-count.ts";
import { createCommandEventRecorder } from "../packages/server/src/command-event-records.ts";

function memoryStarFile(initial = null) {
  let text = initial;
  let lock = Promise.resolve();
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
    async withLock(action) {
      const previous = lock;
      let release;
      lock = new Promise((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await action();
      } finally {
        release();
      }
    },
  };
}

function memoryEvents() {
  const stored = [];
  let round = 1;
  let tick = 0;
  const loaded = new Set();
  const used = new Set();
  const key = (item) => `${item.kind}:${item.id}`;
  return {
    stored,
    async record(event) {
      if (event.type === "use") {
        const id = key(event.item);
        if (!loaded.has(id)) throw new Error("Cannot use an unloaded item");
        if (used.has(id)) return null;
        used.add(id);
      }
      const result = {
        ...event,
        ...(event.item ? { item: { ...event.item } } : {}),
        time: new Date(Date.UTC(2026, 11, 30, 12, 0, tick++)).toISOString(),
        round,
      };
      stored.push(result);
      if (event.type === "load") loaded.add(key(event.item));
      if (event.type === "unload") loaded.delete(key(event.item));
      if (event.type === "round-end") {
        round++;
        loaded.clear();
        used.clear();
      }
      return result;
    },
  };
}

const expectedMessages = [
  [5, "ask-tool-belts"],
  [10, "ask-author"],
  [15, "ask-tool-belts"],
  [20, "ask-author"],
  [25, "ask-tool-belts"],
  [30, "ask-author"],
];

async function runHistory({ insertNonUses, starred }) {
  const initial = starred
    ? JSON.stringify({
        version: 1,
        uses: 0,
        toolBeltsStarred: true,
        thanked: true,
        dontAskAgain: false,
      })
    : null;
  const starFile = memoryStarFile(initial);
  const eventStore = memoryEvents();
  let recorder = createCommandEventRecorder(eventStore);
  let counter = openCommandReminderCount(starFile);
  const counts = [];
  const messages = [];

  async function command(outcome) {
    const batch = await recorder.recordOutcome(outcome);
    return counter.recordCommandBatch(batch);
  }

  for (let use = 1; use <= 30; use++) {
    const item = { kind: "skill", name: `milestone-skill-${use}` };
    const loaded = await command({
      command: "load",
      status: "loaded",
      name: `milestone-belt-${use}`,
      cause: "user",
      isBelt: true,
      items: [item],
    });
    counts.push([loaded.state.uses, loaded.counted]);
    if (loaded.message !== null)
      messages.push([loaded.state.uses, loaded.message]);
    assert.equal(loaded.state.uses, use);

    if (!insertNonUses || use % 5 !== 0) continue;

    for (let emptyNumber = 1; emptyNumber <= 3; emptyNumber++) {
      const empty = await command({
        command: "load",
        status: "failed",
        name: `empty-${use}-${emptyNumber}`,
      });
      counts.push([empty.state.uses, empty.counted]);
      assert.equal(empty.state.uses, use);
      assert.equal(empty.counted, false);
      assert.equal(empty.message, null);
    }

    const firstUse = await command({
      command: "read_skill",
      status: "ok",
      name: item.name,
    });
    counts.push([firstUse.state.uses, firstUse.counted]);
    assert.equal(firstUse.state.uses, use);
    assert.equal(firstUse.counted, false);
    assert.equal(firstUse.message, null);

    const unloaded = await command({
      command: "unload",
      status: "unloaded",
      belts: [`milestone-belt-${use}`],
      removed: [item],
    });
    counts.push([unloaded.state.uses, unloaded.counted]);
    assert.equal(unloaded.state.uses, use);
    assert.equal(unloaded.counted, false);
    assert.equal(unloaded.message, null);

    const boundary = await counter.recordCommandBatch([
      await eventStore.record({ type: "round-end" }),
    ]);
    counts.push([boundary.state.uses, boundary.counted]);
    assert.equal(boundary.state.uses, use);
    assert.equal(boundary.counted, false);
    assert.equal(boundary.message, null);

    const reload = await command({
      command: "load",
      status: "loaded",
      name: `milestone-belt-${use}`,
      cause: "automatic",
      isBelt: true,
      items: [item],
    });
    counts.push([reload.state.uses, reload.counted]);
    assert.equal(reload.state.uses, use);
    assert.equal(reload.counted, false);
    assert.equal(reload.message, null);

    // Reopening both state handles must not replay old commands or move the count.
    recorder = createCommandEventRecorder(eventStore);
    counter = openCommandReminderCount(starFile);
    assert.equal((await counter.read()).uses, use);
  }

  assert.deepEqual(
    messages,
    starred
      ? [
          [5, "credit-author"],
          [10, "credit-author"],
          [15, "credit-author"],
          [20, "credit-author"],
          [25, "credit-author"],
          [30, "credit-author"],
        ]
      : expectedMessages,
  );
  return { counts, messages, state: await counter.read() };
}

for (const starred of [false, true]) {
  test(`empty commands leave fifth-use messages intact through use 30${starred ? " after star and thanks" : ""}`, async () => {
    const baseline = await runHistory({ insertNonUses: false, starred });
    const noisy = await runHistory({ insertNonUses: true, starred });

    assert.deepEqual(baseline.messages, noisy.messages);
    assert.deepEqual(noisy.state, baseline.state);
    assert.equal(baseline.state.uses, 30);
    assert.equal(noisy.state.uses, 30);
    assert.equal(noisy.counts.filter(([, counted]) => counted).length, 30);
    assert.equal(noisy.counts.length, 30 + 6 * 7);
  });
}
