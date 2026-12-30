import assert from "node:assert/strict";
import test from "node:test";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";

const ASKED_ITEMS = [
  { kind: "skill", id: "skill:asked" },
  { kind: "tool", id: "tool:asked" },
];
const NEW_ITEMS = [
  { kind: "skill", id: "skill:new" },
  { kind: "tool", id: "tool:new" },
];

function createControllableFile() {
  let content;
  let readable = true;
  let replaceCount = 0;
  return {
    async read() {
      if (!readable) throw new Error("temporarily unavailable");
      return content;
    },
    async replace(next) {
      replaceCount++;
      content = next;
    },
    setReadable(value) {
      readable = value;
    },
    snapshot() {
      return content;
    },
    replaceCount() {
      return replaceCount;
    },
  };
}

function createEligibleEvents(items) {
  return {
    list() {
      return [
        ...items.map((item) => ({ type: "load", item, cause: "user" })),
        { type: "round-end" },
        { type: "round-end" },
      ];
    },
    async record() {
      throw new Error("record is unused in this test");
    },
  };
}

function createCandidates(items) {
  return items.map((ref) => ({
    ref,
    item: {
      kind: "skill",
      name: ref.id,
      repo: "github.com/example/skills",
      path: `skills/${ref.id.slice("skill:".length)}`,
      commit: "a".repeat(40),
    },
  }));
}

test("save question retries after memory recovers without losing project choices", async (t) => {
  const file = createControllableFile();
  const memory = openSaveMemory(file);
  await memory.markAsked("/projects/previously-asked", ASKED_ITEMS);
  await memory.optOut("/projects/opted-out");
  await memory.markAsked("/projects/other-choice", NEW_ITEMS);
  const bytesBeforeOutage = file.snapshot();
  const writesBeforeOutage = file.replaceCount();

  const cases = [
    {
      project: "/projects/previously-asked",
      items: ASKED_ITEMS,
      recoveredReason: "already-asked",
    },
    {
      project: "/projects/opted-out",
      items: NEW_ITEMS,
      recoveredReason: "opted-out",
    },
    {
      project: "/projects/eligible-new-set",
      items: NEW_ITEMS,
      recoveredReason: "already-asked",
      shouldPresent: true,
    },
  ];

  for (const scenario of cases) {
    await t.test(scenario.project, async () => {
      let presentCount = 0;
      file.setReadable(false);
      const coordinator = createRoundSaveCoordinator({
        project: scenario.project,
        events: createEligibleEvents(scenario.items),
        memory,
        beltItems: () => [],
        candidates: () => createCandidates(scenario.items),
        present() {
          presentCount++;
          return { choice: "not-now" };
        },
      });

      const unreadable = await coordinator.check();
      assert.deepEqual(unreadable, {
        status: "skipped",
        reason: "memory-unreadable",
      });
      assert.equal(presentCount, 0);
      assert.equal(file.snapshot(), bytesBeforeOutage);
      assert.equal(file.replaceCount(), writesBeforeOutage);

      file.setReadable(true);
      const recovered = await coordinator.check();
      if (scenario.shouldPresent) {
        assert.equal(recovered.status, "presented");
        assert.equal(presentCount, 1);
      } else {
        assert.deepEqual(recovered, {
          status: "skipped",
          reason: scenario.recoveredReason,
        });
        assert.equal(presentCount, 0);
      }

      const repeated = await coordinator.check();
      if (scenario.shouldPresent) {
        assert.deepEqual(repeated, {
          status: "skipped",
          reason: "already-asked",
        });
        assert.equal(presentCount, 1);
      }
    });
  }

  const reopened = openSaveMemory(file);
  const priorAsked = await reopened.shouldAsk({
    project: "/projects/previously-asked",
    events: createEligibleEvents(ASKED_ITEMS).list(),
    beltItems: [],
  });
  const optedOut = await reopened.shouldAsk({
    project: "/projects/opted-out",
    events: createEligibleEvents(NEW_ITEMS).list(),
    beltItems: [],
  });
  const otherChoice = await reopened.shouldAsk({
    project: "/projects/other-choice",
    events: createEligibleEvents(NEW_ITEMS).list(),
    beltItems: [],
  });
  const recoveredChoice = await reopened.shouldAsk({
    project: "/projects/eligible-new-set",
    events: createEligibleEvents(NEW_ITEMS).list(),
    beltItems: [],
  });
  assert.equal(priorAsked.reason, "already-asked");
  assert.equal(optedOut.reason, "opted-out");
  assert.equal(otherChoice.reason, "already-asked");
  assert.equal(recoveredChoice.reason, "already-asked");
});
