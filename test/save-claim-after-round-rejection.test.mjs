import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";
import { nodeCacheFile } from "../packages/core/src/search-cache.ts";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";

const project = "example-project";
const candidates = ["outline", "review", "spellcheck"].map((name) => ({
  ref: { kind: "skill", id: name },
  item: {
    kind: "skill",
    name,
    repo: "github.com/example/skills",
    path: `skills/${name}`,
    commit: "a".repeat(40),
  },
}));
const [outline, review, spellcheck] = candidates.map(({ ref }) => ref);
const roundEnd = { type: "round-end" };
const expectedQuestion = {
  eligible: [outline, review],
  rows: [
    { ref: outline, checked: false },
    { ref: review, checked: true },
  ],
};

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "round-retry-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const memoryPath = join(root, "memory.json");
  const presented = [];
  const lookup = t.mock.fn(() => candidates);
  let tick = 0;

  async function open() {
    const files = nodeEventFiles();
    if (process.platform === "win32") {
      // The temporary directory needs no POSIX mode check on Windows.
      files.mkdir = (dir) => mkdir(dir, { recursive: true });
    }
    const events = await openSessionEvents({
      root: join(root, "events"),
      sessionId: "example-session",
      files,
      now: () => new Date(Date.UTC(2026, 11, 31, 12, 0, tick++)),
    });
    const memory = openSaveMemory(nodeCacheFile(memoryPath));
    const coordinator = createRoundSaveCoordinator({
      project,
      events,
      memory,
      beltItems: () => [],
      candidates: lookup,
      present(question, eligible) {
        presented.push({
          eligible,
          rows: question.items.map(({ ref, checked }) => ({ ref, checked })),
        });
        return { choice: "not-now" };
      },
    });
    return { coordinator, files, memory };
  }

  return { open, lookup, presented, memoryFile: nodeCacheFile(memoryPath) };
}

function rounds(coordinator) {
  return coordinator
    .list()
    .filter((event) => event.type === "round-end")
    .map((event) => event.round);
}

async function startSecondRound(
  coordinator,
  { automatic, single, unload } = {},
) {
  await coordinator.record({ type: "load", item: review, cause: "user" });
  if (!single) {
    await coordinator.record({ type: "load", item: outline, cause: "user" });
  }
  if (automatic) {
    await coordinator.record({
      type: "load",
      item: spellcheck,
      cause: "automatic",
    });
    await coordinator.record({ type: "use", item: spellcheck });
  }
  await coordinator.record(roundEnd);
  if (unload) await coordinator.record({ type: "unload", item: outline });
  await coordinator.record({ type: "use", item: review });
  assert.deepEqual(rounds(coordinator), [1]);
}

async function assertNoRepeat(fx, coordinator, reason, expected) {
  const skipped = { status: "skipped", reason };
  assert.deepEqual(rounds(coordinator), [1, 2]);
  assert.deepEqual(fx.presented, expected);
  assert.deepEqual(await coordinator.check(), skipped);

  const { coordinator: resumed, memory } = await fx.open();
  assert.deepEqual(resumed.list(), coordinator.list());
  const decision = await memory.shouldAsk({
    project,
    events: resumed.list(),
    beltItems: [],
  });
  assert.deepEqual(decision, {
    ask: false,
    reason,
    items: reason === "too-few" ? [review] : [outline, review],
  });
  assert.deepEqual(await resumed.check(), skipped);
  await resumed.record(roundEnd);
  assert.deepEqual(rounds(resumed), [1, 2, 3]);
  assert.deepEqual((await fx.open()).coordinator.list(), resumed.list());
  assert.deepEqual(fx.presented, expected);
}

for (const scenario of [
  { name: "two user additions", reason: "already-asked" },
  {
    name: "a used automatic addition alongside two user additions",
    automatic: true,
    reason: "already-asked",
  },
  { name: "one user addition", single: true, reason: "too-few" },
  {
    name: "one user addition and one automatic addition",
    single: true,
    automatic: true,
    reason: "too-few",
  },
  {
    name: "one eligible item left after unloading",
    unload: true,
    automatic: true,
    reason: "too-few",
  },
  {
    name: "a project opt-out",
    optedOut: true,
    automatic: true,
    reason: "opted-out",
  },
]) {
  test(`retrying a rejected second round with ${scenario.name}`, async (t) => {
    const fx = await fixture(t);
    const { coordinator, files, memory } = await fx.open();
    if (scenario.optedOut) await memory.optOut(project);
    const initialMemory = await fx.memoryFile.read();
    await startSecondRound(coordinator, scenario);
    const before = coordinator.list();
    assert.deepEqual(fx.presented, []);

    const evaluate = t.mock.method(memory, "shouldAsk");
    t.mock.method(
      files,
      "append",
      async (_path, text) => {
        const event = JSON.parse(text);
        assert.equal(event.type, "round-end");
        assert.equal(event.round, 2);
        throw new Error("round rejected before append");
      },
      { times: 1 },
    );
    await assert.rejects(
      coordinator.record(roundEnd),
      /round rejected before append/,
    );
    assert.equal(evaluate.mock.callCount(), 0);
    assert.deepEqual(coordinator.list(), before);
    assert.deepEqual((await fx.open()).coordinator.list(), before);
    assert.deepEqual(await coordinator.check(), {
      status: "skipped",
      reason: scenario.optedOut ? "opted-out" : "too-early",
    });
    assert.equal(fx.lookup.mock.callCount(), 0);
    assert.deepEqual(fx.presented, []);
    assert.equal(await fx.memoryFile.read(), initialMemory);

    const recorded = await coordinator.record(roundEnd);
    assert.equal(recorded.round, 2);
    const expected =
      scenario.reason === "already-asked" ? [expectedQuestion] : [];
    await assertNoRepeat(fx, coordinator, scenario.reason, expected);
    assert.equal(fx.lookup.mock.callCount(), expected.length);
    if (!expected.length) {
      assert.equal(await fx.memoryFile.read(), initialMemory);
    }
  });
}

test("failed question preparation leaves round two recorded and the set unclaimed", async (t) => {
  const fx = await fixture(t);
  const { coordinator } = await fx.open();
  await startSecondRound(coordinator);
  fx.lookup.mock.mockImplementationOnce(async () => {
    throw new Error("candidates unavailable");
  });
  await assert.rejects(coordinator.record(roundEnd), /candidates unavailable/);
  assert.deepEqual(rounds(coordinator), [1, 2]);
  assert.deepEqual(fx.presented, []);
  assert.equal(await fx.memoryFile.read(), undefined);

  const { coordinator: resumed, memory } = await fx.open();
  assert.deepEqual(resumed.list(), coordinator.list());
  assert.deepEqual(
    await memory.shouldAsk({ project, events: resumed.list(), beltItems: [] }),
    {
      ask: true,
      reason: "ask",
      items: [outline, review],
    },
  );
  assert.deepEqual(await resumed.check(), {
    status: "presented",
    items: [outline, review],
    optedOut: false,
  });
  await assertNoRepeat(fx, resumed, "already-asked", [expectedQuestion]);
  assert.equal(fx.lookup.mock.callCount(), 2);
});
