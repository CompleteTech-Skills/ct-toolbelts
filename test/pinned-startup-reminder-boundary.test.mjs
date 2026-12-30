import assert from "node:assert/strict";
import test from "node:test";
import { openCommandReminderCount } from "../packages/core/src/command-reminder-count.ts";
import {
  newStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";
import { createCommandEventDelivery } from "../packages/server/src/command-event-delivery.ts";
import {
  loadPinnedBelts,
  pinnedInstructions,
} from "../packages/server/src/pinned-load.ts";

function makeMemoryStarFile(initialState) {
  let stored = writeStarState(initialState);
  let locked = Promise.resolve();
  return {
    async read() {
      return stored;
    },
    async replace(text) {
      stored = text;
    },
    async withLock(action) {
      const previous = locked;
      let release;
      locked = new Promise((resolve) => {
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

function makeEventLog() {
  const events = [];
  return {
    events,
    async record(event) {
      const recorded = {
        ...event,
        time: new Date(
          Date.UTC(2026, 11, 30, 12, 0, events.length),
        ).toISOString(),
        round: 1,
      };
      events.push(recorded);
      return recorded;
    },
  };
}

const skill = (name) => ({
  kind: "skill",
  name,
  shown: `Synthetic instructions for ${name}.`,
});
const tool = (server, name) => ({
  kind: "tool",
  server,
  name,
  shown: `Synthetic definition for ${server}/${name}.`,
});
const response = (body) => ({
  content: [{ type: "text", text: JSON.stringify(body) }],
});

test("automatic pinned startup crosses a reminder milestone without counting a use", async () => {
  const initial = { ...newStarState, uses: 4 };
  const file = makeMemoryStarFile(initial);
  const counter = openCommandReminderCount(file);
  const eventLog = makeEventLog();
  const delivery = createCommandEventDelivery(eventLog);

  const pins = [
    "writing-kit",
    "review-kit",
    "writing-kit",
    "waiting-kit",
    "broken-kit",
  ];
  const backendCalls = [];
  const answers = new Map([
    [
      "writing-kit",
      {
        status: "loaded",
        items: [skill("clear-prose"), tool("draft", "outline")],
      },
    ],
    ["review-kit", { status: "loaded", items: [skill("check-claims")] }],
    ["waiting-kit", { status: "waiting", message: "Synthetic approval wait." }],
    ["broken-kit", new Error("Synthetic backend failure.")],
  ]);

  const startup = await loadPinnedBelts({
    belts: pins,
    async load(name, options) {
      backendCalls.push({ name, cause: options.cause });
      const answer = answers.get(name);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  });

  assert.deepEqual(backendCalls, [
    { name: "writing-kit", cause: "automatic" },
    { name: "review-kit", cause: "automatic" },
    { name: "waiting-kit", cause: "automatic" },
    { name: "broken-kit", cause: "automatic" },
  ]);
  assert.deepEqual(
    startup.loaded.map(({ belt }) => belt),
    ["writing-kit", "review-kit"],
  );
  assert.deepEqual(
    startup.notLoaded.map(({ belt, status }) => ({ belt, status })),
    [
      { belt: "waiting-kit", status: "waiting" },
      { belt: "broken-kit", status: "failed" },
    ],
  );
  const instructions = pinnedInstructions("Ready.", startup, 500);
  assert.match(instructions, /clear-prose/);
  assert.match(instructions, /draft\/outline/);
  assert.match(instructions, /check-claims/);
  assert.match(instructions, /waiting-kit \(waiting\)/);
  assert.match(instructions, /broken-kit \(failed\)/);

  let before = { loads: {}, inContext: {} };
  for (const loaded of startup.loaded) {
    const after = {
      loads: { ...before.loads, [loaded.belt]: loaded.items },
      inContext: {},
    };
    await delivery.record({
      command: "load",
      name: loaded.belt,
      cause: "automatic",
      isBelt: true,
      before,
      after,
      result: response({ status: "loaded", items: loaded.items }),
    });
    const batch = eventLog.events.splice(0);
    const counted = await counter.recordCommandBatch(batch);
    assert.equal(counted.counted, false);
    assert.equal(counted.state.uses, 4);
    before = after;
  }
  assert.equal((await counter.read()).uses, 4);

  const explicitItems = [
    skill("meeting-notes"),
    tool("calendar", "find_slot"),
    tool("calendar", "create_event"),
  ];
  const explicitAfter = {
    loads: { ...before.loads, "meeting-kit": explicitItems },
    inContext: {},
  };
  await delivery.record({
    command: "load",
    name: "meeting-kit",
    cause: "user",
    isBelt: true,
    before,
    after: explicitAfter,
    result: response({ status: "loaded", items: explicitItems }),
  });
  const explicitBatch = eventLog.events.splice(0);
  assert.equal(explicitBatch.length, 4);
  const fifthUse = await counter.recordCommandBatch(explicitBatch);
  assert.equal(fifthUse.counted, true);
  assert.equal(fifthUse.state.uses, 5);
  assert.equal(fifthUse.message, "ask-tool-belts");

  const reopened = openCommandReminderCount(file);
  assert.equal((await reopened.read()).uses, 5);
});
