import assert from "node:assert/strict";
import test from "node:test";
import {
  changeContext,
  startContext,
} from "../packages/core/src/available-context.ts";
import { shouldAskContextSize } from "../packages/core/src/context-size-setting.ts";
import {
  contextAnswerExpansionPreview,
  previewContextAnswerExpansion,
} from "../packages/picker/src/context-answer-expansion-preview.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function viewText(view) {
  return `${renderNodes(view.body)} ${view.announcement ?? ""}`;
}

test("saved answer: previews expansion before and after edit with separate full window and free space labels", () => {
  const input = {
    key: { agent: "codex", model: "model-a" },
    report: { totalWindow: null, freeSpace: null },
    saved: { state: "set", tokens: 100_000 },
    values: { tokens: ["200000"] },
    skillId: "skill-check",
    summaryTokens: 200,
    fullTokens: 2_200,
  };

  const preview = previewContextAnswerExpansion(input);
  assert.equal(preview.savedState, "set");
  assert.equal(preview.savedTokens, 100_000);
  assert.equal(preview.draftStatus, "valid");
  assert.equal(preview.draftTokens, 200_000);
  assert.equal(preview.reportTakesPriority, false);
  assert.equal(preview.editTakesEffect, true);
  assert.equal(preview.alreadyExpanded, false);
  assert.equal(preview.expansionDeltaTokens, 2_000);

  assert.equal(preview.before.fullWindowTokens, 100_000);
  assert.equal(preview.before.freeSpaceBeforeTokens, 99_800);
  assert.equal(preview.before.freeSpaceAfterTokens, 97_800);
  assert.match(preview.before.fullWindowLabel, /Full context window setting/i);
  assert.match(
    preview.before.freeSpaceBeforeLabel,
    /Free space: 99800 tokens \(estimate\)/,
  );
  assert.match(
    preview.before.freeSpaceAfterLabel,
    /Free space: 97800 tokens \(estimate\)/,
  );

  assert.ok(preview.after !== null);
  assert.equal(preview.after.fullWindowTokens, 200_000);
  assert.equal(preview.after.freeSpaceBeforeTokens, 199_800);
  assert.equal(preview.after.freeSpaceAfterTokens, 197_800);
  assert.match(preview.after.fullWindowLabel, /Full context window setting/i);
  assert.match(
    preview.after.freeSpaceBeforeLabel,
    /Free space: 199800 tokens \(estimate\)/,
  );
  assert.match(
    preview.after.freeSpaceAfterLabel,
    /Free space: 197800 tokens \(estimate\)/,
  );

  const view = contextAnswerExpansionPreview(input);
  const text = viewText(view);
  assert.match(text, /Before edit/);
  assert.match(text, /After edit/);
  assert.match(text, /Full context window setting: 100000 tokens \(estimate\)/);
  assert.match(text, /Full context window setting: 200000 tokens \(estimate\)/);
  assert.match(text, /Free space: 97800 tokens \(estimate\)/);
  assert.match(text, /Free space: 197800 tokens \(estimate\)/);
});

test("skipped answer: shows unknown space before edit, estimated space after edit, and never re-prompts", () => {
  const saved = { state: "skipped" };
  const report = { totalWindow: null, freeSpace: null };
  const input = {
    key: { agent: "claude-code", model: "model-b" },
    report,
    saved,
    values: { tokens: ["120000"] },
    skillId: "skill-plan",
    summaryTokens: 300,
    fullTokens: 1_500,
  };

  const preview = previewContextAnswerExpansion(input);
  assert.equal(preview.savedState, "skipped");
  assert.equal(preview.savedTokens, null);
  assert.equal(preview.editTakesEffect, true);
  assert.equal(preview.before.fullWindowTokens, null);
  assert.equal(preview.before.freeSpaceBeforeTokens, null);
  assert.equal(preview.before.freeSpaceAfterTokens, null);
  assert.equal(preview.before.freeSpaceBeforeLabel, "Free space not known");
  assert.equal(preview.before.freeSpaceAfterLabel, "Free space not known");
  assert.equal(preview.expansionDeltaTokens, 1_200);

  assert.ok(preview.after !== null);
  assert.equal(preview.after.fullWindowTokens, 120_000);
  assert.equal(preview.after.freeSpaceBeforeTokens, 119_700);
  assert.equal(preview.after.freeSpaceAfterTokens, 118_500);

  // Saved state is untouched and still suppresses initial prompting.
  assert.deepEqual(saved, { state: "skipped" });
  assert.equal(shouldAskContextSize(report.totalWindow, saved, true), false);

  const text = viewText(contextAnswerExpansionPreview(input));
  assert.match(text, /Full context window: not set/);
  assert.match(text, /Free space not known/);
  assert.match(text, /Free space: 118500 tokens \(estimate\)/);
});

test("free-space-only reporting: reported value takes priority and edit has no immediate effect", () => {
  const input = {
    key: { agent: "codex", model: "model-a" },
    report: { totalWindow: null, freeSpace: 10_000 },
    saved: { state: "set", tokens: 100_000 },
    values: { tokens: ["250000"] },
    skillId: "skill-debug",
    summaryTokens: 200,
    fullTokens: 2_200,
  };

  const preview = previewContextAnswerExpansion(input);
  assert.equal(preview.reportTakesPriority, true);
  assert.equal(preview.editTakesEffect, false);
  assert.match(preview.priorityReason ?? "", /no immediate effect/i);

  assert.equal(preview.before.freeSpaceBeforeTokens, 10_000);
  assert.equal(preview.before.freeSpaceAfterTokens, 8_000);
  assert.equal(preview.after?.freeSpaceBeforeTokens, 10_000);
  assert.equal(preview.after?.freeSpaceAfterTokens, 8_000);
  assert.equal(preview.before.freeSpaceBeforeLabel, "Free space: 10000 tokens");
  assert.equal(
    preview.before.freeSpaceAfterLabel,
    "Free space: 8000 tokens (estimate)",
  );

  const text = viewText(contextAnswerExpansionPreview(input));
  assert.match(text, /reported free space takes priority/i);
  assert.match(text, /no immediate effect/i);
  assert.match(text, /Free space: 8000 tokens \(estimate\)/);
});

test("reported total window takes priority over saved and draft context sizes", () => {
  const input = {
    key: { agent: "codex", model: "model-a" },
    report: { totalWindow: 180_000, freeSpace: null },
    saved: { state: "set", tokens: 100_000 },
    values: { tokens: ["240000"] },
    skillId: "skill-review",
    summaryTokens: 500,
    fullTokens: 3_500,
  };

  const preview = previewContextAnswerExpansion(input);
  assert.equal(preview.reportTakesPriority, true);
  assert.equal(preview.editTakesEffect, false);
  assert.equal(preview.before.fullWindowTokens, 180_000);
  assert.equal(preview.after?.fullWindowTokens, 180_000);
  assert.equal(preview.before.freeSpaceAfterTokens, 176_500);
  assert.equal(preview.after?.freeSpaceAfterTokens, 176_500);

  const text = viewText(contextAnswerExpansionPreview(input));
  assert.match(text, /Full context window \(agent reported\): 180000 tokens/);
  assert.match(text, /no immediate effect/i);
});

test("expansion after measurement subtracts only tokens added since measurement", () => {
  const initial = startContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: 100_000,
  });
  const measured = changeContext(
    initial,
    {
      type: "load",
      items: [{ id: "skill-ops", kind: "skill", tokens: 400 }],
    },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 5_000 },
      userSetting: 100_000,
    },
    [{ id: "skill-ops", kind: "skill", tokens: 400 }],
  );

  const preview = previewContextAnswerExpansion({
    key: { agent: "codex", model: "model-a" },
    report: { totalWindow: null, freeSpace: 5_000 },
    saved: { state: "set", tokens: 100_000 },
    values: { tokens: ["200000"] },
    skillId: "skill-ops",
    summaryTokens: 400,
    fullTokens: 2_400,
    previousContext: measured,
  });

  // Only the 2,000 additional tokens beyond the measured 400 are deducted.
  assert.equal(preview.expansionDeltaTokens, 2_000);
  assert.equal(preview.before.freeSpaceBeforeTokens, 5_000);
  assert.equal(preview.before.freeSpaceAfterTokens, 3_000);
  assert.equal(preview.after?.freeSpaceAfterTokens, 3_000);
  assert.equal(preview.reportTakesPriority, true);
  assert.equal(preview.editTakesEffect, false);
});

test("already expanded skill adds zero additional tokens and does not double-count", () => {
  const initial = startContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: 100_000,
  });
  const expanded = changeContext(
    initial,
    {
      type: "load",
      items: [{ id: "skill-expanded", kind: "skill", tokens: 2_200 }],
    },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 7_500 },
      userSetting: 100_000,
    },
    [{ id: "skill-expanded", kind: "skill", tokens: 2_200 }],
  );

  const preview = previewContextAnswerExpansion({
    key: { agent: "codex", model: "model-a" },
    report: { totalWindow: null, freeSpace: 7_500 },
    saved: { state: "set", tokens: 100_000 },
    values: { tokens: ["150000"] },
    skillId: "skill-expanded",
    summaryTokens: 200,
    fullTokens: 2_200,
    previousContext: expanded,
  });

  assert.equal(preview.alreadyExpanded, true);
  assert.equal(preview.expansionDeltaTokens, 0);
  assert.equal(preview.before.freeSpaceBeforeTokens, 7_500);
  assert.equal(preview.before.freeSpaceAfterTokens, 7_500);

  const text = viewText(
    contextAnswerExpansionPreview({
      key: { agent: "codex", model: "model-a" },
      report: { totalWindow: null, freeSpace: 7_500 },
      saved: { state: "set", tokens: 100_000 },
      values: { tokens: ["150000"] },
      skillId: "skill-expanded",
      summaryTokens: 200,
      fullTokens: 2_200,
      previousContext: expanded,
    }),
  );
  assert.match(text, /already expanded/i);
  assert.match(text, /0 additional tokens/i);
});

test("invalid draft input uses existing parser errors and produces no after snapshot", () => {
  for (const raw of ["", "1,000", "1e5", "999", "100000001"]) {
    const preview = previewContextAnswerExpansion({
      key: { agent: "codex", model: "model-a" },
      report: { totalWindow: null, freeSpace: null },
      saved: { state: "unasked" },
      values: { tokens: [raw] },
      skillId: "skill-check",
      summaryTokens: 200,
      fullTokens: 1_000,
    });
    assert.equal(preview.draftStatus, "invalid", raw);
    assert.equal(preview.after, null, raw);
    assert.equal(preview.editTakesEffect, false, raw);
    assert.match(
      preview.draftProblem ?? "",
      /whole number using digits only|context size from 1,000 to 100,000,000 tokens/i,
      raw,
    );
  }
});

test("previewing does not mutate inputs, persist drafts, or change unasked prompt eligibility", () => {
  const key = { agent: "codex", model: "model-z" };
  const saved = { state: "unasked" };
  const report = { totalWindow: null, freeSpace: null };
  const values = { tokens: ["180000"] };
  const input = {
    key,
    report,
    saved,
    values,
    skillId: "skill-safe",
    summaryTokens: 150,
    fullTokens: 1_150,
  };

  const beforePreview = {
    key: structuredClone(key),
    saved: structuredClone(saved),
    report: structuredClone(report),
    values: structuredClone(values),
  };

  const preview = previewContextAnswerExpansion(input);
  assert.equal(preview.savedState, "unasked");
  assert.equal(preview.draftTokens, 180_000);
  assert.equal(preview.editTakesEffect, true);

  assert.deepEqual(key, beforePreview.key);
  assert.deepEqual(saved, beforePreview.saved);
  assert.deepEqual(report, beforePreview.report);
  assert.deepEqual(values, beforePreview.values);
  assert.equal(shouldAskContextSize(report.totalWindow, saved, true), true);
});
