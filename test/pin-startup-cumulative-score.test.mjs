import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openCommandReminderCount } from "../packages/core/src/command-reminder-count.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { nodePinFile, openPinStore } from "../packages/core/src/pin-store.ts";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import {
  describeScore,
  mayLoad,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";
import {
  loadPinnedBelts,
  pinnedInstructions,
} from "../packages/server/src/pinned-load.ts";
import { projectSessionLoad } from "../packages/server/src/project-session-load.ts";
import { scoreSession } from "../packages/server/src/session-score-input.ts";
import {
  openSession,
  withSession,
} from "../packages/server/src/session-state.ts";

const TOTAL_CONTEXT = 100;

const SHARED_ITEM = {
  kind: "skill",
  name: "shared/common",
  shown: "s".repeat(16), // 4 estimated tokens
};

const BELT_ITEMS = {
  alpha: [
    SHARED_ITEM,
    {
      kind: "skill",
      name: "alpha/main",
      shown: "a".repeat(60), // 15 estimated tokens
    },
  ],
  beta: [
    SHARED_ITEM,
    {
      kind: "skill",
      name: "beta/main",
      shown: "b".repeat(60), // 15 estimated tokens
    },
  ],
  gamma: [
    {
      kind: "skill",
      name: "gamma/tiny",
      shown: "g".repeat(4), // 1 estimated token
    },
  ],
};

function createMemoryEventFiles() {
  const files = new Map();
  let lock = Promise.resolve();
  return {
    async mkdir() {},
    async read(path) {
      return files.get(path) ?? null;
    },
    async append(path, text) {
      files.set(path, (files.get(path) ?? "") + text);
    },
    async truncate(path, byteLength) {
      const buf = Buffer.from(files.get(path) ?? "", "utf8");
      files.set(path, buf.subarray(0, byteLength).toString("utf8"));
    },
    async withLock(_path, action) {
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

function createMemoryStarFile() {
  let content = null;
  let lock = Promise.resolve();
  return {
    async read() {
      return content;
    },
    async replace(text) {
      content = text;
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

async function withFixture(run) {
  const raw = await mkdtemp(join(tmpdir(), "ct-pin-startup-score-"));
  const root = await realpath(raw);
  const settings = join(root, "settings");
  const project = join(root, "project");
  const sessions = join(root, "sessions");
  const eventsRoot = join(root, "events");
  await Promise.all([
    mkdir(settings, { recursive: true }),
    mkdir(project, { recursive: true }),
    mkdir(sessions, { recursive: true }),
  ]);
  try {
    return await run({ settings, project, sessions, eventsRoot });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function recordAcceptedItems(state, belt, items) {
  state.loads[belt] = items.map((item) => ({ ...item }));
  for (const item of items) {
    const key = `skill:${item.name}`;
    const size = estimateItemSize(item.shown);
    const existing = state.inContext[key];
    state.inContext[key] = {
      kind: "skill",
      name: item.name,
      tokens: Math.max(existing?.tokens ?? 0, size),
    };
  }
}

async function runStartupScenario({ first, second, later }) {
  return withFixture(async ({ settings, project, sessions, eventsRoot }) => {
    const store = openPinStore(nodePinFile(settings, project));
    // Scope the first belt globally, the second to this project, and the small
    // follow-up belt globally. Add unrelated pins to confirm scoping.
    await store.pin({ belt: first, project: null, madeIn: "codex" });
    await store.pin({ belt: second, project, madeIn: "codex" });
    await store.pin({ belt: later, project: null, madeIn: "codex" });
    await store.pin({
      belt: "other-project-belt",
      project: join(project, "other"),
      madeIn: "codex",
    });
    await store.pin({ belt: "other-agent-belt", project: null, madeIn: "pi" });

    const belts = await store.forSession("codex", project);
    assert.deepEqual(belts, [first, second, later]);

    const eventFiles = createMemoryEventFiles();
    const sessionEvents = await openSessionEvents({
      root: eventsRoot,
      sessionId: `startup-${first}-${second}`,
      files: eventFiles,
      now: () => new Date("2026-12-30T12:00:00.000Z"),
    });
    const reminder = openCommandReminderCount(createMemoryStarFile());
    const reminderBefore = await reminder.read();

    const causes = [];
    const projections = [];
    const recordedBatch = [];

    const result = await withSession(
      sessions,
      `startup-${first}-${second}`,
      async (session) => {
        const outcome = await loadPinnedBelts({
          belts,
          async load(belt, options) {
            causes.push({ belt, cause: options.cause });
            const items = BELT_ITEMS[belt];
            const projected = projectSessionLoad(session.state, items, {
              totalContext: TOTAL_CONTEXT,
              settings: DEFAULT_SCORE_SETTINGS,
            });
            const warning = describeScore(projected.after, {
              estimate: false,
              personPresent: false,
            });
            projections.push({ belt, projected, warning });

            if (!mayLoad(warning, false)) {
              return {
                status: "waiting",
                message: `Waiting for confirmation. ${scoreWarningText(warning)}`,
              };
            }

            recordAcceptedItems(session.state, belt, items);
            const ev = await sessionEvents.record({
              type: "load",
              item: { kind: "belt", id: belt },
              cause: options.cause,
            });
            if (ev) recordedBatch.push(ev);
            return { status: "loaded", items };
          },
        });
        await session.save();
        return outcome;
      },
    );

    const reminderResult = await reminder.recordCommandBatch(recordedBatch);
    const reminderAfter = await reminder.read();
    const persisted = await openSession(sessions, `startup-${first}-${second}`);
    const finalScore = scoreSession(persisted.state, {
      totalContext: TOTAL_CONTEXT,
      settings: DEFAULT_SCORE_SETTINGS,
    });
    const instructions = pinnedInstructions("Init.", result);

    return {
      causes,
      projections,
      result,
      recordedBatch,
      reminderBefore,
      reminderResult,
      reminderAfter,
      persisted: persisted.state,
      finalScore,
      instructions,
    };
  });
}

test("each scoped belt fits alone against the default score threshold", () => {
  for (const [belt, items] of Object.entries(BELT_ITEMS)) {
    const emptyState = { loads: {}, inContext: {} };
    const projected = projectSessionLoad(emptyState, items, {
      totalContext: TOTAL_CONTEXT,
      settings: DEFAULT_SCORE_SETTINGS,
    });
    const warning = describeScore(projected.after, {
      estimate: false,
      personPresent: false,
    });
    assert.equal(
      mayLoad(warning, false),
      true,
      `${belt} should fit alone (got ${warning.score} ${warning.level})`,
    );
  }
});

for (const order of [
  { first: "alpha", second: "beta", later: "gamma" },
  { first: "beta", second: "alpha", later: "gamma" },
]) {
  test(`automatic startup enforces cumulative scoring with shared membership (${order.first} before ${order.second})`, async () => {
    const run = await runStartupScenario(order);

    // Every attempted load during startup uses the automatic cause.
    assert.deepEqual(run.causes, [
      { belt: order.first, cause: "automatic" },
      { belt: order.second, cause: "automatic" },
      { belt: order.later, cause: "automatic" },
    ]);

    // First belt alone: 2 items (shared + unique), 19 tokens -> score 48.5 (warning, allowed).
    const firstProj = run.projections[0];
    assert.equal(firstProj.belt, order.first);
    assert.equal(firstProj.projected.before.itemCount, 0);
    assert.equal(firstProj.projected.after.itemCount, 2);
    assert.equal(firstProj.projected.after.tokensUsed, 19);
    assert.equal(firstProj.projected.after.display, "48.5");
    assert.equal(firstProj.projected.after.level, "warning");
    assert.equal(firstProj.warning.confirm, "none");

    // Second belt shares shared/common, so cumulative count is 3 (not 4) and
    // tokensUsed is 34 (not 38): score (3 + 5 * 34) / 2 = 86.5 (strong-warning -> waiting).
    const secondProj = run.projections[1];
    assert.equal(secondProj.belt, order.second);
    assert.equal(secondProj.projected.before.itemCount, 2);
    assert.equal(secondProj.projected.after.itemCount, 3);
    assert.equal(secondProj.projected.delta.itemCount, 1);
    assert.equal(secondProj.projected.before.tokensUsed, 19);
    assert.equal(secondProj.projected.after.tokensUsed, 34);
    assert.equal(secondProj.projected.delta.tokensUsed, 15);
    assert.equal(secondProj.projected.after.display, "86.5");
    assert.equal(secondProj.projected.after.level, "strong-warning");
    assert.equal(secondProj.warning.confirm, "waiting");

    // Third small belt still fits after the second belt is left waiting:
    // 3 items, 20 tokens -> score (3 + 5 * 20) / 2 = 51.5 (slow-down, allowed).
    const thirdProj = run.projections[2];
    assert.equal(thirdProj.belt, order.later);
    assert.equal(thirdProj.projected.before.itemCount, 2);
    assert.equal(thirdProj.projected.after.itemCount, 3);
    assert.equal(thirdProj.projected.after.tokensUsed, 20);
    assert.equal(thirdProj.projected.after.display, "51.5");
    assert.equal(thirdProj.projected.after.level, "slow-down");
    assert.equal(thirdProj.warning.confirm, "none");

    // Loaded and waiting results match the cumulative score decisions.
    assert.deepEqual(
      run.result.loaded.map(({ belt }) => belt),
      [order.first, order.later],
    );
    assert.equal(run.result.notLoaded.length, 1);
    assert.equal(run.result.notLoaded[0].belt, order.second);
    assert.equal(run.result.notLoaded[0].status, "waiting");
    assert.match(run.result.notLoaded[0].reason, /86\.5/);
    assert.match(run.result.notLoaded[0].reason, /Strong warning/);

    // Persisted session contains only the accepted items and matches finalScore.
    assert.deepEqual(Object.keys(run.persisted.loads), [
      order.first,
      order.later,
    ]);
    assert.equal(
      Object.hasOwn(run.persisted.inContext, "skill:shared/common"),
      true,
    );
    assert.equal(
      Object.hasOwn(run.persisted.inContext, `skill:${order.first}/main`),
      true,
    );
    assert.equal(
      Object.hasOwn(run.persisted.inContext, `skill:${order.second}/main`),
      false,
    );
    assert.equal(
      Object.hasOwn(run.persisted.inContext, "skill:gamma/tiny"),
      true,
    );
    assert.equal(run.finalScore.itemCount, 3);
    assert.equal(run.finalScore.tokensUsed, 20);
    assert.equal(run.finalScore.display, "51.5");

    // Initial instructions reflect actual loaded items and waiting belt within
    // the single-line budget without leaking internal waiting details.
    assert.ok(run.instructions.length <= 250, run.instructions);
    assert.doesNotMatch(run.instructions, /[\r\n]/);
    assert.match(
      run.instructions,
      new RegExp(`Not loaded: ${order.second} \\(waiting\\)`),
    );
    assert.match(run.instructions, /Already loaded:/);
    assert.match(run.instructions, /shared\/common/);
    assert.match(run.instructions, new RegExp(`${order.first}/main`));
    assert.match(run.instructions, /gamma\/tiny/);
    assert.doesNotMatch(run.instructions, new RegExp(`${order.second}/main`));
    assert.doesNotMatch(run.instructions, /86\.5|Strong warning/);

    // Automatic load events do not count toward the star reminder.
    assert.equal(run.recordedBatch.length, 2);
    assert.ok(run.recordedBatch.every((event) => event.cause === "automatic"));
    assert.equal(run.reminderResult.counted, false);
    assert.equal(run.reminderResult.message, null);
    assert.equal(run.reminderAfter.uses, run.reminderBefore.uses);
  });
}
