import assert from "node:assert/strict";
import test from "node:test";
import { subscribeRoundEvents } from "../packages/adapters/src/round-event-subscription.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import { answerSaveQuestion } from "../packages/core/src/save-question.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";

const COMMIT_A = "a".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;

const skillAlpha = {
  kind: "skill",
  name: "site-check",
  repo: "github.com/example/skills",
  path: "skills/site-check",
  commit: COMMIT_A,
};

const skillBeta = {
  kind: "skill",
  name: "link-audit",
  repo: "github.com/example/skills",
  path: "skills/link-audit",
  commit: COMMIT_A,
};

const toolOne = {
  kind: "tool",
  server: "site-tools",
  package: "npm:@example/site-tools@1.2.3",
  tools: [{ name: "check_links", fingerprint: FP_1 }],
};

const toolTwo = {
  kind: "tool",
  server: "site-tools",
  package: "npm:@example/site-tools@1.2.3",
  tools: [{ name: "read_meta", fingerprint: FP_2 }],
};

function createMemoryFile(initial) {
  let content = initial;
  return {
    async read() {
      return content;
    },
    async replace(text) {
      content = text;
    },
    snapshot() {
      return content;
    },
  };
}

function createFakeEventStore(options = {}) {
  const events = [];
  let round = 1;
  let seq = 0;
  return {
    async record(input) {
      if (options.beforeRecord) {
        await options.beforeRecord(input);
      }
      seq++;
      const time = new Date(Date.UTC(2026, 11, 30, 10, 0, seq)).toISOString();
      const stored = Object.freeze({ ...input, time, round });
      events.push(stored);
      if (input.type === "round-end") round++;
      return stored;
    },
    list() {
      if (options.onList) options.onList();
      return Object.freeze([...events]);
    },
  };
}

function createSyntheticAdapter() {
  const listeners = new Set();
  return {
    rounds: {
      supported: true,
      use(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    emitRoundEnd(sessionId) {
      for (const listener of [...listeners]) {
        listener({ sessionId });
      }
    },
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("silent after one round, one offer after two, no repeat for the same set", async () => {
  const memoryFile = createMemoryFile(undefined);
  const memory = openSaveMemory(memoryFile);
  const events = createFakeEventStore();
  const adapter = createSyntheticAdapter();
  const presented = [];
  const candidates = [
    { ref: { kind: "skill", id: "skill:alpha" }, item: skillAlpha },
    { ref: { kind: "tool", id: "tool:check_links" }, item: toolOne },
  ];

  const coordinator = createRoundSaveCoordinator({
    project: "/projects/alpha",
    events,
    memory,
    beltItems: () => [],
    candidates: () => candidates,
    job: () => "Check site links",
    present(question, items) {
      presented.push({ question, items });
      return { choice: "not-now" };
    },
  });

  const sub = subscribeRoundEvents({
    adapter,
    sessionId: "sess-1",
    events: coordinator,
  });
  assert.equal(sub.subscribed, true);

  await coordinator.record({
    type: "load",
    item: { kind: "skill", id: "skill:alpha" },
    cause: "user",
  });
  await coordinator.record({
    type: "use",
    item: { kind: "skill", id: "skill:alpha" },
  });
  await coordinator.record({
    type: "load",
    item: { kind: "tool", id: "tool:check_links" },
    cause: "user",
  });

  // Round 1: silent
  adapter.emitRoundEnd("sess-1");
  // Round 2: offers once
  adapter.emitRoundEnd("sess-1");
  // Round 3: no repeat for same set
  adapter.emitRoundEnd("sess-1");
  await sub.dispose();

  assert.equal(presented.length, 1);
  assert.equal(presented[0].question.suggestedName, "check-site-links");
  assert.deepEqual(
    presented[0].question.items.map((item) => ({
      ref: item.ref,
      checked: item.checked,
    })),
    [
      { ref: { kind: "skill", id: "skill:alpha" }, checked: true },
      { ref: { kind: "tool", id: "tool:check_links" }, checked: false },
    ],
  );
  assert.deepEqual(presented[0].items, [
    { kind: "skill", id: "skill:alpha" },
    { kind: "tool", id: "tool:check_links" },
  ]);

  // Reopening memory remembers the asked set.
  const reopened = openSaveMemory(memoryFile);
  const again = await reopened.shouldAsk({
    project: "/projects/alpha",
    events: events.list(),
    beltItems: [],
  });
  assert.equal(again.ask, false);
  assert.equal(again.reason, "already-asked");
});

test("excludes automatic reloads and current belt membership", async () => {
  const memory = openSaveMemory(createMemoryFile(undefined));
  const events = createFakeEventStore();
  const adapter = createSyntheticAdapter();
  let currentBeltItems = [];
  const presented = [];

  const coordinator = createRoundSaveCoordinator({
    project: "/projects/alpha",
    events,
    memory,
    beltItems: () => currentBeltItems,
    candidates: () => [
      { ref: { kind: "skill", id: "skill:alpha" }, item: skillAlpha },
      { ref: { kind: "skill", id: "skill:beta" }, item: skillBeta },
      { ref: { kind: "tool", id: "tool:check_links" }, item: toolOne },
    ],
    present(question, items) {
      presented.push({ question, items });
      return undefined;
    },
  });

  const sub = subscribeRoundEvents({
    adapter,
    sessionId: "sess-auto",
    events: coordinator,
  });

  // One user-loaded item + one automatic reload = only one eligible item.
  await coordinator.record({
    type: "load",
    item: { kind: "skill", id: "skill:alpha" },
    cause: "user",
  });
  await coordinator.record({
    type: "load",
    item: { kind: "skill", id: "skill:beta" },
    cause: "automatic",
  });
  adapter.emitRoundEnd("sess-auto");
  adapter.emitRoundEnd("sess-auto");

  // Wait for both queued round writes before checking.
  await sub.dispose();
  assert.equal(presented.length, 0);

  // Add a second user-loaded item that is already in the current belt.
  await coordinator.record({
    type: "load",
    item: { kind: "tool", id: "tool:check_links" },
    cause: "user",
  });
  currentBeltItems = [{ kind: "tool", id: "tool:check_links" }];
  const withBelt = await coordinator.check();
  assert.deepEqual(withBelt, { status: "skipped", reason: "too-few" });
  assert.equal(presented.length, 0);

  // Removing it from belt membership allows the offer (still excluding automatic load).
  currentBeltItems = [];
  const withoutBelt = await coordinator.check();
  assert.equal(withoutBelt.status, "presented");
  assert.equal(presented.length, 1);
  assert.deepEqual(presented[0].items, [
    { kind: "skill", id: "skill:alpha" },
    { kind: "tool", id: "tool:check_links" },
  ]);
});

test("project opt-out is forwarded to memory and isolated per project", async () => {
  const memoryFile = createMemoryFile(undefined);
  const memory = openSaveMemory(memoryFile);
  const candidates = [
    { ref: { kind: "skill", id: "skill:alpha" }, item: skillAlpha },
    { ref: { kind: "tool", id: "tool:check_links" }, item: toolOne },
    { ref: { kind: "tool", id: "tool:read_meta" }, item: toolTwo },
  ];

  const eventsAlpha = createFakeEventStore();
  const adapterAlpha = createSyntheticAdapter();
  const presentedAlpha = [];
  const coordAlpha = createRoundSaveCoordinator({
    project: "/projects/alpha",
    events: eventsAlpha,
    memory,
    beltItems: () => [],
    candidates: () => candidates,
    present(question) {
      presentedAlpha.push(question);
      return { choice: "never-in-project" };
    },
  });

  const subAlpha = subscribeRoundEvents({
    adapter: adapterAlpha,
    sessionId: "sess-a",
    events: coordAlpha,
  });

  await coordAlpha.record({
    type: "load",
    item: { kind: "skill", id: "skill:alpha" },
    cause: "user",
  });
  await coordAlpha.record({
    type: "load",
    item: { kind: "tool", id: "tool:check_links" },
    cause: "user",
  });
  adapterAlpha.emitRoundEnd("sess-a");
  adapterAlpha.emitRoundEnd("sess-a");
  await subAlpha.dispose();
  assert.equal(presentedAlpha.length, 1);

  // Adding a new item in opted-out project alpha must stay silent.
  await coordAlpha.record({
    type: "load",
    item: { kind: "tool", id: "tool:read_meta" },
    cause: "user",
  });
  const alphaLater = await coordAlpha.check();
  assert.deepEqual(alphaLater, { status: "skipped", reason: "opted-out" });
  assert.equal(presentedAlpha.length, 1);

  // Project beta is unaffected and receives its offer.
  const eventsBeta = createFakeEventStore();
  const adapterBeta = createSyntheticAdapter();
  const presentedBeta = [];
  const coordBeta = createRoundSaveCoordinator({
    project: "/projects/beta",
    events: eventsBeta,
    memory,
    beltItems: () => [],
    candidates: () => candidates,
    present(question) {
      presentedBeta.push(question);
      return { choice: "not-now" };
    },
  });

  const subBeta = subscribeRoundEvents({
    adapter: adapterBeta,
    sessionId: "sess-b",
    events: coordBeta,
  });

  await coordBeta.record({
    type: "load",
    item: { kind: "skill", id: "skill:alpha" },
    cause: "user",
  });
  await coordBeta.record({
    type: "load",
    item: { kind: "tool", id: "tool:check_links" },
    cause: "user",
  });
  adapterBeta.emitRoundEnd("sess-b");
  adapterBeta.emitRoundEnd("sess-b");
  await subBeta.dispose();
  assert.equal(presentedBeta.length, 1);
});

test("reads events only after round write completes and skips when write fails", async () => {
  const order = [];
  let shouldFail = true;
  const events = createFakeEventStore({
    async beforeRecord(input) {
      if (input.type === "round-end") {
        order.push("record-start");
        await Promise.resolve();
        if (shouldFail) {
          order.push("record-fail");
          throw new Error("disk full");
        }
        order.push("record-done");
      }
    },
    onList() {
      order.push("list");
    },
  });

  const memory = openSaveMemory(createMemoryFile(undefined));
  let presentCount = 0;
  const coordinator = createRoundSaveCoordinator({
    project: "/projects/alpha",
    events,
    memory,
    beltItems: () => [],
    candidates: () => [
      { ref: { kind: "skill", id: "skill:alpha" }, item: skillAlpha },
      { ref: { kind: "tool", id: "tool:check_links" }, item: toolOne },
    ],
    present() {
      presentCount++;
      return { choice: "not-now" };
    },
  });

  await coordinator.record({
    type: "load",
    item: { kind: "skill", id: "skill:alpha" },
    cause: "user",
  });
  await coordinator.record({
    type: "load",
    item: { kind: "tool", id: "tool:check_links" },
    cause: "user",
  });

  await assert.rejects(
    () => coordinator.record({ type: "round-end" }),
    /disk full/,
  );
  assert.deepEqual(order, ["record-start", "record-fail"]);
  assert.equal(presentCount, 0);

  order.length = 0;
  shouldFail = false;
  await coordinator.record({ type: "round-end" });
  assert.deepEqual(order, ["record-start", "record-done", "list"]);
  assert.equal(presentCount, 0);
});

test("prevents concurrent duplicate prompts and marks asked when presented", async () => {
  const memoryFile = createMemoryFile(undefined);
  const memory = openSaveMemory(memoryFile);
  const events = createFakeEventStore();
  const gate = deferred();
  const started = deferred();
  let presentCount = 0;

  const coordinator = createRoundSaveCoordinator({
    project: "/projects/alpha",
    events,
    memory,
    beltItems: () => [],
    candidates: () => [
      { ref: { kind: "skill", id: "skill:alpha" }, item: skillAlpha },
      { ref: { kind: "tool", id: "tool:check_links" }, item: toolOne },
    ],
    async present() {
      presentCount++;
      started.resolve();
      return gate.promise;
    },
  });

  await coordinator.record({
    type: "load",
    item: { kind: "skill", id: "skill:alpha" },
    cause: "user",
  });
  await coordinator.record({
    type: "load",
    item: { kind: "tool", id: "tool:check_links" },
    cause: "user",
  });
  await coordinator.record({ type: "round-end" });

  const first = coordinator.record({ type: "round-end" });
  await started.promise;

  // Marked as asked immediately when presented, before the user answers.
  const stored = JSON.parse(memoryFile.snapshot());
  const projectEntries = Object.values(stored.projects);
  assert.equal(projectEntries.length, 1);
  assert.equal(projectEntries[0].asked.length, 1);
  assert.equal(projectEntries[0].optedOut, false);

  const second = coordinator.record({ type: "round-end" });
  assert.equal(presentCount, 1);

  gate.resolve(undefined);
  await Promise.all([first, second]);
  assert.equal(presentCount, 1);

  // An undefined response never infers opt-out or save.
  const afterReload = JSON.parse(memoryFile.snapshot());
  assert.equal(Object.values(afterReload.projects)[0].optedOut, false);
});

test("skips when fewer than two eligible items match candidates and delegates belt writes to onAnswer", async () => {
  const memory = openSaveMemory(createMemoryFile(undefined));
  const events = createFakeEventStore();
  let available = [
    { ref: { kind: "skill", id: "skill:alpha" }, item: skillAlpha },
  ];
  const savedTexts = [];

  const coordinator = createRoundSaveCoordinator({
    project: "/projects/alpha",
    events,
    memory,
    beltItems: () => [],
    candidates: () => available,
    present(question) {
      return {
        choice: "save",
        name: "saved-web-belt",
        selected: question.items.map((item) => item.ref),
      };
    },
    async onAnswer(question, answer) {
      const result = await answerSaveQuestion(
        question,
        answer,
        async (text, origin) => {
          savedTexts.push({ text, origin });
          const parsed = readBelt(text, "local");
          assert.equal(parsed.ok, true);
          return {
            status: "stored",
            entry: {
              id: "c".repeat(64),
              origin,
              storedAt: "2026-12-30T10:00:00.000Z",
              name: parsed.belt.name,
              version: parsed.belt.version,
              text,
            },
          };
        },
      );
      assert.equal(result.status, "saved");
    },
  });

  await coordinator.record({
    type: "load",
    item: { kind: "skill", id: "skill:alpha" },
    cause: "user",
  });
  await coordinator.record({
    type: "load",
    item: { kind: "tool", id: "tool:check_links" },
    cause: "user",
  });
  await coordinator.record({ type: "round-end" });
  await coordinator.record({ type: "round-end" });

  // Only one candidate matched, so nothing was presented or marked asked.
  assert.equal(savedTexts.length, 0);

  available = [
    { ref: { kind: "skill", id: "skill:alpha" }, item: skillAlpha },
    { ref: { kind: "tool", id: "tool:check_links" }, item: toolOne },
  ];
  const outcome = await coordinator.check();
  assert.equal(outcome.status, "presented");
  assert.equal(savedTexts.length, 1);
  assert.equal(savedTexts[0].origin, "saved");
});

test("rejects empty project names and never infers opt-out from unexpected answers", async () => {
  const memory = openSaveMemory(createMemoryFile(undefined));
  const events = createFakeEventStore();
  assert.throws(
    () =>
      createRoundSaveCoordinator({
        project: "   ",
        events,
        memory,
        beltItems: () => [],
        candidates: () => [],
        present: () => undefined,
      }),
    TypeError,
  );

  for (const response of [undefined, null, true, "never-in-project", {}]) {
    const file = createMemoryFile(undefined);
    const localMemory = openSaveMemory(file);
    const localEvents = createFakeEventStore();
    const coord = createRoundSaveCoordinator({
      project: "/projects/gamma",
      events: localEvents,
      memory: localMemory,
      beltItems: () => [],
      candidates: () => [
        { ref: { kind: "skill", id: "skill:alpha" }, item: skillAlpha },
        { ref: { kind: "tool", id: "tool:check_links" }, item: toolOne },
      ],
      present: () => response,
    });
    await coord.record({
      type: "load",
      item: { kind: "skill", id: "skill:alpha" },
      cause: "user",
    });
    await coord.record({
      type: "load",
      item: { kind: "tool", id: "tool:check_links" },
      cause: "user",
    });
    await coord.record({ type: "round-end" });
    await coord.record({ type: "round-end" });
    const parsed = JSON.parse(file.snapshot());
    assert.equal(Object.values(parsed.projects)[0].optedOut, false);
  }
});
