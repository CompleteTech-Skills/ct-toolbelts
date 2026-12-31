import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import {
  openSaveMemory,
  setKey,
} from "../packages/core/src/save-question-timing.ts";

const INVALID_ID_CHARS = /[\s\u0000-\u001f\u007f-\u009f]/u;

function assertValidItemRef(ref) {
  assert.ok(ref.kind === "skill" || ref.kind === "tool");
  assert.equal(typeof ref.id, "string");
  assert.ok(ref.id.length > 0 && ref.id.length <= 300);
  assert.equal(INVALID_ID_CHARS.test(ref.id), false);
}

function createDiskCacheFile(filePath) {
  let lock = Promise.resolve();
  return {
    async read() {
      try {
        return await readFile(filePath, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return undefined;
        throw error;
      }
    },
    async replace(text) {
      await mkdir(dirname(filePath), { recursive: true });
      await writeFile(filePath, text, "utf8");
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
  };
}

function createEventStore() {
  const events = [];
  let round = 1;
  let sequence = 0;
  return {
    async record(input) {
      if ("item" in input) {
        assertValidItemRef(input.item);
      }
      sequence += 1;
      const stored = Object.freeze({
        ...input,
        time: new Date(Date.UTC(2026, 11, 31, 12, 0, sequence)).toISOString(),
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

function makeSkillCandidate(ref, name, repo = "github.com/example/skills") {
  assertValidItemRef(ref);
  return {
    ref,
    item: {
      kind: "skill",
      name,
      repo,
      path: `skills/${name.replaceAll("/", "-")}`,
      commit: "a".repeat(40),
    },
  };
}

function makeToolCandidate(ref, server, toolName) {
  assertValidItemRef(ref);
  return {
    ref,
    item: {
      kind: "tool",
      server,
      package: `npm:@example/${server}@1.0.0`,
      tools: [{ name: toolName, fingerprint: `sha256:${"b".repeat(64)}` }],
    },
  };
}

function refKey(ref) {
  return `${ref.kind}\0${ref.id}`;
}

function keyList(items) {
  return items.map((item) => refKey(item)).sort();
}

function sortedPairs(items) {
  // Valid IDs exclude NUL, so the sorted reference keys split unambiguously.
  return keyList(items).map((key) => key.split("\0"));
}

function joinedIds(items, separator) {
  return sortedPairs(items)
    .map(([, id]) => id)
    .join(separator);
}

function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

function createRun({
  project,
  memory,
  candidates,
  beltItems = () => [],
  answer = { choice: "not-now" },
}) {
  const events = createEventStore();
  const presented = [];
  const coordinator = createRoundSaveCoordinator({
    project,
    events,
    memory,
    beltItems,
    candidates:
      typeof candidates === "function" ? candidates : () => candidates,
    present(question, eligibleItems) {
      presented.push({
        question,
        items: eligibleItems.map((item) => ({ ...item })),
      });
      return answer;
    },
  });
  return { coordinator, events, presented };
}

async function load(coordinator, item, cause = "user") {
  await coordinator.record({ type: "load", item, cause });
}

async function unload(coordinator, item) {
  await coordinator.record({ type: "unload", item });
}

async function completeTwoRounds(coordinator) {
  await coordinator.record({ type: "round-end" });
  await coordinator.record({ type: "round-end" });
}

async function withTempMemory(run) {
  const raw = await mkdtemp(join(tmpdir(), "save-set-id-boundaries-"));
  const root = await realpath(raw);
  try {
    await run(join(root, "save-memory.json"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("distinct sets with overlapping flattened text and reversed replay ask once each across reopened store", async () => {
  // Both collisions must survive sorting by kind and ID.
  const setA = [
    { kind: "skill", id: "ops:lint,a|b" },
    { kind: "tool", id: "check;v1" },
  ];
  const setB = [
    { kind: "skill", id: "ops:lint" },
    { kind: "tool", id: "a|b,check;v1" },
  ];
  assert.equal(joinedIds(setA, ","), joinedIds(setB, ","));

  const setC = [
    { kind: "skill", id: "a" },
    { kind: "skill", id: "bc" },
  ];
  const setD = [
    { kind: "skill", id: "c" },
    { kind: "skill", id: "ab" },
  ];
  assert.equal(joinedIds(setC, ""), "abc");
  assert.equal(joinedIds(setD, ""), "abc");

  assert.equal(setKey(setA), setKey([...setA].reverse()));
  assert.notEqual(setKey(setA), setKey(setB));
  assert.notEqual(setKey(setC), setKey(setD));

  const candidates = [
    makeSkillCandidate(setA[0], "ops-lint-ab"),
    makeToolCandidate(setA[1], "ops-tools", "check-v1"),
    makeSkillCandidate(setB[0], "ops-lint"),
    makeToolCandidate(setB[1], "ops-tools", "ab-check-v1"),
    makeSkillCandidate(setC[0], "a"),
    makeSkillCandidate(setC[1], "bc"),
    makeSkillCandidate(setD[0], "c"),
    makeSkillCandidate(setD[1], "ab"),
  ];

  await withTempMemory(async (memoryPath) => {
    const project = "project-collision-boundaries";

    // Round 1 completes with setA -> too-early, no presentation.
    const first = createRun({
      project,
      memory: openSaveMemory(createDiskCacheFile(memoryPath)),
      candidates,
    });
    await load(first.coordinator, setA[0]);
    await load(first.coordinator, setA[1]);
    await first.coordinator.record({ type: "round-end" });
    assert.equal(first.presented.length, 0);

    const earlyDecision = await openSaveMemory(
      createDiskCacheFile(memoryPath),
    ).shouldAsk({
      project,
      events: first.events.list(),
      beltItems: [],
    });
    assert.equal(earlyDecision.ask, false);
    assert.equal(earlyDecision.reason, "too-early");

    // Round 2 completes -> asks once for setA.
    await first.coordinator.record({ type: "round-end" });
    assert.equal(first.presented.length, 1);
    assert.deepEqual(keyList(first.presented[0].items), keyList(setA));

    // Direct claimAsk on reopened store rejects duplicate claim for setA in reverse order.
    const claimA = await openSaveMemory(
      createDiskCacheFile(memoryPath),
    ).claimAsk(project, [...setA].reverse());
    assert.deepEqual(claimA, { claimed: false, reason: "already-asked" });

    // Reopen store and replay setA in reversed order -> silent.
    const replayA = createRun({
      project,
      memory: openSaveMemory(createDiskCacheFile(memoryPath)),
      candidates,
    });
    await load(replayA.coordinator, setA[1]);
    await load(replayA.coordinator, setA[0]);
    await completeTwoRounds(replayA.coordinator);
    assert.equal(replayA.presented.length, 0);

    // Distinct setB with same comma-flattened text -> still asks exactly once.
    const runB = createRun({
      project,
      memory: openSaveMemory(createDiskCacheFile(memoryPath)),
      candidates,
    });
    await load(runB.coordinator, setB[0]);
    await load(runB.coordinator, setB[1]);
    await completeTwoRounds(runB.coordinator);
    assert.equal(runB.presented.length, 1);
    assert.deepEqual(keyList(runB.presented[0].items), keyList(setB));

    // Reopen store and replay setB reversed -> silent.
    const replayB = createRun({
      project,
      memory: openSaveMemory(createDiskCacheFile(memoryPath)),
      candidates,
    });
    await load(replayB.coordinator, setB[1]);
    await load(replayB.coordinator, setB[0]);
    await completeTwoRounds(replayB.coordinator);
    assert.equal(replayB.presented.length, 0);

    // Unseparated concatenation pair: setC and setD each ask exactly once.
    const runC = createRun({
      project,
      memory: openSaveMemory(createDiskCacheFile(memoryPath)),
      candidates,
    });
    await load(runC.coordinator, setC[0]);
    await load(runC.coordinator, setC[1]);
    await completeTwoRounds(runC.coordinator);
    assert.equal(runC.presented.length, 1);
    assert.deepEqual(keyList(runC.presented[0].items), keyList(setC));

    const runD = createRun({
      project,
      memory: openSaveMemory(createDiskCacheFile(memoryPath)),
      candidates,
    });
    await load(runD.coordinator, setD[0]);
    await load(runD.coordinator, setD[1]);
    await completeTwoRounds(runD.coordinator);
    assert.equal(runD.presented.length, 1);
    assert.deepEqual(keyList(runD.presented[0].items), keyList(setD));

    // Derive the expected file independently of the production setKey.
    const asked = [setA, setB, setC, setD].map((items) =>
      sha256(JSON.stringify(sortedPairs(items))),
    );
    assert.equal(new Set(asked).size, 4);
    const rawMemory = JSON.parse(await readFile(memoryPath, "utf8"));
    assert.deepEqual(rawMemory, {
      format: 1,
      projects: {
        [sha256(project)]: { optedOut: false, asked },
      },
    });
  });
});

test("skill and tool sharing the same id and rendered label stay distinct sets", async () => {
  // Both items share id "shared/check" and rendered label "shared/check".
  const sharedSkill = { kind: "skill", id: "shared/check" };
  const sharedTool = { kind: "tool", id: "shared/check" };
  const anchor = { kind: "skill", id: "anchor:item" };

  assert.notEqual(setKey([sharedSkill, anchor]), setKey([sharedTool, anchor]));

  const candidates = [
    makeSkillCandidate(sharedSkill, "shared/check"),
    makeToolCandidate(sharedTool, "shared", "check"),
    makeSkillCandidate(anchor, "anchor-item"),
  ];

  await withTempMemory(async (memoryPath) => {
    const project = "project-kind-label-overlap";

    const skillRun = createRun({
      project,
      memory: openSaveMemory(createDiskCacheFile(memoryPath)),
      candidates,
    });
    await load(skillRun.coordinator, sharedSkill);
    await load(skillRun.coordinator, anchor);
    await completeTwoRounds(skillRun.coordinator);
    assert.equal(skillRun.presented.length, 1);
    assert.deepEqual(
      keyList(skillRun.presented[0].items),
      keyList([sharedSkill, anchor]),
    );
    assert.ok(
      skillRun.presented[0].question.items.some(
        (item) => item.ref.kind === "skill" && item.label === "shared/check",
      ),
    );

    // Same id and same rendered label, but tool kind -> must still ask once.
    const toolRun = createRun({
      project,
      memory: openSaveMemory(createDiskCacheFile(memoryPath)),
      candidates,
    });
    await load(toolRun.coordinator, sharedTool);
    await load(toolRun.coordinator, anchor);
    await completeTwoRounds(toolRun.coordinator);
    assert.equal(toolRun.presented.length, 1);
    assert.deepEqual(
      keyList(toolRun.presented[0].items),
      keyList([sharedTool, anchor]),
    );
    assert.ok(
      toolRun.presented[0].question.items.some(
        (item) => item.ref.kind === "tool" && item.label === "shared/check",
      ),
    );

    // Both sharing the same id and label together form a distinct 2-item set.
    const pairRun = createRun({
      project,
      memory: openSaveMemory(createDiskCacheFile(memoryPath)),
      candidates,
    });
    await load(pairRun.coordinator, sharedTool);
    await load(pairRun.coordinator, sharedSkill);
    await completeTwoRounds(pairRun.coordinator);
    assert.equal(pairRun.presented.length, 1);
    assert.equal(pairRun.presented[0].question.items.length, 2);
    assert.deepEqual(
      pairRun.presented[0].question.items.map((item) => item.label),
      ["shared/check", "shared/check"],
    );

    // Reopening and replaying the skill-only pair in reverse order stays silent.
    const replaySkill = createRun({
      project,
      memory: openSaveMemory(createDiskCacheFile(memoryPath)),
      candidates,
    });
    await load(replaySkill.coordinator, anchor);
    await load(replaySkill.coordinator, sharedSkill);
    await completeTwoRounds(replaySkill.coordinator);
    assert.equal(replaySkill.presented.length, 0);
  });
});

test("single-item sets are suppressed and project opt-out is independent", async () => {
  const itemA = { kind: "skill", id: "single:a" };
  const itemB = { kind: "tool", id: "single:b" };
  const itemC = { kind: "skill", id: "single:c" };
  const candidates = [
    makeSkillCandidate(itemA, "single-a"),
    makeToolCandidate(itemB, "single-tools", "b"),
    makeSkillCandidate(itemC, "single-c"),
  ];

  await withTempMemory(async (memoryPath) => {
    const projectOne = "project-opt-out-one";
    const projectTwo = "project-opt-out-two";

    // Single user-added item stays silent even after two rounds.
    const singleRun = createRun({
      project: projectOne,
      memory: openSaveMemory(createDiskCacheFile(memoryPath)),
      candidates,
    });
    await load(singleRun.coordinator, itemA);
    await load(singleRun.coordinator, itemB, "automatic");
    await completeTwoRounds(singleRun.coordinator);
    assert.equal(singleRun.presented.length, 0);

    const singleDecision = await openSaveMemory(
      createDiskCacheFile(memoryPath),
    ).shouldAsk({
      project: projectOne,
      events: singleRun.events.list(),
      beltItems: [],
    });
    assert.equal(singleDecision.ask, false);
    assert.equal(singleDecision.reason, "too-few");

    // Two user items where one is already in the belt -> also suppressed as too-few.
    const beltRun = createRun({
      project: projectOne,
      memory: openSaveMemory(createDiskCacheFile(memoryPath)),
      candidates,
      beltItems: () => [itemB],
    });
    await load(beltRun.coordinator, itemA);
    await load(beltRun.coordinator, itemB);
    await completeTwoRounds(beltRun.coordinator);
    assert.equal(beltRun.presented.length, 0);

    // Unloading down to one item suppresses presentation.
    const unloadRun = createRun({
      project: projectOne,
      memory: openSaveMemory(createDiskCacheFile(memoryPath)),
      candidates,
    });
    await load(unloadRun.coordinator, itemA);
    await load(unloadRun.coordinator, itemB);
    await unload(unloadRun.coordinator, itemB);
    await completeTwoRounds(unloadRun.coordinator);
    assert.equal(unloadRun.presented.length, 0);

    // Opt out projectOne via presenter choice.
    const optOutRun = createRun({
      project: projectOne,
      memory: openSaveMemory(createDiskCacheFile(memoryPath)),
      candidates,
      answer: { choice: "never-in-project" },
    });
    await load(optOutRun.coordinator, itemA);
    await load(optOutRun.coordinator, itemB);
    await completeTwoRounds(optOutRun.coordinator);
    assert.equal(optOutRun.presented.length, 1);

    // After reopening, projectOne refuses new distinct sets and direct claims.
    const afterOptOut = createRun({
      project: projectOne,
      memory: openSaveMemory(createDiskCacheFile(memoryPath)),
      candidates,
    });
    await load(afterOptOut.coordinator, itemA);
    await load(afterOptOut.coordinator, itemC);
    await completeTwoRounds(afterOptOut.coordinator);
    assert.equal(afterOptOut.presented.length, 0);

    const claimOptedOut = await openSaveMemory(
      createDiskCacheFile(memoryPath),
    ).claimAsk(projectOne, [itemA, itemC]);
    assert.deepEqual(claimOptedOut, { claimed: false, reason: "opted-out" });

    // projectTwo remains independent and still asks once per eligible set.
    const otherProject = createRun({
      project: projectTwo,
      memory: openSaveMemory(createDiskCacheFile(memoryPath)),
      candidates,
    });
    await load(otherProject.coordinator, itemA);
    await load(otherProject.coordinator, itemB);
    await completeTwoRounds(otherProject.coordinator);
    assert.equal(otherProject.presented.length, 1);
    assert.deepEqual(
      keyList(otherProject.presented[0].items),
      keyList([itemA, itemB]),
    );
  });
});

test("failed preparation for one set does not suppress itself on retry or another set", async () => {
  const setA = [
    { kind: "skill", id: "prep:a,prep:b" },
    { kind: "tool", id: "c" },
  ];
  const setB = [
    { kind: "skill", id: "prep:a" },
    { kind: "tool", id: "prep:b,c" },
  ];
  assert.equal(joinedIds(setA, ","), joinedIds(setB, ","));
  assert.notEqual(setKey(setA), setKey(setB));

  const candidates = [
    makeSkillCandidate(setA[0], "prep-ab"),
    makeToolCandidate(setA[1], "prep-tools", "c"),
    makeSkillCandidate(setB[0], "prep-a"),
    makeToolCandidate(setB[1], "prep-tools", "bc"),
  ];

  await withTempMemory(async (memoryPath) => {
    const project = "project-prep-failure";
    let failPreparation = true;

    const runA = createRun({
      project,
      memory: openSaveMemory(createDiskCacheFile(memoryPath)),
      candidates: () => {
        if (failPreparation) {
          throw new Error("Simulated candidate preparation failure");
        }
        return candidates;
      },
    });
    await load(runA.coordinator, setA[0]);
    await load(runA.coordinator, setA[1]);
    await runA.coordinator.record({ type: "round-end" });

    // Round 2 triggers evaluation which throws during candidates() lookup.
    await assert.rejects(
      () => runA.coordinator.record({ type: "round-end" }),
      /Simulated candidate preparation failure/,
    );
    assert.equal(runA.presented.length, 0);

    // Memory must NOT have claimed setA because preparation failed.
    const decisionAfterFailure = await openSaveMemory(
      createDiskCacheFile(memoryPath),
    ).shouldAsk({
      project,
      events: runA.events.list(),
      beltItems: [],
    });
    assert.equal(decisionAfterFailure.ask, true);
    assert.equal(decisionAfterFailure.reason, "ask");

    // Distinct setB (with same naive flattened text) is unaffected and asks once.
    const runB = createRun({
      project,
      memory: openSaveMemory(createDiskCacheFile(memoryPath)),
      candidates,
    });
    await load(runB.coordinator, setB[0]);
    await load(runB.coordinator, setB[1]);
    await completeTwoRounds(runB.coordinator);
    assert.equal(runB.presented.length, 1);
    assert.deepEqual(keyList(runB.presented[0].items), keyList(setB));

    // Once preparation recovers, retrying setA still presents it exactly once.
    failPreparation = false;
    const outcomeA = await runA.coordinator.check();
    assert.equal(outcomeA.status, "presented");
    assert.equal(runA.presented.length, 1);
    assert.deepEqual(keyList(runA.presented[0].items), keyList(setA));

    // Subsequent check on reopened store skips setA as already-asked.
    const secondOutcomeA = await runA.coordinator.check();
    assert.deepEqual(secondOutcomeA, {
      status: "skipped",
      reason: "already-asked",
    });
  });
});
