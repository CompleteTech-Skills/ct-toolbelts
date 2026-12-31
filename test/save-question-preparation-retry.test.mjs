import assert from "node:assert/strict";
import test from "node:test";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";

const COMMIT_A = "a".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;

const REF_SITE_CHECK = Object.freeze({ kind: "skill", id: "skill:site-check" });
const REF_LINK_AUDIT = Object.freeze({ kind: "skill", id: "skill:link-audit" });
const REF_CHECK_LINKS = Object.freeze({
  kind: "tool",
  id: "tool:check_links",
});
const REF_READ_META = Object.freeze({ kind: "tool", id: "tool:read_meta" });

const CANDIDATES = Object.freeze([
  {
    ref: REF_SITE_CHECK,
    item: {
      kind: "skill",
      name: "site-check",
      repo: "github.com/example/skills",
      path: "skills/site-check",
      commit: COMMIT_A,
    },
  },
  {
    ref: REF_LINK_AUDIT,
    item: {
      kind: "skill",
      name: "link-audit",
      repo: "github.com/example/skills",
      path: "skills/link-audit",
      commit: COMMIT_A,
    },
  },
  {
    ref: REF_CHECK_LINKS,
    item: {
      kind: "tool",
      server: "site-tools",
      package: "npm:@example/site-tools@1.2.3",
      tools: [{ name: "check_links", fingerprint: FP_1 }],
    },
  },
  {
    ref: REF_READ_META,
    item: {
      kind: "tool",
      server: "site-tools",
      package: "npm:@example/site-tools@1.2.3",
      tools: [{ name: "read_meta", fingerprint: FP_2 }],
    },
  },
]);

function createMemoryFile(initial) {
  let content = initial;
  let lock = Promise.resolve();
  return {
    async read() {
      return content;
    },
    async replace(text) {
      content = text;
    },
    async withLock(operation) {
      const previous = lock;
      let release;
      lock = new Promise((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await operation();
      } finally {
        release();
      }
    },
    snapshot() {
      return content;
    },
  };
}

function createEventStore() {
  const events = [];
  let round = 1;
  let seq = 0;
  return {
    async record(input) {
      seq += 1;
      const stored = Object.freeze({
        ...input,
        time: new Date(Date.UTC(2026, 11, 30, 12, 0, seq)).toISOString(),
        round,
      });
      events.push(stored);
      if (input.type === "round-end") round += 1;
      return stored;
    },
    list() {
      return Object.freeze([...events]);
    },
  };
}

async function seedTwoEligibleRounds(coordinator) {
  await coordinator.record({
    type: "load",
    item: REF_SITE_CHECK,
    cause: "user",
  });
  await coordinator.record({
    type: "use",
    item: REF_SITE_CHECK,
  });
  await coordinator.record({
    type: "load",
    item: REF_CHECK_LINKS,
    cause: "user",
  });
  await coordinator.record({ type: "round-end" });
  await coordinator.record({ type: "round-end" });
}

for (const failureKind of ["job", "takenNames"]) {
  test(`retries after ${failureKind} fails during save question preparation`, async (t) => {
    const memoryFile = createMemoryFile(undefined);
    const memory = openSaveMemory(memoryFile);
    const events = createEventStore();
    const presented = [];
    const answers = [];
    let failOnce = true;
    let currentTakenNames = [];
    const currentJob = "Check site links";

    const coordinator = createRoundSaveCoordinator({
      project: `/projects/retry-${failureKind}`,
      events,
      memory,
      beltItems: () => [],
      candidates: () => CANDIDATES,
      takenNames() {
        if (failureKind === "takenNames" && failOnce) {
          failOnce = false;
          throw new Error("taken names unavailable");
        }
        return currentTakenNames;
      },
      job() {
        if (failureKind === "job" && failOnce) {
          failOnce = false;
          throw new Error("job description unavailable");
        }
        return currentJob;
      },
      present(question, eligibleItems) {
        presented.push({ question, eligibleItems });
        return { choice: "not-now" };
      },
      onAnswer(question, answer) {
        answers.push({ question, answer });
      },
    });

    await t.test("first attempt fails and displays nothing", async () => {
      const expectedError =
        failureKind === "job"
          ? /job description unavailable/
          : /taken names unavailable/;
      await assert.rejects(
        () => seedTwoEligibleRounds(coordinator),
        expectedError,
      );
      assert.equal(presented.length, 0);
      assert.equal(answers.length, 0);
    });

    await t.test(
      "retry uses the current candidate set and an available name without repeating",
      async () => {
        await coordinator.record({
          type: "load",
          item: REF_LINK_AUDIT,
          cause: "user",
        });
        currentTakenNames = ["check-site-links"];

        const retryOutcome = await coordinator.check();
        assert.deepEqual(retryOutcome, {
          status: "presented",
          items: [REF_LINK_AUDIT, REF_SITE_CHECK, REF_CHECK_LINKS],
          optedOut: false,
        });
        assert.equal(presented.length, 1);
        assert.equal(answers.length, 1);
        assert.deepEqual(answers[0].answer, { choice: "not-now" });

        const { question, eligibleItems } = presented[0];
        assert.equal(question.suggestedName, "check-site-links-2");
        assert.deepEqual(eligibleItems, [
          REF_LINK_AUDIT,
          REF_SITE_CHECK,
          REF_CHECK_LINKS,
        ]);
        assert.deepEqual(
          question.items.map((item) => ({
            ref: item.ref,
            checked: item.checked,
          })),
          [
            { ref: REF_LINK_AUDIT, checked: false },
            { ref: REF_SITE_CHECK, checked: true },
            { ref: REF_CHECK_LINKS, checked: false },
          ],
        );

        const repeatOutcome = await coordinator.check();
        assert.deepEqual(repeatOutcome, {
          status: "skipped",
          reason: "already-asked",
        });
        assert.equal(presented.length, 1);
      },
    );

    await t.test(
      "returning to the original unpresented set shows it was never marked asked",
      {
        todo: "Blocked by packages/core/src/round-save-coordinator.ts calling claimAsk/markAsked before takenNames() and job()",
      },
      async () => {
        await coordinator.record({ type: "unload", item: REF_LINK_AUDIT });
        const reopened = openSaveMemory(memoryFile);
        const decision = await reopened.shouldAsk({
          project: `/projects/retry-${failureKind}`,
          events: events.list(),
          beltItems: [],
        });
        assert.deepEqual(decision, {
          ask: true,
          reason: "ask",
          items: [REF_SITE_CHECK, REF_CHECK_LINKS],
        });

        const returnOutcome = await coordinator.check();
        assert.deepEqual(returnOutcome, {
          status: "presented",
          items: [REF_SITE_CHECK, REF_CHECK_LINKS],
          optedOut: false,
        });
        assert.equal(presented.length, 2);
      },
    );
  });
}

test("intervening opt-out suppresses retry while an unaffected project still prompts", async () => {
  const memoryFile = createMemoryFile(undefined);
  const memory = openSaveMemory(memoryFile);
  const optOutEvents = createEventStore();
  const unaffectedEvents = createEventStore();
  const optOutPresented = [];
  const unaffectedPresented = [];
  let failJob = true;

  const optOutCoordinator = createRoundSaveCoordinator({
    project: "/projects/opt-out",
    events: optOutEvents,
    memory,
    beltItems: () => [],
    candidates: () => CANDIDATES,
    job() {
      if (failJob) {
        failJob = false;
        throw new Error("job description unavailable");
      }
      return "Audit project skills";
    },
    takenNames: () => [],
    present(question, eligibleItems) {
      optOutPresented.push({ question, eligibleItems });
      return { choice: "not-now" };
    },
  });

  await assert.rejects(
    () => seedTwoEligibleRounds(optOutCoordinator),
    /job description unavailable/,
  );
  assert.equal(optOutPresented.length, 0);

  // Intervening project opt-out before retry.
  await memory.optOut("/projects/opt-out");
  await optOutCoordinator.record({
    type: "load",
    item: REF_LINK_AUDIT,
    cause: "user",
  });
  const afterOptOut = await optOutCoordinator.check();
  assert.deepEqual(afterOptOut, { status: "skipped", reason: "opted-out" });
  assert.equal(optOutPresented.length, 0);

  // Unaffected project sharing the same save memory still prompts normally.
  const unaffectedCoordinator = createRoundSaveCoordinator({
    project: "/projects/unaffected",
    events: unaffectedEvents,
    memory,
    beltItems: () => [],
    candidates: () => CANDIDATES,
    job: () => "Check site links",
    takenNames: () => ["check-site-links"],
    present(question, eligibleItems) {
      unaffectedPresented.push({ question, eligibleItems });
      return { choice: "not-now" };
    },
  });

  await seedTwoEligibleRounds(unaffectedCoordinator);
  assert.equal(unaffectedPresented.length, 1);
  assert.equal(
    unaffectedPresented[0].question.suggestedName,
    "check-site-links-2",
  );
  assert.deepEqual(unaffectedPresented[0].eligibleItems, [
    REF_SITE_CHECK,
    REF_CHECK_LINKS,
  ]);

  const unaffectedRepeat = await unaffectedCoordinator.check();
  assert.deepEqual(unaffectedRepeat, {
    status: "skipped",
    reason: "already-asked",
  });
  assert.equal(unaffectedPresented.length, 1);

  // Adding another item in the opted-out project remains silent.
  await optOutCoordinator.record({
    type: "load",
    item: REF_READ_META,
    cause: "user",
  });
  assert.deepEqual(await optOutCoordinator.check(), {
    status: "skipped",
    reason: "opted-out",
  });
  assert.equal(optOutPresented.length, 0);
});
