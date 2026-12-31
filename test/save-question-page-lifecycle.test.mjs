import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";
import { createSaveQuestionPageLifecycle } from "../packages/picker/src/save-question-page-lifecycle.ts";
import { SAVE_QUESTION_ACTION } from "../packages/picker/src/save-belt-screen.ts";

const skill = {
  kind: "skill",
  name: "site-check",
  repo: "github.com/example/skills",
  path: "skills/site-check",
  commit: "a".repeat(40),
};
const tool = {
  kind: "tool",
  server: "site-tools",
  package: "npm:@example/site-tools@1.2.3",
  tools: [{ name: "check_links", fingerprint: `sha256:${"1".repeat(64)}` }],
};

function memoryFile() {
  let content;
  return {
    async read() {
      return content;
    },
    async replace(value) {
      content = value;
    },
  };
}

function eventStore() {
  const events = [];
  let round = 1;
  let sequence = 0;
  return {
    async record(input) {
      sequence += 1;
      const stored = {
        ...input,
        time: new Date(Date.UTC(2026, 11, 30, 12, 0, sequence)).toISOString(),
        round,
      };
      events.push(stored);
      if (input.type === "round-end") round += 1;
      return stored;
    },
    list() {
      return [...events];
    },
  };
}

function fakeLibrary(root) {
  const writes = [];
  const names = new Set();
  return {
    root,
    writes,
    async put(text, origin) {
      const belt = JSON.parse(text);
      writes.push({ belt, origin });
      if (names.has(belt.name)) {
        return {
          status: "exists",
          entry: { id: belt.name, name: belt.name, origin, text },
        };
      }
      names.add(belt.name);
      return {
        status: "stored",
        entry: { id: belt.name, name: belt.name, origin, text },
      };
    },
  };
}

function values(name, selected = ["0"], choice = "save") {
  return {
    action: [SAVE_QUESTION_ACTION],
    choice: [choice],
    name: [name],
    selected,
  };
}

async function openQuestion(lifecycle, project = "test-project") {
  const events = eventStore();
  const coordinator = createRoundSaveCoordinator({
    project,
    events,
    memory: openSaveMemory(memoryFile()),
    beltItems: () => [],
    candidates: () => [
      { ref: { kind: "skill", id: "skill:site-check" }, item: skill },
      { ref: { kind: "tool", id: "tool:check_links" }, item: tool },
    ],
    job: () => "Check web links",
    present: lifecycle.present,
    onAnswer: lifecycle.onAnswer,
  });
  await coordinator.record({
    type: "load",
    item: { kind: "skill", id: "skill:site-check" },
    cause: "user",
  });
  await coordinator.record({
    type: "use",
    item: { kind: "skill", id: "skill:site-check" },
  });
  await coordinator.record({
    type: "load",
    item: { kind: "tool", id: "tool:check_links" },
    cause: "user",
  });
  await coordinator.record({ type: "round-end" });
  const waiting = coordinator.record({ type: "round-end" });
  await new Promise((resolve) => setImmediate(resolve));
  return { waiting };
}

async function withTempLibrary(run) {
  const raw = await mkdtemp(join(tmpdir(), "save-question-page-"));
  const root = await realpath(raw);
  try {
    await run(fakeLibrary(root));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("page reads preserve the pending form and used-item defaults", async () => {
  await withTempLibrary(async (library) => {
    const lifecycle = createSaveQuestionPageLifecycle({ library });
    const { waiting } = await openQuestion(lifecycle);
    const first = await lifecycle.page();
    const second = await lifecycle.page();
    assert.equal(second, first);
    assert.match(first, /name="selected" value="0" checked/);
    assert.doesNotMatch(first, /name="selected" value="1" checked/);
    assert.equal(library.writes.length, 0);

    const accepted = lifecycle.actions[SAVE_QUESTION_ACTION](
      values("useful-belt", ["0", "1"]),
    );
    await accepted;
    await waiting;
    assert.equal(library.writes.length, 1);
    assert.equal(library.writes[0].origin, "saved");
    assert.equal(library.writes[0].belt.items.length, 2);
    assert.match(await lifecycle.page(), /The belt was saved/);
  });
});

test("corrections and simultaneous submissions resolve one visible answer", async () => {
  await withTempLibrary(async (library) => {
    const lifecycle = createSaveQuestionPageLifecycle({ library });
    const { waiting } = await openQuestion(lifecycle);
    const submit = lifecycle.actions[SAVE_QUESTION_ACTION];
    const first = submit(values("invalid/name"));
    const concurrent = submit(values("must-not-be-delivered"));
    const [correction, concurrentCorrection] = await Promise.all([
      first,
      concurrent,
    ]);
    assert.equal(concurrentCorrection.main, correction.main);
    assert.match(correction.main, /invalid\/name/);
    assert.equal(library.writes.length, 0);

    await submit(values("corrected-belt", ["0"]));
    await waiting;
    assert.deepEqual(
      library.writes.map(({ belt }) => belt.name),
      ["corrected-belt"],
    );
    assert.equal(library.writes[0].belt.items.length, 1);
  });
});

test("simultaneous save submissions both return the saved view", async () => {
  await withTempLibrary(async (library) => {
    const lifecycle = createSaveQuestionPageLifecycle({ library });
    const { waiting } = await openQuestion(lifecycle);
    const submit = lifecycle.actions[SAVE_QUESTION_ACTION];
    const first = submit(values("double-click-belt"));
    const concurrent = submit(values("must-not-be-delivered"));
    const [saved, concurrentSaved] = await Promise.all([first, concurrent]);

    assert.equal(concurrentSaved.main, saved.main);
    assert.match(saved.main, /The belt was saved/);
    await waiting;
    assert.equal(library.writes.length, 1);
    assert.equal(library.writes[0].belt.name, "double-click-belt");
  });
});

test("not now, project opt-out, and page close never save", async (t) => {
  await t.test("not now", async () => {
    await withTempLibrary(async (library) => {
      const lifecycle = createSaveQuestionPageLifecycle({ library });
      const { waiting } = await openQuestion(lifecycle, "not-now-project");
      await lifecycle.actions[SAVE_QUESTION_ACTION](
        values("ignored", [], "not-now"),
      );
      await waiting;
      assert.equal(library.writes.length, 0);
      assert.match(await lifecycle.page(), /Nothing was saved/);
    });
  });
  await t.test("project opt-out", async () => {
    await withTempLibrary(async (library) => {
      const lifecycle = createSaveQuestionPageLifecycle({ library });
      const { waiting } = await openQuestion(lifecycle, "opt-out-project");
      await lifecycle.actions[SAVE_QUESTION_ACTION](
        values("ignored", [], "never-in-project"),
      );
      await waiting;
      assert.equal(library.writes.length, 0);
      assert.match(await lifecycle.page(), /turned off for this project/);
    });
  });
  await t.test("closing the page controller", async () => {
    await withTempLibrary(async (library) => {
      const lifecycle = createSaveQuestionPageLifecycle({ library });
      const { waiting } = await openQuestion(lifecycle, "closed-project");
      lifecycle.close();
      await waiting;
      assert.equal(library.writes.length, 0);
      assert.match(await lifecycle.page(), /Nothing was saved/);
      const late = await lifecycle.actions[SAVE_QUESTION_ACTION](
        values("late-save"),
      );
      assert.match(late.main, /Nothing was saved/);
    });
  });
});
