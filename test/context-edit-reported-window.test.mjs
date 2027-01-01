import assert from "node:assert/strict";
import test from "node:test";
import {
  changeContext,
  startContext,
} from "../packages/core/src/available-context.ts";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import {
  contextAnswerEditPreview,
  previewContextAnswerEdit,
} from "../packages/picker/src/context-answer-edit-preview.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const key = { agent: "codex", model: "model-a" };
const noReport = { totalWindow: null, freeSpace: null };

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

function input(overrides = {}) {
  return {
    key,
    report: noReport,
    saved: { state: "set", tokens: 100_000 },
    values: { tokens: ["120000"] },
    ...overrides,
  };
}

test("mid-session preview labels agent-reported window as reported when free space is also reported", async () => {
  for (const freeSpace of [20_000, 0]) {
    for (const saved of [
      { state: "set", tokens: 100_000 },
      { state: "skipped" },
    ]) {
      const encoded = saved.state === "set" ? saved.tokens : "skipped";
      const file = memoryFile(
        JSON.stringify({ [JSON.stringify([key.agent, key.model])]: encoded }),
      );
      const store = openContextSizes(file);
      const loadedSaved = await store.get(key);
      const params = input({
        phase: "mid-session",
        report: { totalWindow: 128_000, freeSpace },
        saved: loadedSaved,
        values: { tokens: ["160000"] },
      });
      const preview = previewContextAnswerEdit(params);
      const view = contextAnswerEditPreview(params);
      const html = renderNodes(view.body);

      assert.equal(preview.reportTakesPriority, true);
      assert.match(
        preview.priorityReason,
        /reported free space and full context window take precedence/i,
      );
      assert.equal(preview.before.windowTokens, 128_000);
      assert.equal(preview.after.windowTokens, 128_000);
      assert.equal(
        preview.before.windowLabel,
        "Full context window (agent reported): 128000 tokens (agent reports free space)",
      );
      assert.equal(
        preview.after.windowLabel,
        "Full context window (agent reported): 128000 tokens (agent reports free space)",
      );
      assert.doesNotMatch(preview.before.windowLabel, /setting|estimate/i);
      assert.doesNotMatch(preview.after.windowLabel, /setting|estimate/i);
      assert.equal(preview.before.freeSpaceTokens, freeSpace);
      assert.equal(preview.after.freeSpaceTokens, freeSpace);
      assert.equal(
        preview.before.freeSpaceLabel,
        `Free space: ${freeSpace} tokens`,
      );
      assert.equal(
        preview.after.freeSpaceLabel,
        `Free space: ${freeSpace} tokens`,
      );
      assert.match(
        preview.announcement,
        /Proposed full context window: 160000 tokens \(estimate\)\./,
      );
      assert.match(
        preview.announcement,
        /reported free space and full context window take precedence.*will not affect the current estimate/i,
      );
      assert.equal(view.announcement, preview.announcement);
      assert.match(
        html,
        /Full context window \(agent reported\): 128000 tokens \(agent reports free space\)/,
      );
      assert.match(
        html,
        /With pending answer: Full context window \(agent reported\): 128000 tokens \(agent reports free space\)/,
      );
      assert.match(html, new RegExp(`Current Free space: ${freeSpace} tokens`));
      assert.match(
        html,
        /reported free space and full context window take precedence/i,
      );
      assert.deepEqual(await store.get(key), saved);
      assert.equal(file.writes, 0);
    }
  }
});

test("mid-session preview varies totalWindow and freeSpace independently", () => {
  const cases = [
    {
      name: "neither reported, saved answer",
      report: { totalWindow: null, freeSpace: null },
      saved: { state: "set", tokens: 100_000 },
      beforeWindow: 100_000,
      beforeLabel: "Full context window setting: 100000 tokens (estimate)",
      afterWindow: 120_000,
      afterLabel: "Full context window setting: 120000 tokens (estimate)",
      beforeFree: "Free space: 100000 tokens (estimate)",
      afterFree: "Free space: 120000 tokens (estimate)",
      priority: null,
      announcementPattern:
        /Estimated free space would be Free space: 120000 tokens \(estimate\)/,
    },
    {
      name: "neither reported, skipped answer",
      report: { totalWindow: null, freeSpace: null },
      saved: { state: "skipped" },
      beforeWindow: null,
      beforeLabel: "Full context window: not set",
      afterWindow: 120_000,
      afterLabel: "Full context window setting: 120000 tokens (estimate)",
      beforeFree: "Free space not known",
      afterFree: "Free space: 120000 tokens (estimate)",
      priority: null,
      announcementPattern:
        /Estimated free space would be Free space: 120000 tokens \(estimate\)/,
    },
    {
      name: "totalWindow only, saved answer",
      report: { totalWindow: 128_000, freeSpace: null },
      saved: { state: "set", tokens: 100_000 },
      beforeWindow: 128_000,
      beforeLabel: "Full context window (agent reported): 128000 tokens",
      afterWindow: 128_000,
      afterLabel: "Full context window (agent reported): 128000 tokens",
      beforeFree: "Free space: 128000 tokens (estimate)",
      afterFree: "Free space: 128000 tokens (estimate)",
      priority: /reported full context window takes precedence/i,
      announcementPattern: /will not affect the current estimate/i,
    },
    {
      name: "totalWindow only, skipped answer",
      report: { totalWindow: 128_000, freeSpace: null },
      saved: { state: "skipped" },
      beforeWindow: 128_000,
      beforeLabel: "Full context window (agent reported): 128000 tokens",
      afterWindow: 128_000,
      afterLabel: "Full context window (agent reported): 128000 tokens",
      beforeFree: "Free space: 128000 tokens (estimate)",
      afterFree: "Free space: 128000 tokens (estimate)",
      priority: /reported full context window takes precedence/i,
      announcementPattern: /will not affect the current estimate/i,
    },
    {
      name: "freeSpace only (nonzero), saved answer",
      report: { totalWindow: null, freeSpace: 20_000 },
      saved: { state: "set", tokens: 100_000 },
      beforeWindow: 100_000,
      beforeLabel:
        "Full context window setting: 100000 tokens (estimate; agent reports free space)",
      afterWindow: 120_000,
      afterLabel:
        "Full context window setting: 120000 tokens (estimate; agent reports free space)",
      beforeFree: "Free space: 20000 tokens",
      afterFree: "Free space: 20000 tokens",
      priority: /reported free space takes precedence/i,
      announcementPattern: /will not affect the current estimate/i,
    },
    {
      name: "freeSpace only (zero), skipped answer",
      report: { totalWindow: null, freeSpace: 0 },
      saved: { state: "skipped" },
      beforeWindow: null,
      beforeLabel: "Full context window: not set; agent reports free space",
      afterWindow: 120_000,
      afterLabel:
        "Full context window setting: 120000 tokens (estimate; agent reports free space)",
      beforeFree: "Free space: 0 tokens",
      afterFree: "Free space: 0 tokens",
      priority: /reported free space takes precedence/i,
      announcementPattern: /will not affect the current estimate/i,
    },
  ];

  for (const tc of cases) {
    const params = input({
      phase: "mid-session",
      report: tc.report,
      saved: tc.saved,
      values: { tokens: ["120000"] },
    });
    const preview = previewContextAnswerEdit(params);
    const view = contextAnswerEditPreview(params);
    const html = renderNodes(view.body);

    assert.equal(preview.before.windowTokens, tc.beforeWindow, tc.name);
    assert.equal(preview.before.windowLabel, tc.beforeLabel, tc.name);
    assert.equal(preview.after.windowTokens, tc.afterWindow, tc.name);
    assert.equal(preview.after.windowLabel, tc.afterLabel, tc.name);
    assert.equal(preview.before.freeSpaceLabel, tc.beforeFree, tc.name);
    assert.equal(preview.after.freeSpaceLabel, tc.afterFree, tc.name);
    if (tc.priority === null) {
      assert.equal(preview.reportTakesPriority, false, tc.name);
      assert.equal(preview.priorityReason, null, tc.name);
    } else {
      assert.equal(preview.reportTakesPriority, true, tc.name);
      assert.match(preview.priorityReason, tc.priority, tc.name);
    }
    assert.match(preview.announcement, tc.announcementPattern, tc.name);
    assert.equal(view.announcement, preview.announcement, tc.name);
    assert.ok(html.includes(tc.beforeLabel), tc.name);
    assert.ok(html.includes(`With pending answer: ${tc.afterLabel}`), tc.name);
  }
});

test("invalid draft with both reports preserves reported window description and writes nothing", async () => {
  const file = memoryFile(
    JSON.stringify({ [JSON.stringify([key.agent, key.model])]: 100_000 }),
  );
  const store = openContextSizes(file);
  const saved = await store.get(key);
  const params = input({
    phase: "mid-session",
    report: { totalWindow: 128_000, freeSpace: 0 },
    saved,
    values: { tokens: ["120,000"] },
  });
  const preview = previewContextAnswerEdit(params);
  const view = contextAnswerEditPreview(params);
  const html = renderNodes(view.body);

  assert.equal(preview.draftStatus, "invalid");
  assert.match(preview.draftProblem, /digits only/i);
  assert.equal(preview.after, null);
  assert.equal(preview.before.windowTokens, 128_000);
  assert.equal(
    preview.before.windowLabel,
    "Full context window (agent reported): 128000 tokens (agent reports free space)",
  );
  assert.equal(preview.before.freeSpaceTokens, 0);
  assert.equal(preview.before.freeSpaceLabel, "Free space: 0 tokens");
  assert.equal(preview.announcement, preview.draftProblem);
  assert.equal(view.announcement, preview.draftProblem);
  assert.match(
    html,
    /Full context window \(agent reported\): 128000 tokens \(agent reports free space\)/,
  );
  assert.match(html, /digits only/i);
  assert.doesNotMatch(html, /Pending answer:/);
  assert.deepEqual(await store.get(key), { state: "set", tokens: 100_000 });
  assert.equal(file.writes, 0);
});

test("carries measured residents through an occupancy change when both reports are supplied", () => {
  const initialResidents = [{ id: "skill-a", kind: "skill", tokens: 20_000 }];
  const start = startContext({ report: noReport, userSetting: 100_000 });
  const loaded = changeContext(
    start,
    { type: "load", items: initialResidents },
    { phase: "mid-session", report: noReport, userSetting: 100_000 },
  );
  const measured = changeContext(
    loaded,
    { type: "load", items: [] },
    {
      phase: "mid-session",
      report: { totalWindow: 128_000, freeSpace: 10_000 },
      userSetting: 100_000,
    },
    initialResidents,
  );
  const afterLoad = changeContext(
    measured,
    {
      type: "load",
      items: [{ id: "skill-b", kind: "skill", tokens: 4_000 }],
    },
    {
      phase: "mid-session",
      report: { totalWindow: 128_000, freeSpace: 10_000 },
      userSetting: 100_000,
    },
    initialResidents,
  );

  const params = input({
    phase: "mid-session",
    report: { totalWindow: 128_000, freeSpace: 10_000 },
    context: afterLoad,
    values: { tokens: ["160000"] },
  });
  const preview = previewContextAnswerEdit(params);
  const view = contextAnswerEditPreview(params);
  const html = renderNodes(view.body);

  assert.deepEqual(afterLoad.measurement?.residentItems, initialResidents);
  assert.equal(preview.before.windowTokens, 128_000);
  assert.equal(preview.after.windowTokens, 128_000);
  assert.equal(
    preview.before.windowLabel,
    "Full context window (agent reported): 128000 tokens (agent reports free space)",
  );
  assert.equal(
    preview.after.windowLabel,
    "Full context window (agent reported): 128000 tokens (agent reports free space)",
  );
  assert.equal(preview.before.freeSpaceTokens, 6_000);
  assert.equal(preview.after.freeSpaceTokens, 6_000);
  assert.equal(
    preview.before.freeSpaceLabel,
    "Free space: 6000 tokens (estimate)",
  );
  assert.equal(
    preview.after.freeSpaceLabel,
    "Free space: 6000 tokens (estimate)",
  );
  assert.equal(preview.reportTakesPriority, true);
  assert.match(
    preview.priorityReason,
    /reported free space and full context window take precedence/i,
  );
  assert.match(
    html,
    /Full context window \(agent reported\): 128000 tokens \(agent reports free space\)/,
  );
  assert.match(html, /Current Free space: 6000 tokens \(estimate\)/);
  assert.match(
    html,
    /Estimated free space with pending answer: Free space: 6000 tokens \(estimate\)/,
  );

  // Loading more than remaining free space reports unknown free space.
  const overflowed = changeContext(
    measured,
    {
      type: "load",
      items: [{ id: "skill-c", kind: "skill", tokens: 12_000 }],
    },
    {
      phase: "mid-session",
      report: { totalWindow: 128_000, freeSpace: 10_000 },
      userSetting: 100_000,
    },
    initialResidents,
  );
  const overflowPreview = previewContextAnswerEdit(
    input({
      phase: "mid-session",
      report: { totalWindow: 128_000, freeSpace: 10_000 },
      context: overflowed,
      values: { tokens: ["160000"] },
    }),
  );
  assert.equal(overflowPreview.before.freeSpaceTokens, null);
  assert.equal(overflowPreview.before.freeSpaceLabel, "Free space not known");
  assert.equal(
    overflowPreview.before.windowLabel,
    "Full context window (agent reported): 128000 tokens (agent reports free space)",
  );
});

test("start phase preserves start-of-session precedence and labels derived free space as estimate", () => {
  const freeOnly = previewContextAnswerEdit(
    input({
      phase: "start",
      report: { totalWindow: null, freeSpace: 5_000 },
    }),
  );
  assert.equal(freeOnly.reportTakesPriority, false);
  assert.equal(freeOnly.priorityReason, null);
  assert.equal(freeOnly.before.windowTokens, 100_000);
  assert.equal(freeOnly.after.windowTokens, 120_000);
  assert.equal(
    freeOnly.before.windowLabel,
    "Full context window setting: 100000 tokens (estimate)",
  );
  assert.equal(
    freeOnly.before.freeSpaceLabel,
    "Free space: 100000 tokens (estimate)",
  );
  assert.equal(
    freeOnly.after.freeSpaceLabel,
    "Free space: 120000 tokens (estimate)",
  );
  assert.match(freeOnly.announcement, /Estimated free space would be/);

  const both = previewContextAnswerEdit(
    input({
      phase: "start",
      report: { totalWindow: 80_000, freeSpace: 0 },
    }),
  );
  assert.equal(both.reportTakesPriority, true);
  assert.match(
    both.priorityReason,
    /reported full context window takes precedence/i,
  );
  assert.doesNotMatch(both.priorityReason, /free space/i);
  assert.equal(both.before.windowTokens, 80_000);
  assert.equal(both.after.windowTokens, 80_000);
  assert.equal(
    both.before.windowLabel,
    "Full context window (agent reported): 80000 tokens",
  );
  assert.equal(
    both.after.windowLabel,
    "Full context window (agent reported): 80000 tokens",
  );
  assert.equal(
    both.before.freeSpaceLabel,
    "Free space: 80000 tokens (estimate)",
  );
  assert.match(both.announcement, /will not affect the current estimate/i);
});
