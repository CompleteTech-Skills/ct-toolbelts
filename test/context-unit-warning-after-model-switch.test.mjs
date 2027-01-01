import assert from "node:assert/strict";
import test from "node:test";
import { contextAnswerUnitPreview } from "../packages/picker/src/context-answer-unit-preview.ts";
import { contextAnswerWindowConfusion } from "../packages/picker/src/context-answer-window-confusion.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function viewText(view) {
  return `${renderNodes(view.body)} ${view.announcement ?? ""}`;
}

test("matches preview and confusion warning when free space equals draft across equivalent spellings", () => {
  const key = Object.freeze({ agent: "codex", model: "model-a" });
  const report = Object.freeze({ totalWindow: null, freeSpace: 128_000 });
  const saved = Object.freeze({ state: "set", tokens: 200_000 });

  for (const spelling of ["128000", "0128000", "00128000"]) {
    const draft = Object.freeze({ tokens: Object.freeze([spelling]) });
    const preview = contextAnswerUnitPreview({
      key,
      report,
      saved,
      values: draft,
    });
    const previewText = viewText(preview);

    assert.match(previewText, /Preview for codex and model-a\./, spelling);
    assert.match(
      previewText,
      /Current full context window setting: 200000 tokens \(estimate\)/,
      spelling,
    );
    assert.match(
      previewText,
      /Agent reported free space: 128000 tokens/,
      spelling,
    );
    assert.match(
      previewText,
      /Proposed full context window: 128000 tokens/,
      spelling,
    );
    assert.match(
      preview.announcement ?? "",
      /Proposed full context window: 128000 tokens/,
      spelling,
    );

    const warning = contextAnswerWindowConfusion({
      key,
      reportKey: key,
      reportedFreeSpace: report.freeSpace,
      draft,
    });
    assert.ok(warning !== null, spelling);
    const warningText = renderNodes(warning.body);

    assert.match(warningText, /For codex \/ model-a:/, spelling);
    assert.match(
      warningText,
      /Current free space: 128000 tokens \(estimate\)\./,
      spelling,
    );
    assert.match(
      warningText,
      /Draft full context window: 128000 tokens \(estimate\)\./,
      spelling,
    );
    assert.match(
      warningText,
      /The numbers happen to be equal, but they describe different things\./,
      spelling,
    );
    assert.match(
      warningText,
      /saved full-window answer stays fixed until you change it\./,
      spelling,
    );
    assert.equal(warning.announcement, null, spelling);
  }

  assert.deepEqual(saved, { state: "set", tokens: 200_000 });
});

test("distinguishes nearby unequal drafts and rejects invalid edits in preview and warning", () => {
  const key = Object.freeze({ agent: "codex", model: "model-a" });
  const report = Object.freeze({ totalWindow: null, freeSpace: 128_000 });
  const saved = Object.freeze({ state: "set", tokens: 200_000 });

  const smallerDraft = Object.freeze({ tokens: Object.freeze(["127999"]) });
  const smallerPreview = viewText(
    contextAnswerUnitPreview({ key, report, saved, values: smallerDraft }),
  );
  assert.match(smallerPreview, /Proposed full context window: 127999 tokens/);
  assert.match(smallerPreview, /Agent reported free space: 128000 tokens/);

  const smallerWarning = contextAnswerWindowConfusion({
    key,
    reportKey: key,
    reportedFreeSpace: report.freeSpace,
    draft: smallerDraft,
  });
  assert.ok(smallerWarning !== null);
  const smallerWarningText = renderNodes(smallerWarning.body);
  assert.match(
    smallerWarningText,
    /Current free space: 128000 tokens \(estimate\)\./,
  );
  assert.match(
    smallerWarningText,
    /Draft full context window: 127999 tokens \(estimate\)\./,
  );
  assert.match(
    smallerWarningText,
    /Your draft is smaller than the free space currently reported\./,
  );

  const largerDraft = Object.freeze({ tokens: Object.freeze(["128001"]) });
  const largerPreview = viewText(
    contextAnswerUnitPreview({ key, report, saved, values: largerDraft }),
  );
  assert.match(largerPreview, /Proposed full context window: 128001 tokens/);
  assert.match(largerPreview, /Agent reported free space: 128000 tokens/);

  const largerWarning = contextAnswerWindowConfusion({
    key,
    reportKey: key,
    reportedFreeSpace: report.freeSpace,
    draft: largerDraft,
  });
  assert.ok(largerWarning !== null);
  const largerWarningText = renderNodes(largerWarning.body);
  assert.match(
    largerWarningText,
    /Current free space: 128000 tokens \(estimate\)\./,
  );
  assert.match(
    largerWarningText,
    /Draft full context window: 128001 tokens \(estimate\)\./,
  );
  assert.match(
    largerWarningText,
    /Your draft is larger than the free space currently reported\./,
  );

  for (const entries of [
    [""],
    ["128,000"],
    ["128000.0"],
    [" 128000"],
    ["128k"],
    ["999"],
    ["100000001"],
    ["128000", "128000"],
  ]) {
    const label = JSON.stringify(entries);
    const invalidDraft = Object.freeze({ tokens: Object.freeze(entries) });
    const invalidPreview = viewText(
      contextAnswerUnitPreview({ key, report, saved, values: invalidDraft }),
    );
    assert.match(
      invalidPreview,
      /whole number using digits only|context size from 1,000 to 100,000,000 tokens/i,
      label,
    );
    assert.doesNotMatch(
      invalidPreview,
      /Proposed full context window: \d/,
      label,
    );
    assert.equal(
      contextAnswerWindowConfusion({
        key,
        reportKey: key,
        reportedFreeSpace: report.freeSpace,
        draft: invalidDraft,
      }),
      null,
      label,
    );
  }
});

test("suppresses stale warning after switching model or agent and preserves first model saved answer", () => {
  const firstKey = Object.freeze({ agent: "codex", model: "model-a" });
  const firstReport = Object.freeze({ totalWindow: null, freeSpace: 128_000 });
  const firstSaved = Object.freeze({ state: "set", tokens: 200_000 });
  const draft = Object.freeze({ tokens: Object.freeze(["128000"]) });

  const initialWarning = contextAnswerWindowConfusion({
    key: firstKey,
    reportKey: firstKey,
    reportedFreeSpace: firstReport.freeSpace,
    draft,
  });
  assert.ok(initialWarning !== null);
  assert.match(renderNodes(initialWarning.body), /For codex \/ model-a:/);

  const secondModel = Object.freeze({ agent: "codex", model: "model-b" });
  const secondReport = Object.freeze({ totalWindow: null, freeSpace: null });
  const secondSaved = Object.freeze({ state: "unasked" });

  assert.equal(
    contextAnswerWindowConfusion({
      key: secondModel,
      reportKey: firstKey,
      reportedFreeSpace: firstReport.freeSpace,
      draft,
    }),
    null,
  );
  assert.equal(
    contextAnswerWindowConfusion({
      key: secondModel,
      reportKey: secondModel,
      reportedFreeSpace: secondReport.freeSpace,
      draft,
    }),
    null,
  );

  const secondPreviewText = viewText(
    contextAnswerUnitPreview({
      key: secondModel,
      report: secondReport,
      saved: secondSaved,
      values: draft,
    }),
  );
  assert.match(secondPreviewText, /Preview for codex and model-b\./);
  assert.match(secondPreviewText, /Current full context window: not set/);
  assert.match(secondPreviewText, /Estimated free space: not known/);
  assert.match(
    secondPreviewText,
    /Proposed full context window: 128000 tokens/,
  );

  const otherAgent = Object.freeze({ agent: "claude-code", model: "model-a" });
  assert.equal(
    contextAnswerWindowConfusion({
      key: otherAgent,
      reportKey: firstKey,
      reportedFreeSpace: firstReport.freeSpace,
      draft,
    }),
    null,
  );

  assert.deepEqual(firstSaved, { state: "set", tokens: 200_000 });
  const returnedPreviewText = viewText(
    contextAnswerUnitPreview({
      key: firstKey,
      report: firstReport,
      saved: firstSaved,
      values: draft,
    }),
  );
  assert.match(returnedPreviewText, /Preview for codex and model-a\./);
  assert.match(
    returnedPreviewText,
    /Current full context window setting: 200000 tokens \(estimate\)/,
  );
  assert.match(returnedPreviewText, /Agent reported free space: 128000 tokens/);
  assert.match(
    returnedPreviewText,
    /Proposed full context window: 128000 tokens/,
  );

  const returnedWarning = contextAnswerWindowConfusion({
    key: firstKey,
    reportKey: firstKey,
    reportedFreeSpace: firstReport.freeSpace,
    draft,
  });
  assert.ok(returnedWarning !== null);
  assert.match(
    renderNodes(returnedWarning.body),
    /Current free space: 128000 tokens \(estimate\)\./,
  );
  assert.deepEqual(firstSaved, { state: "set", tokens: 200_000 });
});

test("keeps reported full-window precedence in preview while warning labels free space as an estimate", () => {
  const key = Object.freeze({ agent: "codex", model: "model-a" });
  const report = Object.freeze({ totalWindow: 180_000, freeSpace: 128_000 });
  const saved = Object.freeze({ state: "set", tokens: 200_000 });
  const draft = Object.freeze({ tokens: Object.freeze(["128000"]) });

  const preview = contextAnswerUnitPreview({
    key,
    report,
    saved,
    values: draft,
  });
  const previewText = viewText(preview);
  assert.match(
    previewText,
    /Agent reported full context window: 180000 tokens/,
  );
  assert.match(previewText, /Agent reported free space: 128000 tokens/);
  assert.match(previewText, /Proposed full context window: 128000 tokens/);
  assert.match(
    previewText,
    /The agent report takes precedence over a saved or proposed context size\./,
  );
  assert.match(
    preview.announcement ?? "",
    /The agent report takes precedence over a saved or proposed context size\./,
  );

  const warning = contextAnswerWindowConfusion({
    key,
    reportKey: key,
    reportedFreeSpace: report.freeSpace,
    draft,
  });
  assert.ok(warning !== null);
  const warningText = renderNodes(warning.body);
  assert.match(warningText, /Current free space: 128000 tokens \(estimate\)\./);
  assert.match(
    warningText,
    /Draft full context window: 128000 tokens \(estimate\)\./,
  );
  assert.match(
    warningText,
    /The numbers happen to be equal, but they describe different things\./,
  );
  assert.deepEqual(saved, { state: "set", tokens: 200_000 });
});
