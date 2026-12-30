import assert from "node:assert/strict";
import test from "node:test";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";

const EARLIER_SET = [
  { kind: "skill", id: "skill:earlier" },
  { kind: "tool", id: "tool:earlier" },
];
const NEW_SET = [
  { kind: "skill", id: "skill:new" },
  { kind: "tool", id: "tool:new" },
];

function controlledFile() {
  let content;
  let writes = 0;
  let failOnWrite = null;
  return {
    async read() {
      return content;
    },
    async replace(next) {
      writes++;
      if (writes === failOnWrite) {
        failOnWrite = null;
        throw new Error("disk full");
      }
      content = next;
    },
    failNextReplace() {
      failOnWrite = writes + 1;
    },
    failReplaceAfter(successfulWrites) {
      failOnWrite = writes + successfulWrites + 1;
    },
    snapshot() {
      return content;
    },
  };
}

function candidates(items) {
  return items.map((ref) => ({
    ref,
    item: {
      kind: "skill",
      name: ref.id,
      repo: "github.com/example/skills",
      path: `skills/${ref.id}`,
      commit: "a".repeat(40),
    },
  }));
}

function roundEvents(items) {
  const events = [];
  let round = 1;
  return {
    async record(input) {
      const event = {
        ...input,
        time: `2026-12-30T10:00:0${events.length}.000Z`,
        round,
      };
      events.push(event);
      if (event.type === "round-end") round++;
      return event;
    },
    list() {
      return [...events];
    },
    async addEligibleRounds() {
      for (const item of items) {
        await this.record({ type: "load", item, cause: "user" });
      }
      await this.record({ type: "round-end" });
      await this.record({ type: "round-end" });
    },
  };
}

function coordinator({ project, events, memory, present }) {
  return createRoundSaveCoordinator({
    project,
    events,
    memory,
    beltItems: () => [],
    candidates: () =>
      candidates(
        events
          .list()
          .filter((event) => event.type === "load")
          .map((event) => event.item),
      ),
    present,
  });
}

test("failed claim and opt-out writes recover without losing earlier decisions", async () => {
  const file = controlledFile();
  const memory = openSaveMemory(file);
  await memory.markAsked("/projects/asked", EARLIER_SET);
  await memory.optOut("/projects/off");
  const savedBeforeClaimFailure = file.snapshot();

  const claimEvents = roundEvents(NEW_SET);
  await claimEvents.addEligibleRounds();
  let claimPresentations = 0;
  const claimCoordinator = coordinator({
    project: "/projects/asked",
    events: claimEvents,
    memory,
    present() {
      claimPresentations++;
      return { choice: "not-now" };
    },
  });

  file.failNextReplace();
  await assert.rejects(claimCoordinator.check(), /disk full/);
  assert.equal(file.snapshot(), savedBeforeClaimFailure);
  assert.equal(claimPresentations, 0);
  const afterFailedClaim = openSaveMemory(file);
  assert.equal(
    (
      await afterFailedClaim.shouldAsk({
        project: "/projects/asked",
        events: claimEvents.list(),
        beltItems: [],
      })
    ).reason,
    "ask",
  );
  assert.equal(
    (
      await afterFailedClaim.shouldAsk({
        project: "/projects/off",
        events: claimEvents.list(),
        beltItems: [],
      })
    ).reason,
    "opted-out",
  );

  let retryPresentations = 0;
  const retryCoordinator = coordinator({
    project: "/projects/asked",
    events: claimEvents,
    memory: afterFailedClaim,
    present() {
      retryPresentations++;
      return { choice: "not-now" };
    },
  });
  assert.equal((await retryCoordinator.check()).status, "presented");
  assert.equal(retryPresentations, 1);
  const afterClaimRetry = openSaveMemory(file);
  const earlierEvents = roundEvents(EARLIER_SET);
  await earlierEvents.addEligibleRounds();
  assert.equal((await retryCoordinator.check()).reason, "already-asked");
  assert.equal(
    (
      await afterClaimRetry.shouldAsk({
        project: "/projects/asked",
        events: earlierEvents.list(),
        beltItems: [],
      })
    ).reason,
    "already-asked",
  );
  assert.equal(
    (
      await afterClaimRetry.shouldAsk({
        project: "/projects/off",
        events: claimEvents.list(),
        beltItems: [],
      })
    ).reason,
    "opted-out",
  );

  const optOutEvents = roundEvents(NEW_SET);
  await optOutEvents.addEligibleRounds();
  let optOutPresentations = 0;
  const optOutCoordinator = coordinator({
    project: "/projects/opt-out-retry",
    events: optOutEvents,
    memory: afterClaimRetry,
    present() {
      optOutPresentations++;
      return { choice: "never-in-project" };
    },
  });
  file.failReplaceAfter(1);
  await assert.rejects(optOutCoordinator.check(), /disk full/);
  assert.equal(optOutPresentations, 1);
  const afterFailedOptOut = openSaveMemory(file);
  assert.equal(
    (
      await afterFailedOptOut.shouldAsk({
        project: "/projects/opt-out-retry",
        events: optOutEvents.list(),
        beltItems: [],
      })
    ).reason,
    "already-asked",
  );

  await afterFailedOptOut.optOut("/projects/opt-out-retry");
  const afterOptOutRetry = openSaveMemory(file);
  assert.equal(
    (
      await afterOptOutRetry.shouldAsk({
        project: "/projects/opt-out-retry",
        events: optOutEvents.list(),
        beltItems: [],
      })
    ).reason,
    "opted-out",
  );
  assert.equal(optOutPresentations, 1);
  assert.equal(
    (
      await afterOptOutRetry.shouldAsk({
        project: "/projects/asked",
        events: claimEvents.list(),
        beltItems: [],
      })
    ).reason,
    "already-asked",
  );
  assert.equal(
    (
      await afterOptOutRetry.shouldAsk({
        project: "/projects/off",
        events: claimEvents.list(),
        beltItems: [],
      })
    ).reason,
    "opted-out",
  );
});
