import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import {
  changeContext,
  startContext,
} from "../packages/core/src/available-context.ts";
import {
  contextAnswerEditPreview,
  previewContextAnswerEdit,
} from "../packages/picker/src/context-answer-edit-preview.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function memoryFile(initial) {
  let content = initial;
  let writes = 0;
  return {
    get writes() {
      return writes;
    },
    async read() {
      return content;
    },
    async replace(next) {
      content = next;
      writes += 1;
    },
  };
}

const key = { agent: "codex", model: "model-a" };
const noReport = { totalWindow: null, freeSpace: null };

function input(overrides = {}) {
  return {
    key,
    report: noReport,
    saved: { state: "set", tokens: 100_000 },
    values: { tokens: ["120000"] },
    ...overrides,
  };
}

test("previews a skipped answer without changing it or writing settings", async () => {
  const file = memoryFile(
    JSON.stringify({ [JSON.stringify([key.agent, key.model])]: "skipped" }),
  );
  const store = openContextSizes(file);
  const saved = await store.get(key);
  const preview = previewContextAnswerEdit(input({ saved }));
  const view = contextAnswerEditPreview(input({ saved }));
  const html = renderNodes(view.body);

  assert.equal(preview.saved.state, "skipped");
  assert.equal(preview.before.freeSpaceLabel, "Free space not known");
  assert.equal(preview.after.freeSpaceTokens, 120_000);
  assert.match(html, /Saved answer: skipped/);
  assert.match(html, /Pending answer: 120000 tokens \(estimate; not saved\)/);
  assert.deepEqual(await store.get(key), { state: "skipped" });
  assert.equal(file.writes, 0);
});

test("reports no estimated free space when the proposed window is smaller than occupancy", () => {
  const active = changeContext(
    startContext({ report: noReport, userSetting: 100_000 }),
    {
      type: "load",
      items: [
        { id: "skill-heavy", kind: "skill", tokens: 75_000 },
        { id: "tool-heavy", kind: "tool", tokens: 10_000 },
        {
          id: "tool-remote",
          kind: "tool",
          tokens: 900_000,
          definitionInContext: false,
        },
      ],
    },
    { phase: "mid-session", report: noReport, userSetting: 100_000 },
  );
  const preview = previewContextAnswerEdit(
    input({ context: active, values: { tokens: ["64000"] } }),
  );

  assert.equal(preview.before.freeSpaceTokens, 15_000);
  assert.equal(preview.after.freeSpaceTokens, null);
  assert.equal(preview.after.exceedsOccupancy, true);
  assert.equal(preview.after.freeSpaceLabel, "Free space not known");
});

test("agent supplied free space wins and only predicted additional occupancy is estimated", () => {
  const active = changeContext(
    startContext({ report: noReport, userSetting: 100_000 }),
    {
      type: "load",
      items: [{ id: "skill-existing", kind: "skill", tokens: 20_000 }],
    },
    { phase: "mid-session", report: noReport, userSetting: 100_000 },
  );
  const preview = previewContextAnswerEdit(
    input({
      report: { totalWindow: null, freeSpace: 5_000 },
      context: active,
    }),
  );

  assert.equal(preview.reportTakesPriority, true);
  assert.equal(preview.before.freeSpaceTokens, 5_000);
  assert.equal(preview.after.freeSpaceTokens, 5_000);
  assert.equal(preview.before.freeSpaceLabel, "Free space: 5000 tokens");
  assert.match(preview.priorityReason, /reported free space takes precedence/i);
  assert.match(preview.announcement, /will not affect the current estimate/i);
});

test("subtracts resident items loaded after the free-space measurement", () => {
  const measured = changeContext(
    startContext({ report: noReport, userSetting: 100_000 }),
    { type: "load", items: [] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 5_000 },
      userSetting: 100_000,
    },
    [],
  );
  const active = changeContext(
    measured,
    {
      type: "load",
      items: [{ id: "new-skill", kind: "skill", tokens: 4_000 }],
    },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 5_000 },
      userSetting: 100_000,
    },
    [],
  );
  const preview = previewContextAnswerEdit(
    input({
      report: { totalWindow: null, freeSpace: 5_000 },
      context: active,
    }),
  );

  assert.deepEqual(active.measurement?.residentItems, []);
  assert.equal(preview.before.freeSpaceTokens, 1_000);
  assert.equal(preview.after.freeSpaceTokens, 1_000);
  assert.match(preview.before.freeSpaceLabel, /estimate/i);
});

test("start phase ignores free-space reports when describing precedence", () => {
  const freeSpaceOnly = previewContextAnswerEdit(
    input({
      phase: "start",
      report: { totalWindow: null, freeSpace: 5_000 },
    }),
  );

  assert.equal(freeSpaceOnly.reportTakesPriority, false);
  assert.equal(freeSpaceOnly.priorityReason, null);
  assert.equal(freeSpaceOnly.before.freeSpaceTokens, 100_000);
  assert.equal(freeSpaceOnly.after.freeSpaceTokens, 120_000);
  assert.match(freeSpaceOnly.announcement, /Estimated free space would be/);

  const bothReported = previewContextAnswerEdit(
    input({
      phase: "start",
      report: { totalWindow: 80_000, freeSpace: 5_000 },
    }),
  );
  assert.equal(bothReported.reportTakesPriority, true);
  assert.match(
    bothReported.priorityReason,
    /full context window takes precedence/i,
  );
  assert.doesNotMatch(bothReported.priorityReason, /free space/i);
  assert.equal(bothReported.before.windowTokens, 80_000);
  assert.equal(bothReported.after.windowTokens, 80_000);
});

test("invalid edits preserve the old answer and cancelling a candidate has no writes", async () => {
  const file = memoryFile(
    JSON.stringify({ [JSON.stringify([key.agent, key.model])]: 100_000 }),
  );
  const store = openContextSizes(file);
  const saved = await store.get(key);
  const preview = previewContextAnswerEdit(
    input({ saved, values: { tokens: ["1,000"] } }),
  );
  assert.equal(preview.draftStatus, "invalid");
  assert.match(preview.draftProblem, /digits only/);
  assert.equal(preview.after, null);
  assert.equal(preview.before.windowTokens, 100_000);

  const candidate = previewContextAnswerEdit(
    input({ saved, values: { tokens: ["160000"] } }),
  );
  assert.equal(candidate.after.windowTokens, 160_000);
  assert.deepEqual(candidate.saved, { state: "set", tokens: 100_000 });

  // Cancellation drops the draft; only an explicit store write can save it.
  const cancelled = previewContextAnswerEdit(input({ saved, values: {} }));
  assert.equal(cancelled.draftStatus, "absent");
  assert.equal(cancelled.after, null);
  assert.equal(cancelled.before.windowTokens, 100_000);
  assert.deepEqual(await store.get(key), { state: "set", tokens: 100_000 });
  assert.equal(file.writes, 0);
});

test("changing agent or model starts a fresh preview with its own answer and report", () => {
  const first = previewContextAnswerEdit(input());
  const nextKey = { agent: "pi", model: "model-b" };
  const next = previewContextAnswerEdit(
    input({
      key: nextKey,
      saved: { state: "set", tokens: 48_000 },
      values: {},
      report: { totalWindow: 96_000, freeSpace: null },
    }),
  );

  assert.equal(first.draftTokens, 120_000);
  assert.deepEqual(next.key, nextKey);
  assert.equal(next.draftStatus, "absent");
  assert.equal(next.after, null);
  assert.equal(next.before.windowTokens, 96_000);
  assert.equal(next.saved.tokens, 48_000);
});
