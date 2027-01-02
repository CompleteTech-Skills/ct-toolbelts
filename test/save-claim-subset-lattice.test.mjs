import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";
import { nodeCacheFile } from "../packages/core/src/search-cache.ts";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";

// Four distinct individual items, including a skill and a tool that share the same identifier.
const SHARED_ID = "shared-entry";
const SKILL_SHARED = { kind: "skill", id: SHARED_ID };
const TOOL_SHARED = { kind: "tool", id: SHARED_ID };
const SKILL_ALPHA = { kind: "skill", id: "alpha" };
const TOOL_BETA = { kind: "tool", id: "beta" };

const ITEMS = [SKILL_SHARED, TOOL_SHARED, SKILL_ALPHA, TOOL_BETA];

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;

const CANDIDATES = [
  {
    ref: SKILL_SHARED,
    item: {
      kind: "skill",
      name: SHARED_ID,
      repo: "github.com/example/skills",
      path: `skills/${SHARED_ID}`,
      commit: COMMIT_A,
    },
  },
  {
    ref: TOOL_SHARED,
    item: {
      kind: "tool",
      server: "shared-tools",
      package: "npm:@example/shared-tools@1.0.0",
      tools: [{ name: SHARED_ID, fingerprint: FP_1 }],
    },
  },
  {
    ref: SKILL_ALPHA,
    item: {
      kind: "skill",
      name: "alpha",
      repo: "github.com/example/skills",
      path: "skills/alpha",
      commit: COMMIT_B,
    },
  },
  {
    ref: TOOL_BETA,
    item: {
      kind: "tool",
      server: "beta-tools",
      package: "npm:@example/beta-tools@1.0.0",
      tools: [{ name: "beta", fingerprint: FP_2 }],
    },
  },
];

function compareRefs(a, b) {
  if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}

function sortRefs(items) {
  return [...items].sort(compareRefs);
}

// Simple set-of-sets oracle keyed directly by canonical sorted [kind, id] tuples.
function oracleKey(items) {
  const seen = new Map();
  for (const item of items) {
    seen.set(`${item.kind}\0${item.id}`, item);
  }
  const canonical = [...seen.values()]
    .sort(compareRefs)
    .map((item) => [item.kind, item.id]);
  return JSON.stringify(canonical);
}

function allSubsets(items) {
  const subsets = [];
  const total = 1 << items.length;
  for (let mask = 0; mask < total; mask++) {
    const subset = [];
    for (let i = 0; i < items.length; i++) {
      if ((mask & (1 << i)) !== 0) subset.push(items[i]);
    }
    subsets.push(subset);
  }
  return subsets;
}

function alternatingSizeOrder(subsets) {
  const pairs = subsets.filter((s) => s.length === 2);
  const triples = subsets.filter((s) => s.length === 3);
  const full = subsets.filter((s) => s.length === 4);
  const larger = [...full, ...triples]; // 1 full + 4 triples = 5 sets
  const ordered = [];
  for (let i = 0; i < pairs.length; i++) {
    ordered.push(pairs[i]);
    if (i < larger.length) ordered.push(larger[i]);
  }
  return ordered;
}

function eventFilesForPlatform() {
  const files = nodeEventFiles();
  if (process.platform !== "win32") return files;
  return {
    ...files,
    async mkdir(dir) {
      await mkdir(dir, { recursive: true });
    },
  };
}

async function createRoot(t) {
  const root = await realpath(
    await mkdtemp(path.join(tmpdir(), "save-claim-subset-lattice-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function createClock() {
  let step = 0;
  return () => new Date(Date.UTC(2026, 11, 30, 12, 0, step++));
}

async function openEvents(root, sessionId, now) {
  return openSessionEvents({
    root: path.join(root, "events"),
    sessionId,
    files: eventFilesForPlatform(),
    now,
  });
}

function openMemory(memoryPath) {
  return openSaveMemory(nodeCacheFile(memoryPath));
}

async function buildCompletedSession(root, sessionId, items, now) {
  const events = await openEvents(root, sessionId, now);
  for (const item of items) {
    await events.record({ type: "load", item, cause: "user" });
  }
  await events.record({ type: "round-end" });
  await events.record({ type: "round-end" });
  return events;
}

async function runPresentationForSubset({
  root,
  memoryPath,
  sessionId,
  project,
  items,
  now,
  answer = { choice: "not-now" },
}) {
  const events = await openEvents(root, sessionId, now);
  const memory = openMemory(memoryPath);
  const presented = [];
  const coordinator = createRoundSaveCoordinator({
    project,
    events,
    memory,
    beltItems: () => [],
    candidates: () => CANDIDATES,
    present(_question, eligibleItems) {
      presented.push(eligibleItems);
      return answer;
    },
  });

  for (const item of items) {
    await coordinator.record({ type: "load", item, cause: "user" });
  }
  await coordinator.record({ type: "round-end" });
  const afterFirstRound = presented.length;
  await coordinator.record({ type: "round-end" });

  return { afterFirstRound, presented, coordinator };
}

test("exact membership holds across the full 4-item subset lattice in alternating size order", async (t) => {
  const root = await createRoot(t);
  const memoryPath = path.join(root, "save-memory.json");
  const now = createClock();
  const project = "project-lattice-main";

  const subsets = allSubsets(ITEMS);
  assert.equal(subsets.length, 16);

  const sequence = alternatingSizeOrder(subsets);
  assert.equal(sequence.length, 11);

  // Confirm every consecutive step strictly alternates increasing and decreasing size.
  for (let i = 1; i < sequence.length; i++) {
    const prev = sequence[i - 1].length;
    const curr = sequence[i].length;
    if (i % 2 === 1) {
      assert.ok(
        curr > prev,
        `expected increase at step ${i}: ${prev} -> ${curr}`,
      );
    } else {
      assert.ok(
        curr < prev,
        `expected decrease at step ${i}: ${prev} -> ${curr}`,
      );
    }
  }

  // Pre-build real round event logs for every subset so we can query reopened memory cleanly.
  const subsetEvents = new Map();
  for (let idx = 0; idx < subsets.length; idx++) {
    const subset = subsets[idx];
    const events = await buildCompletedSession(
      root,
      `oracle-fwd-${idx}`,
      subset,
      now,
    );
    subsetEvents.set(oracleKey(subset), events.list());
  }

  const oracle = new Set();

  for (let step = 0; step < sequence.length; step++) {
    const subset = sequence[step];
    const expectedItems = sortRefs(subset);
    const { afterFirstRound, presented } = await runPresentationForSubset({
      root,
      memoryPath,
      sessionId: `claim-step-${step}`,
      project,
      items: subset,
      now,
    });

    assert.equal(afterFirstRound, 0);
    assert.equal(presented.length, 1);
    assert.deepEqual(presented[0], expectedItems);

    oracle.add(oracleKey(subset));

    // Reopen memory and compare decisions for every subset against the set-of-sets oracle.
    const reopened = openMemory(memoryPath);
    for (const candidate of subsets) {
      const key = oracleKey(candidate);
      const decision = await reopened.shouldAsk({
        project,
        events: subsetEvents.get(key),
        beltItems: [],
      });
      assert.deepEqual(decision.items, sortRefs(candidate));
      if (candidate.length < 2) {
        assert.equal(decision.ask, false);
        assert.equal(decision.reason, "too-few");
      } else if (oracle.has(key)) {
        assert.equal(decision.ask, false);
        assert.equal(decision.reason, "already-asked");
      } else {
        assert.equal(decision.ask, true);
        assert.equal(decision.reason, "ask");
      }
    }
  }

  // Re-running every eligible set in reverse load order must skip as already-asked.
  for (let step = 0; step < sequence.length; step++) {
    const reversed = [...sequence[step]].reverse();
    const { presented, coordinator } = await runPresentationForSubset({
      root,
      memoryPath,
      sessionId: `reverse-recheck-${step}`,
      project,
      items: reversed,
      now,
    });
    assert.equal(presented.length, 0);
    assert.deepEqual(await coordinator.check(), {
      status: "skipped",
      reason: "already-asked",
    });
  }
});

test("reverse load order and declining one set only suppresses that exact set", async (t) => {
  const root = await createRoot(t);
  const memoryPath = path.join(root, "save-memory.json");
  const now = createClock();
  const project = "project-declined-one";

  // Decline the pair containing the skill and tool that share the same identifier.
  const declinedSet = [SKILL_SHARED, TOOL_SHARED];
  const { presented } = await runPresentationForSubset({
    root,
    memoryPath,
    sessionId: "decline-shared-pair",
    project,
    items: declinedSet,
    now,
    answer: { choice: "not-now" },
  });
  assert.equal(presented.length, 1);
  assert.deepEqual(presented[0], sortRefs(declinedSet));

  const declinedKey = oracleKey(declinedSet);
  const reopened = openMemory(memoryPath);
  const subsets = allSubsets(ITEMS);

  for (let idx = 0; idx < subsets.length; idx++) {
    const reversed = [...subsets[idx]].reverse();
    const events = await buildCompletedSession(
      root,
      `oracle-rev-${idx}`,
      reversed,
      now,
    );
    const decision = await reopened.shouldAsk({
      project,
      events: events.list(),
      beltItems: [],
    });
    assert.deepEqual(decision.items, sortRefs(reversed));
    if (reversed.length < 2) {
      assert.equal(decision.ask, false);
      assert.equal(decision.reason, "too-few");
    } else if (oracleKey(reversed) === declinedKey) {
      assert.equal(decision.ask, false);
      assert.equal(decision.reason, "already-asked");
    } else {
      assert.equal(decision.ask, true);
      assert.equal(decision.reason, "ask");
    }
  }

  // Replacing one half of the shared-identifier pair produces a distinct eligible set.
  const skillWithAlpha = await runPresentationForSubset({
    root,
    memoryPath,
    sessionId: "skill-shared-with-alpha",
    project,
    items: [SKILL_ALPHA, SKILL_SHARED],
    now,
    answer: { choice: "not-now" },
  });
  const toolWithAlpha = await runPresentationForSubset({
    root,
    memoryPath,
    sessionId: "tool-shared-with-alpha",
    project,
    items: [SKILL_ALPHA, TOOL_SHARED],
    now,
    answer: { choice: "not-now" },
  });
  assert.equal(skillWithAlpha.presented.length, 1);
  assert.equal(toolWithAlpha.presented.length, 1);
  assert.notDeepEqual(skillWithAlpha.presented[0], toolWithAlpha.presented[0]);
});

test("enforces default round boundary, singleton exclusion, and project opt-out", async (t) => {
  const root = await createRoot(t);
  const memoryPath = path.join(root, "save-memory.json");
  const now = createClock();
  const project = "project-boundaries";
  const otherProject = "project-other";

  await t.test("default round boundary asks only after round two", async () => {
    const events = await openEvents(root, "round-boundary", now);
    const memory = openMemory(memoryPath);
    const presented = [];
    const coordinator = createRoundSaveCoordinator({
      project,
      events,
      memory,
      beltItems: () => [],
      candidates: () => CANDIDATES,
      present(_question, eligibleItems) {
        presented.push(eligibleItems);
        return { choice: "not-now" };
      },
    });

    await coordinator.record({
      type: "load",
      item: SKILL_SHARED,
      cause: "user",
    });
    await coordinator.record({
      type: "load",
      item: TOOL_SHARED,
      cause: "user",
    });
    assert.deepEqual(await coordinator.check(), {
      status: "skipped",
      reason: "too-early",
    });

    await coordinator.record({ type: "round-end" });
    assert.equal(presented.length, 0);
    assert.deepEqual(await coordinator.check(), {
      status: "skipped",
      reason: "too-early",
    });

    await coordinator.record({ type: "round-end" });
    assert.equal(presented.length, 1);
    assert.deepEqual(presented[0], sortRefs([SKILL_SHARED, TOOL_SHARED]));
  });

  await t.test("singletons are excluded even after two rounds", async () => {
    for (let i = 0; i < ITEMS.length; i++) {
      const item = ITEMS[i];
      const { presented, coordinator } = await runPresentationForSubset({
        root,
        memoryPath,
        sessionId: `singleton-${i}`,
        project: `project-singleton-${i}`,
        items: [item],
        now,
      });
      assert.equal(presented.length, 0);
      assert.deepEqual(await coordinator.check(), {
        status: "skipped",
        reason: "too-few",
      });
    }
  });

  await t.test(
    "project opt-out suppresses every subset without affecting other projects",
    async () => {
      const optedOutProject = "project-opted-out";
      const { presented } = await runPresentationForSubset({
        root,
        memoryPath,
        sessionId: "opt-out-trigger",
        project: optedOutProject,
        items: [SKILL_ALPHA, TOOL_BETA],
        now,
        answer: { choice: "never-in-project" },
      });
      assert.equal(presented.length, 1);

      const reopened = openMemory(memoryPath);
      const subsets = allSubsets(ITEMS);
      for (let i = 0; i < subsets.length; i++) {
        const subset = subsets[i];
        const events = await buildCompletedSession(
          root,
          `opt-out-check-${i}`,
          subset,
          now,
        );
        const decision = await reopened.shouldAsk({
          project: optedOutProject,
          events: events.list(),
          beltItems: [],
        });
        assert.equal(decision.ask, false);
        assert.equal(decision.reason, "opted-out");

        const otherDecision = await reopened.shouldAsk({
          project: otherProject,
          events: events.list(),
          beltItems: [],
        });
        if (subset.length < 2) {
          assert.equal(otherDecision.ask, false);
          assert.equal(otherDecision.reason, "too-few");
        } else {
          assert.equal(otherDecision.ask, true);
          assert.equal(otherDecision.reason, "ask");
        }
      }
    },
  );
});
