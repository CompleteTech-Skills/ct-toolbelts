import assert from "node:assert/strict";
import test from "node:test";
import {
  createRoundSaveCoordinator,
  SAVE_QUESTION_NOT_DISPLAYED,
} from "../packages/core/src/round-save-coordinator.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";

function memoryFile() {
  let text;
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
    snapshot() {
      return text;
    },
  };
}

function setup({
  memory,
  candidates,
  present,
  beltItems = () => [],
  extraEvents = [],
}) {
  const events = [
    {
      type: "load",
      item: { kind: "skill", id: "skill:a" },
      cause: "user",
      round: 1,
    },
    {
      type: "load",
      item: { kind: "tool", id: "tool:b" },
      cause: "user",
      round: 1,
    },
    ...extraEvents,
    { type: "round-end", round: 1 },
    { type: "round-end", round: 2 },
  ];
  return createRoundSaveCoordinator({
    project: "project",
    events: {
      async record() {
        return null;
      },
      list: () => events,
    },
    memory,
    beltItems,
    candidates,
    present,
  });
}

const itemA = {
  ref: { kind: "skill", id: "skill:a" },
  item: {
    kind: "skill",
    name: "alpha",
    repo: "github.com/example/a",
    path: "skills/alpha",
    commit: "a".repeat(40),
  },
};
const itemB = {
  ref: { kind: "tool", id: "tool:b" },
  item: {
    kind: "tool",
    server: "tools",
    package: "npm:tools@1.0.0",
    tools: [{ name: "beta", fingerprint: `sha256:${"b".repeat(64)}` }],
  },
};
const itemC = {
  ref: { kind: "tool", id: "tool:c" },
  item: {
    kind: "tool",
    server: "tools",
    package: "npm:tools@1.0.0",
    tools: [{ name: "gamma", fingerprint: `sha256:${"c".repeat(64)}` }],
  },
};

test("retries the claimed question only after explicit pre-display failure", async () => {
  const disk = memoryFile();
  const base = openSaveMemory(disk);
  let claims = 0;
  const memory = {
    ...base,
    async claimAsk(...args) {
      claims++;
      return base.claimAsk(...args);
    },
  };
  const seen = [];
  const coordinator = setup({
    memory,
    candidates: () => [itemA, itemB],
    present(question) {
      seen.push(question);
      return seen.length === 1
        ? SAVE_QUESTION_NOT_DISPLAYED
        : { choice: "not-now" };
    },
  });

  assert.equal((await coordinator.check()).status, "not-displayed");
  assert.equal((await coordinator.check()).status, "presented");
  assert.equal(claims, 2);
  assert.equal(seen[0], seen[1]);
  assert.deepEqual(await coordinator.check(), {
    status: "skipped",
    reason: "already-asked",
  });
});

test("reclaims a pending question after its memory claim is reset", async () => {
  const disk = memoryFile();
  const base = openSaveMemory(disk);
  let claims = 0;
  const memory = {
    ...base,
    async claimAsk(...args) {
      claims++;
      return base.claimAsk(...args);
    },
  };
  let prompts = 0;
  const coordinator = setup({
    memory,
    candidates: () => [itemA, itemB],
    present() {
      prompts++;
      return prompts === 1
        ? SAVE_QUESTION_NOT_DISPLAYED
        : { choice: "not-now" };
    },
  });

  assert.equal((await coordinator.check()).status, "not-displayed");
  await disk.replace(undefined);
  assert.equal((await coordinator.check()).status, "presented");
  assert.deepEqual(await coordinator.check(), {
    status: "skipped",
    reason: "already-asked",
  });
  assert.equal(claims, 2);
  assert.equal(prompts, 2);
});

test("a changed eligible set does not retry the previous claimed question", async () => {
  const memory = openSaveMemory(memoryFile());
  let belt = [{ kind: "tool", id: "tool:c" }];
  const seen = [];
  const coordinator = setup({
    memory,
    candidates: () => [itemA, itemB, itemC],
    beltItems: () => belt,
    extraEvents: [{ type: "load", item: itemC.ref, cause: "user", round: 1 }],
    present(question) {
      seen.push(question);
      return SAVE_QUESTION_NOT_DISPLAYED;
    },
  });
  assert.equal((await coordinator.check()).status, "not-displayed");
  belt = [];
  assert.equal((await coordinator.check()).status, "not-displayed");
  assert.equal(seen.length, 2);
  assert.notEqual(seen[0], seen[1]);
  assert.deepEqual(
    seen[1].items.map(({ ref }) => ref.id),
    ["skill:a", "tool:b", "tool:c"],
  );
});

test("another coordinator cannot claim a question that is pending in this handle", async () => {
  const memory = openSaveMemory(memoryFile());
  const options = {
    memory,
    candidates: () => [itemA, itemB],
  };
  const first = setup({
    ...options,
    present: () => SAVE_QUESTION_NOT_DISPLAYED,
  });
  let secondPrompts = 0;
  const second = setup({
    ...options,
    present: () => {
      secondPrompts++;
    },
  });
  assert.equal((await first.check()).status, "not-displayed");
  assert.deepEqual(await second.check(), {
    status: "skipped",
    reason: "already-asked",
  });
  assert.equal(secondPrompts, 0);
});

test("normal dismissal stays silent on later checks", async () => {
  const coordinator = setup({
    memory: openSaveMemory(memoryFile()),
    candidates: () => [itemA, itemB],
    present: () => ({ choice: "not-now" }),
  });
  assert.equal((await coordinator.check()).status, "presented");
  assert.deepEqual(await coordinator.check(), {
    status: "skipped",
    reason: "already-asked",
  });
});

test("an arbitrary presenter error is not treated as a pre-display failure", async () => {
  let prompts = 0;
  const coordinator = setup({
    memory: openSaveMemory(memoryFile()),
    candidates: () => [itemA, itemB],
    present: () => {
      prompts++;
      throw new Error("presenter failed");
    },
  });
  await assert.rejects(coordinator.check(), /presenter failed/);
  assert.deepEqual(await coordinator.check(), {
    status: "skipped",
    reason: "already-asked",
  });
  assert.equal(prompts, 1);
});

test("opt-out blocks retry after a pre-display failure", async () => {
  const memory = openSaveMemory(memoryFile());
  let prompts = 0;
  const coordinator = setup({
    memory,
    candidates: () => [itemA, itemB],
    present: () => {
      prompts++;
      return SAVE_QUESTION_NOT_DISPLAYED;
    },
  });
  assert.equal((await coordinator.check()).status, "not-displayed");
  await memory.optOut("project");
  assert.deepEqual(await coordinator.check(), {
    status: "skipped",
    reason: "opted-out",
  });
  assert.equal(prompts, 1);
});

test("opt-out during retry preparation blocks presentation", async () => {
  const memory = openSaveMemory(memoryFile());
  let candidateCalls = 0;
  let prompts = 0;
  const coordinator = setup({
    memory,
    async candidates() {
      candidateCalls++;
      if (candidateCalls === 2) await memory.optOut("project");
      return [itemA, itemB];
    },
    present: () => {
      prompts++;
      return SAVE_QUESTION_NOT_DISPLAYED;
    },
  });

  assert.equal((await coordinator.check()).status, "not-displayed");
  assert.deepEqual(await coordinator.check(), {
    status: "skipped",
    reason: "opted-out",
  });
  assert.equal(prompts, 1);
});

test("an opt-out after retry recheck blocks presentation atomically", async () => {
  const base = openSaveMemory(memoryFile());
  let checks = 0;
  const memory = {
    ...base,
    async shouldAsk(...args) {
      checks++;
      const decision = await base.shouldAsk(...args);
      if (checks === 3) await base.optOut("project");
      return decision;
    },
  };
  let prompts = 0;
  const coordinator = setup({
    memory,
    candidates: () => [itemA, itemB],
    present: () => {
      prompts++;
      return SAVE_QUESTION_NOT_DISPLAYED;
    },
  });

  assert.equal((await coordinator.check()).status, "not-displayed");
  assert.deepEqual(await coordinator.check(), {
    status: "skipped",
    reason: "opted-out",
  });
  assert.equal(prompts, 1);
});

test("keeps a pending retry across a temporary memory read failure", async () => {
  const disk = memoryFile();
  const base = openSaveMemory({
    async read() {
      if (failReads) throw new Error("temporary read failure");
      return disk.read();
    },
    replace: (next) => disk.replace(next),
  });
  let failReads = false;
  let prompts = 0;
  const coordinator = setup({
    memory: base,
    candidates: () => [itemA, itemB],
    present() {
      prompts++;
      return prompts === 1
        ? SAVE_QUESTION_NOT_DISPLAYED
        : { choice: "not-now" };
    },
  });

  assert.equal((await coordinator.check()).status, "not-displayed");
  failReads = true;
  assert.deepEqual(await coordinator.check(), {
    status: "skipped",
    reason: "memory-unreadable",
  });
  failReads = false;
  assert.equal((await coordinator.check()).status, "presented");
  assert.equal(prompts, 2);
});

test("keeps a pending retry when claimAsk has a temporary read failure", async () => {
  const base = openSaveMemory(memoryFile());
  let claims = 0;
  const memory = {
    ...base,
    async claimAsk(...args) {
      claims++;
      if (claims === 2) {
        return { claimed: false, reason: "memory-unreadable" };
      }
      return base.claimAsk(...args);
    },
  };
  let prompts = 0;
  const coordinator = setup({
    memory,
    candidates: () => [itemA, itemB],
    present() {
      prompts++;
      return prompts === 1
        ? SAVE_QUESTION_NOT_DISPLAYED
        : { choice: "not-now" };
    },
  });

  assert.equal((await coordinator.check()).status, "not-displayed");
  assert.deepEqual(await coordinator.check(), {
    status: "skipped",
    reason: "memory-unreadable",
  });
  assert.equal((await coordinator.check()).status, "presented");
  assert.equal(claims, 3);
  assert.equal(prompts, 2);
});
