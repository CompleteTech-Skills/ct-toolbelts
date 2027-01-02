import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import {
  CANCEL_CONTEXT_ANSWER_COPY_ACTION,
  SAVE_CONTEXT_SIZE_ACTION,
  SKIP_CONTEXT_SIZE_ACTION,
  USE_CONTEXT_ANSWER_DRAFT_ACTION,
  createContextAnswerCopyReview,
} from "../packages/picker/src/context-answer-copy-review.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function memoryFile(initial) {
  let text = initial === undefined ? undefined : JSON.stringify(initial);
  const writes = [];
  return {
    writes,
    async read() {
      return text;
    },
    async replace(next) {
      writes.push(next);
      text = next;
    },
  };
}

function key(agent, model) {
  return { agent, model };
}

test("never prefills from another agent and keeps explicit agent/model labels", async () => {
  const file = memoryFile({
    [JSON.stringify(["claude-code", "model-a"])]: 200_000,
    [JSON.stringify(["cursor", "model-a"])]: 64_000,
  });
  const store = openContextSizes(file);
  const review = createContextAnswerCopyReview({
    target: key("codex", "model-a"),
    sourceKeys: [key("claude-code", "model-a"), key("cursor", "model-a")],
    store,
    report: { totalWindow: null, freeSpace: null },
  });

  const state = await review.open();

  assert.equal(state.mode, "reviewing");
  assert.equal(state.draftValue, "");
  assert.equal(state.draftSourceKey, null);
  assert.equal(state.sameWindowInferred, false);
  assert.equal(state.freeSpaceLabel, "Free space not known");
  assert.equal(state.draftFreeSpaceLabel, "Free space not known");
  assert.equal(state.sources.length, 2);
  assert.equal(file.writes.length, 0);

  const rendered = renderNodes(state.view.body);
  assert.match(rendered, /codex/);
  assert.match(rendered, /model-a/);
  assert.match(rendered, /claude-code/);
  assert.match(rendered, /cursor/);
  assert.match(rendered, /200,000 tokens/);
  assert.match(rendered, /64,000 tokens/);
  assert.match(rendered, /never assumes agents share the same window/i);
  assert.match(rendered, /<input id="context-size"[^>]*value=""/);
});

test("copies one chosen differing saved value into draft without saving or altering source", async () => {
  const file = memoryFile({
    [JSON.stringify(["claude-code", "model-a"])]: 200_000,
    [JSON.stringify(["cursor", "model-a"])]: 64_000,
  });
  const store = openContextSizes(file);
  const review = createContextAnswerCopyReview({
    target: key("codex", "model-a"),
    sourceKeys: [key("claude-code", "model-a"), key("cursor", "model-a")],
    store,
    report: { totalWindow: null, freeSpace: null },
    usedTokens: 12_000,
  });

  await review.open();
  const drafted = await review.handle({
    action: [USE_CONTEXT_ANSWER_DRAFT_ACTION],
    sourceAgent: ["cursor"],
    sourceModel: ["model-a"],
    tokens: ["64000"],
  });

  assert.equal(drafted.mode, "reviewing");
  assert.equal(drafted.draftValue, "64000");
  assert.deepEqual(drafted.draftSourceKey, key("cursor", "model-a"));
  assert.equal(drafted.estimate, true);
  assert.equal(
    drafted.draftFreeSpaceLabel,
    "Free space: 52000 tokens (estimate)",
  );
  assert.equal(file.writes.length, 0);
  assert.deepEqual(await store.get(key("codex", "model-a")), {
    state: "unasked",
  });
  assert.deepEqual(await store.get(key("cursor", "model-a")), {
    state: "set",
    tokens: 64_000,
  });
  assert.deepEqual(await store.get(key("claude-code", "model-a")), {
    state: "set",
    tokens: 200_000,
  });

  const saved = await review.handle({
    action: [SAVE_CONTEXT_SIZE_ACTION],
    agent: ["codex"],
    model: ["model-a"],
    tokens: [drafted.draftValue],
  });

  assert.equal(saved.mode, "saved");
  assert.equal(file.writes.length, 1);
  assert.deepEqual(await store.get(key("codex", "model-a")), {
    state: "set",
    tokens: 64_000,
  });
  assert.equal(saved.freeSpaceLabel, "Free space: 52000 tokens (estimate)");
  assert.equal(saved.estimate, true);
  assert.deepEqual(await store.get(key("cursor", "model-a")), {
    state: "set",
    tokens: 64_000,
  });
  assert.deepEqual(await store.get(key("claude-code", "model-a")), {
    state: "set",
    tokens: 200_000,
  });
});

test("shows skipped answers as non-copyable and refuses copying them", async () => {
  const file = memoryFile({
    [JSON.stringify(["claude-code", "model-a"])]: "skipped",
    [JSON.stringify(["cursor", "model-a"])]: 128_000,
  });
  const store = openContextSizes(file);
  const review = createContextAnswerCopyReview({
    target: key("codex", "model-a"),
    sourceKeys: [key("claude-code", "model-a"), key("cursor", "model-a")],
    store,
    report: { totalWindow: null, freeSpace: null },
  });

  const opened = await review.open();
  const skippedSource = opened.sources.find(
    (item) => item.key.agent === "claude-code",
  );
  assert.ok(skippedSource);
  assert.equal(skippedSource.copyable, false);
  assert.deepEqual(skippedSource.answer, { state: "skipped" });

  const refused = await review.handle({
    action: [USE_CONTEXT_ANSWER_DRAFT_ACTION],
    sourceAgent: ["claude-code"],
    sourceModel: ["model-a"],
    tokens: ["128000"],
  });

  assert.equal(refused.mode, "reviewing");
  assert.ok(refused.problem);
  assert.equal(refused.draftValue, "");
  assert.equal(refused.draftSourceKey, null);
  assert.equal(file.writes.length, 0);
  assert.deepEqual(await store.get(key("claude-code", "model-a")), {
    state: "skipped",
  });
});

test("excludes mismatched models and refuses copying them", async () => {
  const file = memoryFile({
    [JSON.stringify(["claude-code", "model-b"])]: 200_000,
    [JSON.stringify(["cursor", "model-a"])]: 96_000,
  });
  const store = openContextSizes(file);
  const review = createContextAnswerCopyReview({
    target: key("codex", "model-a"),
    sourceKeys: [
      key("claude-code", "model-b"),
      key("cursor", "model-a"),
      key("codex", "model-a"),
    ],
    store,
    report: { totalWindow: null, freeSpace: null },
  });

  const opened = await review.open();
  assert.equal(opened.excludedMismatchCount, 1);
  assert.deepEqual(
    opened.sources.map((item) => item.key),
    [key("cursor", "model-a")],
  );

  const refused = await review.handle({
    action: [USE_CONTEXT_ANSWER_DRAFT_ACTION],
    sourceAgent: ["claude-code"],
    sourceModel: ["model-b"],
    tokens: ["200000"],
  });

  assert.ok(refused.problem);
  assert.equal(refused.draftValue, "");
  assert.equal(refused.draftSourceKey, null);
  assert.equal(file.writes.length, 0);
});

test("refuses stale copy when source value changes before selection", async () => {
  const file = memoryFile({
    [JSON.stringify(["cursor", "model-a"])]: 64_000,
  });
  const store = openContextSizes(file);
  const review = createContextAnswerCopyReview({
    target: key("codex", "model-a"),
    sourceKeys: [key("cursor", "model-a")],
    store,
    report: { totalWindow: null, freeSpace: null },
  });

  await review.open();
  await store.set(key("cursor", "model-a"), 128_000);
  const writesBefore = file.writes.length;

  const refused = await review.handle({
    action: [USE_CONTEXT_ANSWER_DRAFT_ACTION],
    sourceAgent: ["cursor"],
    sourceModel: ["model-a"],
    tokens: ["64000"],
  });

  assert.ok(refused.problem);
  assert.match(refused.problem, /changed/i);
  assert.equal(refused.draftValue, "");
  assert.equal(refused.draftSourceKey, null);
  assert.equal(file.writes.length, writesBefore);
  assert.deepEqual(refused.sources[0].answer, {
    state: "set",
    tokens: 128_000,
  });
});

test("report arriving during editing takes priority without overwriting draft or store", async () => {
  const file = memoryFile({
    [JSON.stringify(["claude-code", "model-a"])]: 200_000,
  });
  const store = openContextSizes(file);
  const review = createContextAnswerCopyReview({
    target: key("codex", "model-a"),
    sourceKeys: [key("claude-code", "model-a")],
    store,
    report: { totalWindow: null, freeSpace: null },
    usedTokens: 20_000,
  });

  await review.open();
  const drafted = await review.handle({
    action: [USE_CONTEXT_ANSWER_DRAFT_ACTION],
    sourceAgent: ["claude-code"],
    sourceModel: ["model-a"],
    tokens: ["200000"],
  });
  assert.equal(
    drafted.draftFreeSpaceLabel,
    "Free space: 180000 tokens (estimate)",
  );

  const reported = await review.updateReport({
    totalWindow: 128_000,
    freeSpace: null,
  });

  assert.equal(reported.reportTakesPriority, true);
  assert.equal(reported.freeSpaceLabel, "Free space: 108000 tokens");
  assert.equal(reported.estimate, false);
  assert.equal(reported.draftValue, "200000");
  assert.equal(
    reported.draftFreeSpaceLabel,
    "Free space: 180000 tokens (estimate)",
  );
  assert.match(reported.notice ?? "", /reported.*128,000 tokens/i);
  assert.equal(file.writes.length, 0);
  assert.deepEqual(await store.get(key("codex", "model-a")), {
    state: "unasked",
  });
  assert.deepEqual(await store.get(key("claude-code", "model-a")), {
    state: "set",
    tokens: 200_000,
  });
});

test("cancellation clears the draft without modifying target or source answers", async () => {
  const file = memoryFile({
    [JSON.stringify(["claude-code", "model-a"])]: 200_000,
  });
  const store = openContextSizes(file);
  const review = createContextAnswerCopyReview({
    target: key("codex", "model-a"),
    sourceKeys: [key("claude-code", "model-a")],
    store,
    report: { totalWindow: null, freeSpace: null },
  });

  await review.open();
  await review.handle({
    action: [USE_CONTEXT_ANSWER_DRAFT_ACTION],
    sourceAgent: ["claude-code"],
    sourceModel: ["model-a"],
    tokens: ["200000"],
  });

  const cancelled = await review.handle({
    action: [CANCEL_CONTEXT_ANSWER_COPY_ACTION],
    agent: ["codex"],
    model: ["model-a"],
  });

  assert.equal(cancelled.mode, "cancelled");
  assert.equal(cancelled.draftValue, "");
  assert.equal(cancelled.draftSourceKey, null);
  assert.equal(cancelled.draftFreeSpaceLabel, "Free space not known");
  assert.equal(file.writes.length, 0);
  assert.deepEqual(await store.get(key("codex", "model-a")), {
    state: "unasked",
  });
  assert.deepEqual(await store.get(key("claude-code", "model-a")), {
    state: "set",
    tokens: 200_000,
  });
});

test("skip saves skipped only for target and leaves source unchanged", async () => {
  const file = memoryFile({
    [JSON.stringify(["claude-code", "model-a"])]: 200_000,
  });
  const store = openContextSizes(file);
  const review = createContextAnswerCopyReview({
    target: key("codex", "model-a"),
    sourceKeys: [key("claude-code", "model-a")],
    store,
    report: { totalWindow: null, freeSpace: null },
  });

  await review.open();
  const skipped = await review.handle({
    action: [SKIP_CONTEXT_SIZE_ACTION],
    agent: ["codex"],
    model: ["model-a"],
  });

  assert.equal(skipped.mode, "skipped");
  assert.deepEqual(await store.get(key("codex", "model-a")), {
    state: "skipped",
  });
  assert.deepEqual(await store.get(key("claude-code", "model-a")), {
    state: "set",
    tokens: 200_000,
  });
});

test("refuses invalid draft save and keeps source unchanged", async () => {
  const file = memoryFile({
    [JSON.stringify(["claude-code", "model-a"])]: 200_000,
  });
  const store = openContextSizes(file);
  const review = createContextAnswerCopyReview({
    target: key("codex", "model-a"),
    sourceKeys: [key("claude-code", "model-a")],
    store,
    report: { totalWindow: null, freeSpace: null },
  });

  await review.open();
  const invalid = await review.handle({
    action: [SAVE_CONTEXT_SIZE_ACTION],
    agent: ["codex"],
    model: ["model-a"],
    tokens: ["500"],
  });

  assert.equal(invalid.mode, "reviewing");
  assert.ok(invalid.problem);
  assert.equal(file.writes.length, 0);
  assert.deepEqual(await store.get(key("claude-code", "model-a")), {
    state: "set",
    tokens: 200_000,
  });
});

test("surfaces store write failure on save without claiming saved", async () => {
  const file = memoryFile({
    [JSON.stringify(["claude-code", "model-a"])]: 200_000,
  });
  const baseStore = openContextSizes(file);
  const failingStore = {
    ...baseStore,
    async set() {
      throw new Error("disk full");
    },
  };
  const review = createContextAnswerCopyReview({
    target: key("codex", "model-a"),
    sourceKeys: [key("claude-code", "model-a")],
    store: failingStore,
    report: { totalWindow: null, freeSpace: null },
  });

  await review.open();
  await review.handle({
    action: [USE_CONTEXT_ANSWER_DRAFT_ACTION],
    sourceAgent: ["claude-code"],
    sourceModel: ["model-a"],
    tokens: ["200000"],
  });

  const failed = await review.handle({
    action: [SAVE_CONTEXT_SIZE_ACTION],
    agent: ["codex"],
    model: ["model-a"],
    tokens: ["200000"],
  });

  assert.equal(failed.mode, "reviewing");
  assert.ok(failed.problem);
  assert.equal(failed.draftValue, "200000");
  assert.deepEqual(await baseStore.get(key("codex", "model-a")), {
    state: "unasked",
  });
});
