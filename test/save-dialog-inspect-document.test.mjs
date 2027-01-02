import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSaveQuestionPageLifecycle } from "../packages/picker/src/save-question-page-lifecycle.ts";
import { SAVE_DIALOG_PREVIEW_ACTION } from "../packages/picker/src/save-dialog-preview.ts";
import { SAVE_QUESTION_ACTION } from "../packages/picker/src/save-belt-screen.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";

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

function memoryFile(writes) {
  let content;
  return {
    async read() {
      return content;
    },
    async replace(value) {
      writes.push(value);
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

function previewValues(name, selected) {
  return {
    action: [SAVE_DIALOG_PREVIEW_ACTION],
    name: [name],
    selected,
  };
}

function saveValues(name, selected) {
  return {
    action: [SAVE_QUESTION_ACTION],
    choice: ["save"],
    name: [name],
    selected,
  };
}

async function runPendingQuestion(run) {
  const raw = await mkdtemp(join(tmpdir(), "save-dialog-preview-"));
  const root = await realpath(raw);
  const writes = [];
  const preferenceWrites = [];
  const library = {
    root,
    async put(text, origin) {
      writes.push({ text, origin });
      const belt = JSON.parse(text);
      return {
        status: "stored",
        entry: {
          id: belt.name,
          origin,
          storedAt: "",
          name: belt.name,
          version: belt.version,
          text,
        },
      };
    },
  };
  try {
    const lifecycle = createSaveQuestionPageLifecycle({ library });
    const coordinator = createRoundSaveCoordinator({
      project: "preview-project",
      events: eventStore(),
      memory: openSaveMemory(memoryFile(preferenceWrites)),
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
    let settled = false;
    const pending = coordinator.record({ type: "round-end" }).finally(() => {
      settled = true;
    });
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if ((await lifecycle.page()).includes("Save a belt?")) break;
      await new Promise((resolve) => setImmediate(resolve));
    }

    const preferenceBaseline = preferenceWrites.length;
    await run({
      lifecycle,
      writes,
      preferenceWrites,
      preferenceBaseline,
      isSettled: () => settled,
      finish: pending,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("inspect the proposed document without answering or changing preferences", async () => {
  await runPendingQuestion(
    async ({
      lifecycle,
      writes,
      preferenceWrites,
      preferenceBaseline,
      isSettled,
      finish,
    }) => {
      const preview = lifecycle.actions[SAVE_DIALOG_PREVIEW_ACTION];
      const result = await preview(previewValues("edited-belt", ["0", "1"]));
      assert.match(result.main, /edited-belt/);
      assert.match(result.main, /check_links/);
      assert.match(result.main, /Preview file/);
      assert.equal(isSettled(), false);
      assert.equal(writes.length, 0);
      assert.equal(preferenceWrites.length, preferenceBaseline);

      const invalid = await preview(previewValues("bad/name", ["0"]));
      assert.match(invalid.main, /bad\/name/);
      assert.match(invalid.main, /Preview has errors/);
      assert.equal(isSettled(), false);
      assert.equal(writes.length, 0);

      const corrected = await preview(previewValues("corrected-belt", ["0"]));
      assert.match(corrected.main, /corrected-belt/);
      assert.match(corrected.main, /site-check/);
      assert.match(
        corrected.main,
        /name="selected" value="1" aria-describedby/,
      );
      assert.doesNotMatch(corrected.main, /&quot;server&quot;/);
      assert.equal(isSettled(), false);
      assert.equal(writes.length, 0);
      assert.equal(preferenceWrites.length, preferenceBaseline);

      await lifecycle.actions[SAVE_QUESTION_ACTION](
        saveValues("corrected-belt", ["0"]),
      );
      await finish;
      assert.equal(writes.length, 1);
      assert.equal(JSON.parse(writes[0].text).name, "corrected-belt");
      assert.equal(JSON.parse(writes[0].text).items.length, 1);
    },
  );
});

test("Not now and closing remain available after preview", async (t) => {
  await t.test("Not now", async () => {
    await runPendingQuestion(
      async ({
        lifecycle,
        writes,
        preferenceWrites,
        preferenceBaseline,
        finish,
      }) => {
        await lifecycle.actions[SAVE_DIALOG_PREVIEW_ACTION](
          previewValues("look-only", ["0"]),
        );
        await lifecycle.actions[SAVE_QUESTION_ACTION]({
          action: [SAVE_QUESTION_ACTION],
          choice: ["not-now"],
          name: ["look-only"],
          selected: ["0"],
        });
        await finish;
        assert.equal(writes.length, 0);
        assert.equal(preferenceWrites.length, preferenceBaseline);
      },
    );
  });
  await t.test("close", async () => {
    await runPendingQuestion(
      async ({
        lifecycle,
        writes,
        preferenceWrites,
        preferenceBaseline,
        finish,
      }) => {
        await lifecycle.actions[SAVE_DIALOG_PREVIEW_ACTION](
          previewValues("look-only", ["0"]),
        );
        lifecycle.close();
        await finish;
        assert.equal(writes.length, 0);
        assert.equal(preferenceWrites.length, preferenceBaseline);
        assert.match(await lifecycle.page(), /Nothing was saved/);
      },
    );
  });
});
