import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import {
  BACK_TO_SKIPPED_CONTEXT_SIZES_ACTION,
  EDIT_SKIPPED_CONTEXT_SIZE_ACTION,
  SAVE_CONTEXT_SIZE_ACTION,
  SKIP_CONTEXT_SIZE_ACTION,
  createSkippedContextReturn,
} from "../packages/picker/src/context-answer-skipped-return.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function memoryFile(initial) {
  let content = initial;
  const writes = [];
  let failRead = false;
  let failReplace = false;
  return {
    get content() {
      return content;
    },
    get writes() {
      return writes;
    },
    set failRead(value) {
      failRead = value;
    },
    set failReplace(value) {
      failReplace = value;
    },
    async read() {
      if (failRead) {
        throw new Error("EIO: cannot read settings");
      }
      return content;
    },
    async replace(text) {
      if (failReplace) {
        throw new Error("EIO: disk full");
      }
      writes.push(text);
      content = text;
    },
  };
}

function pairKey(agent, model) {
  return JSON.stringify([agent, model]);
}

test("lists only skipped pairs, separates unanswered pairs, and never writes while browsing", async () => {
  const file = memoryFile(
    JSON.stringify({
      [pairKey("codex", "shared-model")]: "skipped",
      [pairKey("claude", "shared-model")]: "skipped",
      [pairKey("gemini", "saved-model")]: 64_000,
    }),
  );
  const store = openContextSizes(file);
  const controller = createSkippedContextReturn({
    keys: [
      { agent: "codex", model: "shared-model" },
      { agent: "gemini", model: "unasked-model" },
      { agent: "claude", model: "shared-model" },
      { agent: "gemini", model: "saved-model" },
      // Duplicate skipped key should appear only once.
      { agent: "codex", model: "shared-model" },
    ],
    store,
  });

  const opened = await controller.open();
  assert.equal(opened.mode, "list");
  assert.equal(opened.problem, null);
  assert.equal(opened.changedElsewhere, false);
  assert.equal(opened.activeIndex, 0);
  assert.deepEqual(opened.activeKey, { agent: "codex", model: "shared-model" });
  assert.deepEqual(
    opened.entries.map((entry) => entry.key),
    [
      { agent: "codex", model: "shared-model" },
      { agent: "claude", model: "shared-model" },
    ],
  );
  assert.deepEqual(opened.unansweredKeys, [
    { agent: "gemini", model: "unasked-model" },
  ]);
  assert.equal(opened.estimate, true);
  assert.equal(opened.freeSpaceLabel, "Free space not known");
  assert.equal(file.writes.length, 0);

  const html = renderNodes(opened.view.body);
  assert.match(html, /codex/);
  assert.match(html, /claude/);
  assert.match(html, /shared-model/);
  assert.match(html, /Free space not known/);
  assert.match(html, /1 unanswered/);
  assert.doesNotMatch(html, /saved-model/);
  assert.doesNotMatch(html, /unasked-model/);
  assert.match(html, new RegExp(EDIT_SKIPPED_CONTEXT_SIZE_ACTION));

  // Selecting an unanswered pair is refused and does not consume its question.
  const refusedUnasked = await controller.select({
    agent: "gemini",
    model: "unasked-model",
  });
  assert.equal(refusedUnasked.mode, "list");
  assert.match(refusedUnasked.problem ?? "", /not currently marked Not sure/i);
  assert.deepEqual(
    await store.get({ agent: "gemini", model: "unasked-model" }),
    {
      state: "unasked",
    },
  );
  assert.equal(file.writes.length, 0);

  // Selecting a saved pair is also refused without writes.
  const refusedSet = await controller.select({
    agent: "gemini",
    model: "saved-model",
  });
  assert.equal(refusedSet.mode, "list");
  assert.match(refusedSet.problem ?? "", /not currently marked Not sure/i);
  assert.equal(file.writes.length, 0);

  // Opening and backing out of a skipped pair never consumes it or unanswered pairs.
  const editing = await controller.select({
    agent: "codex",
    model: "shared-model",
  });
  assert.equal(editing.mode, "editing");
  assert.equal(editing.view.title, "Set context size");
  assert.deepEqual(editing.activeKey, {
    agent: "codex",
    model: "shared-model",
  });
  const editHtml = renderNodes(editing.view.body);
  assert.match(editHtml, /name="action" value="save-context-size"/);
  assert.match(editHtml, /name="action" value="skip-context-size"/);
  assert.match(editHtml, /name="agent" value="codex"/);
  assert.match(editHtml, /name="model" value="shared-model"/);
  assert.match(editHtml, /Free space not known/);
  assert.match(editHtml, new RegExp(BACK_TO_SKIPPED_CONTEXT_SIZES_ACTION));

  const returned = await controller.back();
  assert.equal(returned.mode, "list");
  assert.equal(returned.entries.length, 2);
  assert.equal(file.writes.length, 0);
  assert.deepEqual(
    await store.get({ agent: "gemini", model: "unasked-model" }),
    {
      state: "unasked",
    },
  );
});

test("distinguishes equal model names across different agents", async () => {
  const file = memoryFile(
    JSON.stringify({
      [pairKey("codex", "gpt-shared")]: "skipped",
      [pairKey("claude", "gpt-shared")]: "skipped",
    }),
  );
  const store = openContextSizes(file);
  const controller = createSkippedContextReturn({
    keys: [
      { agent: "codex", model: "gpt-shared" },
      { agent: "claude", model: "gpt-shared" },
    ],
    store,
  });

  await controller.open();
  const editClaude = await controller.handle({
    action: [EDIT_SKIPPED_CONTEXT_SIZE_ACTION],
    agent: ["claude"],
    model: ["gpt-shared"],
  });
  assert.equal(editClaude.mode, "editing");
  assert.equal(editClaude.activeIndex, 1);
  assert.deepEqual(editClaude.activeKey, {
    agent: "claude",
    model: "gpt-shared",
  });

  // Submitting codex's key while editing claude's entry must be refused.
  const wrongAgent = await controller.handle({
    action: [SAVE_CONTEXT_SIZE_ACTION],
    agent: ["codex"],
    model: ["gpt-shared"],
    tokens: ["32000"],
  });
  assert.equal(wrongAgent.mode, "editing");
  assert.match(wrongAgent.problem ?? "", /does not match/i);
  assert.equal(file.writes.length, 0);

  // Saving claude's pair leaves codex's pair skipped.
  const savedClaude = await controller.handle({
    action: [SAVE_CONTEXT_SIZE_ACTION],
    agent: ["claude"],
    model: ["gpt-shared"],
    tokens: ["128000"],
  });
  assert.equal(savedClaude.mode, "list");
  assert.equal(savedClaude.estimate, true);
  assert.equal(
    savedClaude.freeSpaceLabel,
    "Free space: 128000 tokens (estimate)",
  );
  assert.deepEqual(
    savedClaude.entries.map((entry) => entry.key),
    [{ agent: "codex", model: "gpt-shared" }],
  );
  assert.equal(savedClaude.activeIndex, 0);
  assert.deepEqual(savedClaude.activeKey, {
    agent: "codex",
    model: "gpt-shared",
  });

  assert.deepEqual(await store.get({ agent: "claude", model: "gpt-shared" }), {
    state: "set",
    tokens: 128_000,
  });
  assert.deepEqual(await store.get({ agent: "codex", model: "gpt-shared" }), {
    state: "skipped",
  });
});

test("preserves position when saving middle entry, skipping again, and completing final pair", async () => {
  const file = memoryFile(
    JSON.stringify({
      [pairKey("agent-a", "m1")]: "skipped",
      [pairKey("agent-b", "m2")]: "skipped",
      [pairKey("agent-c", "m3")]: "skipped",
    }),
  );
  const store = openContextSizes(file);
  const controller = createSkippedContextReturn({
    keys: [
      { agent: "agent-a", model: "m1" },
      { agent: "agent-b", model: "m2" },
      { agent: "agent-c", model: "m3" },
    ],
    store,
  });

  await controller.open();

  // Edit middle entry (index 1) and skip again -> stays at index 1.
  await controller.select({ agent: "agent-b", model: "m2" });
  const skippedAgain = await controller.handle({
    action: [SKIP_CONTEXT_SIZE_ACTION],
    agent: ["agent-b"],
    model: ["m2"],
  });
  assert.equal(skippedAgain.mode, "list");
  assert.equal(skippedAgain.entries.length, 3);
  assert.equal(skippedAgain.activeIndex, 1);
  assert.deepEqual(skippedAgain.activeKey, { agent: "agent-b", model: "m2" });
  assert.equal(skippedAgain.freeSpaceLabel, "Free space not known");

  // Save middle entry (index 1) -> remaining [a, c], activeIndex stays 1 (now agent-c).
  await controller.select({ agent: "agent-b", model: "m2" });
  const savedMiddle = await controller.handle({
    action: [SAVE_CONTEXT_SIZE_ACTION],
    agent: ["agent-b"],
    model: ["m2"],
    tokens: ["32000"],
  });
  assert.equal(savedMiddle.mode, "list");
  assert.deepEqual(
    savedMiddle.entries.map((entry) => entry.key),
    [
      { agent: "agent-a", model: "m1" },
      { agent: "agent-c", model: "m3" },
    ],
  );
  assert.equal(savedMiddle.activeIndex, 1);
  assert.deepEqual(savedMiddle.activeKey, { agent: "agent-c", model: "m3" });
  assert.equal(
    savedMiddle.freeSpaceLabel,
    "Free space: 32000 tokens (estimate)",
  );

  // Save last remaining entry (index 1) -> remaining [a], activeIndex clamps to 0.
  await controller.select({ agent: "agent-c", model: "m3" });
  const savedLast = await controller.handle({
    action: [SAVE_CONTEXT_SIZE_ACTION],
    agent: ["agent-c"],
    model: ["m3"],
    tokens: ["48000"],
  });
  assert.equal(savedLast.mode, "list");
  assert.deepEqual(
    savedLast.entries.map((entry) => entry.key),
    [{ agent: "agent-a", model: "m1" }],
  );
  assert.equal(savedLast.activeIndex, 0);
  assert.deepEqual(savedLast.activeKey, { agent: "agent-a", model: "m1" });

  // Complete the final skipped pair.
  await controller.select({ agent: "agent-a", model: "m1" });
  const completed = await controller.handle({
    action: [SAVE_CONTEXT_SIZE_ACTION],
    agent: ["agent-a"],
    model: ["m1"],
    tokens: ["64000"],
  });
  assert.equal(completed.mode, "complete");
  assert.equal(completed.entries.length, 0);
  assert.equal(completed.activeIndex, null);
  assert.equal(completed.activeKey, null);
  assert.equal(completed.estimate, true);
  assert.equal(completed.freeSpaceLabel, "Free space: 64000 tokens (estimate)");
  assert.match(renderNodes(completed.view.body), /No skipped pairs remain/i);
});

test("detects an answer changed elsewhere while editing without overwriting it", async () => {
  const file = memoryFile(
    JSON.stringify({
      [pairKey("codex", "m1")]: "skipped",
      [pairKey("claude", "m2")]: "skipped",
    }),
  );
  const store = openContextSizes(file);
  const otherWriter = openContextSizes(file);
  const controller = createSkippedContextReturn({
    keys: [
      { agent: "codex", model: "m1" },
      { agent: "claude", model: "m2" },
    ],
    store,
  });

  await controller.open();
  await controller.select({ agent: "codex", model: "m1" });

  // Another process/tab sets codex/m1 while the edit form is open.
  await otherWriter.set({ agent: "codex", model: "m1" }, 96_000);
  const writesBeforeConflict = file.writes.length;

  const conflict = await controller.handle({
    action: [SAVE_CONTEXT_SIZE_ACTION],
    agent: ["codex"],
    model: ["m1"],
    tokens: ["32000"],
  });
  assert.equal(conflict.mode, "list");
  assert.equal(conflict.changedElsewhere, true);
  assert.match(conflict.problem ?? "", /changed elsewhere/i);
  assert.equal(conflict.estimate, true);
  assert.equal(conflict.freeSpaceLabel, "Free space: 96000 tokens (estimate)");
  assert.equal(file.writes.length, writesBeforeConflict);
  assert.deepEqual(await store.get({ agent: "codex", model: "m1" }), {
    state: "set",
    tokens: 96_000,
  });
  assert.deepEqual(
    conflict.entries.map((entry) => entry.key),
    [{ agent: "claude", model: "m2" }],
  );
  assert.equal(conflict.activeIndex, 0);
  assert.deepEqual(conflict.activeKey, { agent: "claude", model: "m2" });

  // Also detects when skip-context-size collides with an external change.
  await controller.select({ agent: "claude", model: "m2" });
  await otherWriter.set({ agent: "claude", model: "m2" }, 128_000);
  const skipConflict = await controller.handle({
    action: [SKIP_CONTEXT_SIZE_ACTION],
    agent: ["claude"],
    model: ["m2"],
  });
  assert.equal(skipConflict.mode, "complete");
  assert.equal(skipConflict.changedElsewhere, true);
  assert.match(skipConflict.problem ?? "", /changed elsewhere/i);
  assert.equal(
    skipConflict.freeSpaceLabel,
    "Free space: 128000 tokens (estimate)",
  );
  assert.deepEqual(await store.get({ agent: "claude", model: "m2" }), {
    state: "set",
    tokens: 128_000,
  });
});

test("conditional save and skip keep a competing write made before the locked check", async () => {
  const file = memoryFile(
    JSON.stringify({
      [pairKey("codex", "m1")]: "skipped",
      [pairKey("claude", "m2")]: "skipped",
    }),
  );
  let competingWrite = null;
  const lockedFile = {
    read: () => file.read(),
    replace: (text) => file.replace(text),
    async withLock(operation) {
      if (competingWrite !== null) {
        const { key, value } = competingWrite;
        competingWrite = null;
        const contents = JSON.parse(file.content);
        contents[pairKey(key.agent, key.model)] = value;
        await file.replace(JSON.stringify(contents));
      }
      return operation();
    },
  };
  const store = openContextSizes(lockedFile);
  const controller = createSkippedContextReturn({
    keys: [
      { agent: "codex", model: "m1" },
      { agent: "claude", model: "m2" },
    ],
    store,
  });

  await controller.open();
  await controller.select({ agent: "codex", model: "m1" });
  competingWrite = {
    key: { agent: "codex", model: "m1" },
    value: 5_000,
  };
  const saveConflict = await controller.handle({
    action: [SAVE_CONTEXT_SIZE_ACTION],
    agent: ["codex"],
    model: ["m1"],
    tokens: ["7000"],
  });
  assert.equal(saveConflict.changedElsewhere, true);
  assert.match(saveConflict.problem ?? "", /changed elsewhere to 5000 tokens/i);
  assert.deepEqual(await store.get({ agent: "codex", model: "m1" }), {
    state: "set",
    tokens: 5_000,
  });

  await controller.select({ agent: "claude", model: "m2" });
  competingWrite = {
    key: { agent: "claude", model: "m2" },
    value: 9_000,
  };
  const skipConflict = await controller.handle({
    action: [SKIP_CONTEXT_SIZE_ACTION],
    agent: ["claude"],
    model: ["m2"],
  });
  assert.equal(skipConflict.changedElsewhere, true);
  assert.match(skipConflict.problem ?? "", /changed elsewhere to 9000 tokens/i);
  assert.deepEqual(await store.get({ agent: "claude", model: "m2" }), {
    state: "set",
    tokens: 9_000,
  });
});

test("keeps edit view and prior skipped state when storage fails", async () => {
  const file = memoryFile(
    JSON.stringify({
      [pairKey("codex", "m1")]: "skipped",
      [pairKey("claude", "m2")]: "skipped",
    }),
  );
  const store = openContextSizes(file);
  const controller = createSkippedContextReturn({
    keys: [
      { agent: "codex", model: "m1" },
      { agent: "claude", model: "m2" },
    ],
    store,
  });

  await controller.open();
  await controller.select({ agent: "codex", model: "m1" });
  const contentBefore = file.content;

  file.failReplace = true;
  const failedSave = await controller.handle({
    action: [SAVE_CONTEXT_SIZE_ACTION],
    agent: ["codex"],
    model: ["m1"],
    tokens: ["32000"],
  });
  assert.equal(failedSave.mode, "editing");
  assert.match(failedSave.problem ?? "", /could not save/i);
  assert.deepEqual(failedSave.saved, { state: "skipped" });
  assert.equal(failedSave.freeSpaceLabel, "Free space not known");
  assert.equal(file.content, contentBefore);
  assert.equal(failedSave.view.title, "Set context size");

  const failedSkip = await controller.handle({
    action: [SKIP_CONTEXT_SIZE_ACTION],
    agent: ["codex"],
    model: ["m1"],
  });
  assert.equal(failedSkip.mode, "editing");
  assert.match(failedSkip.problem ?? "", /could not save/i);
  assert.deepEqual(failedSkip.saved, { state: "skipped" });
  assert.equal(file.content, contentBefore);

  // Reading failure returns unavailable without mutating stored data.
  file.failReplace = false;
  file.failRead = true;
  const failedRead = await controller.open();
  assert.equal(failedRead.mode, "unavailable");
  assert.match(failedRead.problem ?? "", /could not read/i);
  assert.equal(file.content, contentBefore);

  // Recovery after storage works again.
  file.failRead = false;
  const recovered = await controller.open();
  assert.equal(recovered.mode, "list");
  assert.equal(recovered.entries.length, 2);
});

test("rejects invalid actions, invalid token digits, and closed-form submits without side effects", async () => {
  const file = memoryFile(
    JSON.stringify({
      [pairKey("codex", "m1")]: "skipped",
    }),
  );
  const store = openContextSizes(file);
  const controller = createSkippedContextReturn({
    keys: [{ agent: "codex", model: "m1" }],
    store,
  });

  await controller.open();
  // Save submitted while still on list view is refused.
  const saveOnList = await controller.handle({
    action: [SAVE_CONTEXT_SIZE_ACTION],
    agent: ["codex"],
    model: ["m1"],
    tokens: ["32000"],
  });
  assert.equal(saveOnList.mode, "list");
  assert.match(saveOnList.problem ?? "", /no skipped context size/i);
  assert.equal(file.writes.length, 0);

  await controller.select({ agent: "codex", model: "m1" });
  for (const tokens of ["abc", "999", "100000001", "12.5", ""]) {
    const invalid = await controller.handle({
      action: [SAVE_CONTEXT_SIZE_ACTION],
      agent: ["codex"],
      model: ["m1"],
      tokens: [tokens],
    });
    assert.equal(invalid.mode, "editing");
    assert.ok(invalid.problem !== null);
    assert.equal(invalid.view.announcement, invalid.problem);
    assert.equal(file.writes.length, 0);
  }

  const unknownAction = await controller.handle({
    action: ["delete-context-size"],
    agent: ["codex"],
    model: ["m1"],
  });
  assert.equal(unknownAction.mode, "editing");
  assert.match(unknownAction.problem ?? "", /unknown/i);
  assert.equal(file.writes.length, 0);

  // Back action from handle returns to list without writing.
  const back = await controller.handle({
    action: [BACK_TO_SKIPPED_CONTEXT_SIZES_ACTION],
  });
  assert.equal(back.mode, "list");
  assert.equal(back.entries.length, 1);
  assert.equal(file.writes.length, 0);
});
