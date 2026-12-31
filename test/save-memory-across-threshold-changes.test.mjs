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
import {
  openSaveMemory,
  setKey,
} from "../packages/core/src/save-question-timing.ts";

const SKILL_ALPHA = Object.freeze({ kind: "skill", id: "skill:alpha" });
const TOOL_BETA = Object.freeze({ kind: "tool", id: "tool:beta/search" });
const SKILL_GAMMA = Object.freeze({ kind: "skill", id: "skill:gamma" });
const TOOL_DELTA = Object.freeze({ kind: "tool", id: "tool:delta/lint" });
const SKILL_AUTO = Object.freeze({ kind: "skill", id: "skill:auto-reload" });

const SET_A = Object.freeze([SKILL_ALPHA, TOOL_BETA]);
const SET_B = Object.freeze([SKILL_GAMMA, TOOL_DELTA]);

function projectHash(project) {
  return createHash("sha256").update(project).digest("hex");
}

function createDiskCacheFile(filePath) {
  let lock = Promise.resolve();
  let writes = 0;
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
      writes += 1;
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
    writes() {
      return writes;
    },
    async snapshot() {
      return this.read();
    },
  };
}

async function withTempDir(run) {
  const raw = await mkdtemp(join(tmpdir(), "save-memory-threshold-"));
  const root = await realpath(raw);
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function buildEvents(entries, startIso = "2026-12-30T10:00:00.000Z") {
  const start = Date.parse(startIso);
  let round = 1;
  return entries.map((entry, index) => {
    const event = {
      ...entry,
      time: new Date(start + index * 1000).toISOString(),
      round,
    };
    if (entry.type === "round-end") round += 1;
    return event;
  });
}

function openStore(root) {
  const file = createDiskCacheFile(join(root, "save-memory.json"));
  return { file, memory: openSaveMemory(file) };
}

test("remembered set interacts correctly with a later round threshold across reopened sessions", async () => {
  await withTempDir(async (root) => {
    const project = "projects/threshold-crossing";
    const laterThreshold = 4;

    // Session 1: default threshold (2 rounds).
    let store = openStore(root);

    // Empty round before default threshold reports too-early.
    assert.deepEqual(
      await store.memory.shouldAsk({
        project,
        events: buildEvents([{ type: "round-end" }]),
        beltItems: [],
      }),
      { ask: false, items: [], reason: "too-early" },
    );

    // Empty rounds at default threshold report too-few.
    assert.deepEqual(
      await store.memory.shouldAsk({
        project,
        events: buildEvents([{ type: "round-end" }, { type: "round-end" }]),
        beltItems: [],
      }),
      { ask: false, items: [], reason: "too-few" },
    );

    // Automatic reload alone does not count as a user addition.
    assert.deepEqual(
      await store.memory.shouldAsk({
        project,
        events: buildEvents([
          { type: "load", item: SKILL_AUTO, cause: "automatic" },
          { type: "round-end" },
          { type: "round-end" },
        ]),
        beltItems: [],
      }),
      { ask: false, items: [], reason: "too-few" },
    );

    // One user item plus an automatic reload of a second item is still too-few.
    assert.deepEqual(
      await store.memory.shouldAsk({
        project,
        events: buildEvents([
          { type: "load", item: SKILL_ALPHA, cause: "user" },
          { type: "load", item: TOOL_BETA, cause: "automatic" },
          { type: "round-end" },
          { type: "round-end" },
        ]),
        beltItems: [],
      }),
      { ask: false, items: [SKILL_ALPHA], reason: "too-few" },
    );

    // Two user items: too-early at round 1, ask at default threshold (round 2).
    const setADefaultOneRound = buildEvents([
      { type: "load", item: SKILL_ALPHA, cause: "user" },
      { type: "load", item: TOOL_BETA, cause: "user" },
      { type: "round-end" },
    ]);
    assert.deepEqual(
      await store.memory.shouldAsk({
        project,
        events: setADefaultOneRound,
        beltItems: [],
      }),
      { ask: false, items: SET_A, reason: "too-early" },
    );

    const setADefaultTwoRounds = buildEvents([
      { type: "load", item: SKILL_ALPHA, cause: "user" },
      { type: "load", item: TOOL_BETA, cause: "user" },
      { type: "round-end" },
      { type: "round-end" },
    ]);
    assert.deepEqual(
      await store.memory.shouldAsk({
        project,
        events: setADefaultTwoRounds,
        beltItems: [],
      }),
      { ask: true, items: SET_A, reason: "ask" },
    );

    // Claim the two-item question at the default threshold.
    assert.deepEqual(await store.memory.claimAsk(project, SET_A), {
      claimed: true,
    });
    assert.equal(store.file.writes(), 1);
    assert.deepEqual(
      await store.memory.shouldAsk({
        project,
        events: setADefaultTwoRounds,
        beltItems: [],
      }),
      { ask: false, items: SET_A, reason: "already-asked" },
    );

    // Session 2: reopen memory and replay the original items in reverse order under a later threshold.
    store = openStore(root);
    const writesAtReopen = store.file.writes();

    const setAReversedTwoRounds = buildEvents(
      [
        { type: "load", item: TOOL_BETA, cause: "user" },
        { type: "load", item: SKILL_ALPHA, cause: "user" },
        { type: "round-end" },
        { type: "round-end" },
      ],
      "2026-12-30T11:00:00.000Z",
    );
    assert.deepEqual(
      await store.memory.shouldAsk({
        project,
        events: setAReversedTwoRounds,
        beltItems: [],
        afterRounds: laterThreshold,
      }),
      { ask: false, items: SET_A, reason: "too-early" },
    );

    // Introduce a different set while the later threshold is still pending (3 rounds, including an empty round).
    const setBPending = buildEvents(
      [
        { type: "load", item: SKILL_GAMMA, cause: "user" },
        { type: "round-end" },
        { type: "round-end" }, // empty round
        { type: "load", item: TOOL_DELTA, cause: "user" },
        { type: "round-end" },
      ],
      "2026-12-30T11:10:00.000Z",
    );
    assert.deepEqual(
      await store.memory.shouldAsk({
        project,
        events: setBPending,
        beltItems: [],
        afterRounds: laterThreshold,
      }),
      { ask: false, items: SET_B, reason: "too-early" },
    );

    // Return to the original set (reversed order) at the later threshold: already-asked.
    // An automatic reload of another item does not create a new set.
    const setAReversedAtThreshold = buildEvents(
      [
        { type: "load", item: TOOL_BETA, cause: "user" },
        { type: "load", item: SKILL_ALPHA, cause: "user" },
        { type: "load", item: SKILL_AUTO, cause: "automatic" },
        { type: "round-end" },
        { type: "round-end" },
        { type: "round-end" },
        { type: "round-end" },
      ],
      "2026-12-30T11:20:00.000Z",
    );
    assert.deepEqual(
      await store.memory.shouldAsk({
        project,
        events: setAReversedAtThreshold,
        beltItems: [],
        afterRounds: laterThreshold,
      }),
      { ask: false, items: SET_A, reason: "already-asked" },
    );
    assert.deepEqual(
      await store.memory.claimAsk(project, [TOOL_BETA, SKILL_ALPHA]),
      { claimed: false, reason: "already-asked" },
    );
    assert.equal(store.file.writes(), writesAtReopen);

    // Complete a genuinely new set at the later threshold (with an empty round and automatic reload).
    const setBCompleted = buildEvents(
      [
        { type: "load", item: SKILL_GAMMA, cause: "user" },
        { type: "load", item: SKILL_AUTO, cause: "automatic" },
        { type: "round-end" },
        { type: "round-end" }, // empty round
        { type: "load", item: TOOL_DELTA, cause: "user" },
        { type: "round-end" },
        { type: "round-end" },
      ],
      "2026-12-30T11:30:00.000Z",
    );
    assert.deepEqual(
      await store.memory.shouldAsk({
        project,
        events: setBCompleted,
        beltItems: [],
        afterRounds: laterThreshold,
      }),
      { ask: true, items: SET_B, reason: "ask" },
    );
    assert.deepEqual(await store.memory.claimAsk(project, SET_B), {
      claimed: true,
    });
    assert.equal(store.file.writes(), writesAtReopen + 1);

    // Session 3: reopen and verify both sets remain remembered across thresholds.
    store = openStore(root);
    assert.deepEqual(
      await store.memory.shouldAsk({
        project,
        events: setAReversedAtThreshold,
        beltItems: [],
        afterRounds: laterThreshold,
      }),
      { ask: false, items: SET_A, reason: "already-asked" },
    );
    assert.deepEqual(
      await store.memory.shouldAsk({
        project,
        events: setBCompleted,
        beltItems: [],
        afterRounds: laterThreshold,
      }),
      { ask: false, items: SET_B, reason: "already-asked" },
    );
    assert.deepEqual(
      await store.memory.shouldAsk({
        project,
        events: buildEvents([
          { type: "round-end" },
          { type: "round-end" },
          { type: "round-end" },
          { type: "round-end" },
        ]),
        beltItems: [],
        afterRounds: laterThreshold,
      }),
      { ask: false, items: [], reason: "too-few" },
    );

    const parsed = JSON.parse(await store.file.snapshot());
    assert.deepEqual(parsed.projects[projectHash(project)], {
      optedOut: false,
      asked: [setKey(SET_A), setKey(SET_B)],
    });
  });
});

test("opt-out for one project suppresses its questions across thresholds while leaving another project eligible", async () => {
  await withTempDir(async (root) => {
    const optedOutProject = "projects/scope-opted-out";
    const eligibleProject = "projects/scope-eligible";
    const laterThreshold = 4;

    // Session 1: claim SET_A in the project that will opt out, then record its opt-out.
    let store = openStore(root);
    assert.deepEqual(await store.memory.claimAsk(optedOutProject, SET_A), {
      claimed: true,
    });
    await store.memory.optOut(optedOutProject);

    // Session 2: reopen and run the threshold-change sequence for both projects.
    store = openStore(root);
    const writesAtReopen = store.file.writes();

    const emptyRound = buildEvents([
      { type: "round-end" },
      { type: "round-end" },
    ]);
    const autoReloadOnly = buildEvents([
      { type: "load", item: SKILL_AUTO, cause: "automatic" },
      { type: "round-end" },
      { type: "round-end" },
      { type: "round-end" },
      { type: "round-end" },
    ]);
    const setAReversedTwoRounds = buildEvents([
      { type: "load", item: TOOL_BETA, cause: "user" },
      { type: "load", item: SKILL_ALPHA, cause: "user" },
      { type: "round-end" },
      { type: "round-end" },
    ]);
    const setAReversedFourRounds = buildEvents([
      { type: "load", item: TOOL_BETA, cause: "user" },
      { type: "load", item: SKILL_ALPHA, cause: "user" },
      { type: "round-end" },
      { type: "round-end" },
      { type: "round-end" },
      { type: "round-end" },
    ]);
    const setBPendingThreeRounds = buildEvents([
      { type: "load", item: SKILL_GAMMA, cause: "user" },
      { type: "load", item: TOOL_DELTA, cause: "user" },
      { type: "round-end" },
      { type: "round-end" }, // empty round
      { type: "round-end" },
    ]);
    const setBCompletedFourRounds = buildEvents([
      { type: "load", item: SKILL_GAMMA, cause: "user" },
      { type: "load", item: SKILL_AUTO, cause: "automatic" },
      { type: "load", item: TOOL_DELTA, cause: "user" },
      { type: "round-end" },
      { type: "round-end" },
      { type: "round-end" },
      { type: "round-end" },
    ]);

    // Opted-out project always returns opted-out and refuses new claims without writing.
    for (const [events, afterRounds] of [
      [emptyRound, 2],
      [autoReloadOnly, laterThreshold],
      [setAReversedTwoRounds, 2],
      [setAReversedFourRounds, laterThreshold],
      [setBPendingThreeRounds, laterThreshold],
      [setBCompletedFourRounds, laterThreshold],
    ]) {
      assert.deepEqual(
        await store.memory.shouldAsk({
          project: optedOutProject,
          events,
          beltItems: [],
          afterRounds,
        }),
        {
          ask: false,
          items:
            events === emptyRound || events === autoReloadOnly
              ? []
              : events === setAReversedTwoRounds ||
                  events === setAReversedFourRounds
                ? SET_A
                : SET_B,
          reason: "opted-out",
        },
      );
    }
    assert.deepEqual(await store.memory.claimAsk(optedOutProject, SET_B), {
      claimed: false,
      reason: "opted-out",
    });
    assert.equal(store.file.writes(), writesAtReopen);

    // The other project remains eligible and follows normal timing and memory rules.
    assert.deepEqual(
      await store.memory.shouldAsk({
        project: eligibleProject,
        events: emptyRound,
        beltItems: [],
      }),
      { ask: false, items: [], reason: "too-few" },
    );
    assert.deepEqual(
      await store.memory.shouldAsk({
        project: eligibleProject,
        events: emptyRound,
        beltItems: [],
        afterRounds: laterThreshold,
      }),
      { ask: false, items: [], reason: "too-early" },
    );
    assert.deepEqual(
      await store.memory.shouldAsk({
        project: eligibleProject,
        events: autoReloadOnly,
        beltItems: [],
        afterRounds: laterThreshold,
      }),
      { ask: false, items: [], reason: "too-few" },
    );
    assert.deepEqual(
      await store.memory.shouldAsk({
        project: eligibleProject,
        events: setAReversedTwoRounds,
        beltItems: [],
      }),
      { ask: true, items: SET_A, reason: "ask" },
    );
    assert.deepEqual(await store.memory.claimAsk(eligibleProject, SET_A), {
      claimed: true,
    });

    // Reopen again and replay reversed SET_A, pending SET_B, returned SET_A, then completed SET_B.
    store = openStore(root);
    assert.deepEqual(
      await store.memory.shouldAsk({
        project: eligibleProject,
        events: setAReversedTwoRounds,
        beltItems: [],
        afterRounds: laterThreshold,
      }),
      { ask: false, items: SET_A, reason: "too-early" },
    );
    assert.deepEqual(
      await store.memory.shouldAsk({
        project: eligibleProject,
        events: setBPendingThreeRounds,
        beltItems: [],
        afterRounds: laterThreshold,
      }),
      { ask: false, items: SET_B, reason: "too-early" },
    );
    assert.deepEqual(
      await store.memory.shouldAsk({
        project: eligibleProject,
        events: setAReversedFourRounds,
        beltItems: [],
        afterRounds: laterThreshold,
      }),
      { ask: false, items: SET_A, reason: "already-asked" },
    );
    assert.deepEqual(
      await store.memory.shouldAsk({
        project: eligibleProject,
        events: setBCompletedFourRounds,
        beltItems: [],
        afterRounds: laterThreshold,
      }),
      { ask: true, items: SET_B, reason: "ask" },
    );
    assert.deepEqual(await store.memory.claimAsk(eligibleProject, SET_B), {
      claimed: true,
    });

    const parsed = JSON.parse(await store.file.snapshot());
    assert.deepEqual(parsed.projects[projectHash(optedOutProject)], {
      optedOut: true,
      asked: [setKey(SET_A)],
    });
    assert.deepEqual(parsed.projects[projectHash(eligibleProject)], {
      optedOut: false,
      asked: [setKey(SET_A), setKey(SET_B)],
    });
  });
});
