import assert from "node:assert/strict";
import test from "node:test";
import { subscribeRoundSave } from "../packages/adapters/src/round-save-subscription.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";

function createMemoryFile() {
  let content;
  let lock = Promise.resolve();
  return {
    async read() {
      return content;
    },
    async replace(next) {
      content = next;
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

function createAdapter() {
  const listeners = new Set();
  return {
    adapter: {
      rounds: {
        supported: true,
        use(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    },
    emit(sessionId) {
      for (const listener of [...listeners]) listener({ sessionId });
    },
  };
}

function createEventLog() {
  const events = [];
  const waiters = [];
  return {
    async record(event) {
      const round =
        events.filter((entry) => entry.type === "round-end").length + 1;
      const recorded = { ...event, round, time: "2026-12-31T00:00:00.000Z" };
      events.push(recorded);
      for (let index = waiters.length - 1; index >= 0; index--) {
        if (events.length >= waiters[index].length) {
          waiters.splice(index, 1)[0].resolve();
        }
      }
      return recorded;
    },
    list() {
      return events;
    },
    waitForLength(length) {
      if (events.length >= length) return Promise.resolve();
      return new Promise((resolve) => waiters.push({ length, resolve }));
    },
  };
}

function item(kind, id, name) {
  return {
    ref: { kind, id },
    item:
      kind === "skill"
        ? {
            kind,
            name,
            repo: "github.com/example/skills",
            path: `skills/${name}`,
            commit: "a".repeat(40),
          }
        : {
            kind,
            server: "example-tools",
            package: "npm:@example/tools@1.0.0",
            tools: [{ name, fingerprint: `sha256:${"1".repeat(64)}` }],
          },
  };
}

async function makeSession({
  adapter,
  memory,
  sessionId,
  project,
  items,
  answer,
}) {
  const events = createEventLog();
  const presented = [];
  const subscription = subscribeRoundSave({
    adapter: adapter.adapter,
    sessionId,
    project,
    events,
    memory,
    beltItems: () => [],
    candidates: () => items,
    present(question, eligibleItems) {
      presented.push({ question, eligibleItems });
      return answer;
    },
  });
  async function completeRound() {
    const nextLength = events.list().length + 1;
    const recorded = events.waitForLength(nextLength);
    adapter.emit(sessionId);
    await recorded;
    await subscription.coordinator.check();
  }
  async function load(candidate) {
    await subscription.coordinator.record({
      type: "load",
      item: candidate.ref,
      cause: "user",
    });
  }
  return { events, presented, subscription, completeRound, load };
}

test("independent round subscriptions hand off unfinished sessions through shared save memory", async () => {
  const adapter = createAdapter();
  const memory = openSaveMemory(createMemoryFile());
  const alpha = item("skill", "skill:alpha", "alpha");
  const beta = item("tool", "tool:beta", "beta");
  const gamma = item("skill", "skill:gamma", "gamma");
  const delta = item("tool", "tool:delta", "delta");

  const first = await makeSession({
    adapter,
    memory,
    sessionId: "session-first",
    project: "/project/shared",
    items: [alpha, beta],
    answer: { choice: "not-now" },
  });
  const second = await makeSession({
    adapter,
    memory,
    sessionId: "session-second",
    project: "/project/shared",
    items: [gamma, delta],
    answer: { choice: "not-now" },
  });

  await first.load(alpha);
  await first.load(beta);
  await first.completeRound();
  assert.equal(
    first.presented.length,
    0,
    "one completed response is too early",
  );

  const optedOut = await makeSession({
    adapter,
    memory,
    sessionId: "session-opt-out",
    project: "/project/opt-out",
    items: [alpha, beta],
    answer: { choice: "never-in-project" },
  });
  await optedOut.load(alpha);
  await optedOut.load(beta);
  await optedOut.completeRound();
  await optedOut.completeRound();
  assert.equal(optedOut.presented.length, 1);
  assert.equal(optedOut.presented[0].eligibleItems.length, 2);

  const afterOptOut = await makeSession({
    adapter,
    memory,
    sessionId: "session-after-opt-out",
    project: "/project/opt-out",
    items: [gamma, delta],
    answer: { choice: "not-now" },
  });
  await afterOptOut.load(gamma);
  await afterOptOut.load(delta);
  await afterOptOut.completeRound();
  await afterOptOut.completeRound();
  assert.equal(
    afterOptOut.presented.length,
    0,
    "a later item set in the opted-out project does not prompt",
  );

  await second.load(gamma);
  await second.load(delta);
  await second.completeRound();
  assert.equal(second.presented.length, 0);
  assert.equal(
    first.events.list().filter((event) => event.type === "round-end").length,
    1,
  );
  await second.completeRound();
  assert.equal(second.presented.length, 1);
  assert.deepEqual(second.presented[0].eligibleItems, [gamma.ref, delta.ref]);
  assert.deepEqual(
    second.presented[0].question.items.map(({ ref }) => ref),
    [gamma.ref, delta.ref],
    "the second session uses only its individually loaded candidates",
  );
  assert.equal(
    first.presented.length,
    0,
    "the second session cannot finish the first session's request",
  );

  await first.completeRound();
  assert.equal(first.presented.length, 1);
  assert.deepEqual(first.presented[0].eligibleItems, [alpha.ref, beta.ref]);
  assert.deepEqual(
    first.presented[0].question.items.map(({ ref }) => ref),
    [alpha.ref, beta.ref],
    "the resumed session uses only its own candidate set",
  );

  const reversed = await makeSession({
    adapter,
    memory,
    sessionId: "session-reversed",
    project: "/project/shared",
    items: [beta, alpha],
    answer: { choice: "not-now" },
  });
  await reversed.load(beta);
  await reversed.load(alpha);
  await reversed.completeRound();
  await reversed.completeRound();
  assert.equal(
    reversed.presented.length,
    0,
    "the same set in reverse order is already remembered",
  );

  await Promise.all([
    first.subscription.dispose(),
    second.subscription.dispose(),
    optedOut.subscription.dispose(),
    afterOptOut.subscription.dispose(),
    reversed.subscription.dispose(),
  ]);
});
