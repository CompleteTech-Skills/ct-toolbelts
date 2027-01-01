import assert from "node:assert/strict";
import test from "node:test";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import {
  analyzeContextAnswerActiveSource,
  contextAnswerActiveSourceView,
} from "../packages/picker/src/context-answer-active-source.ts";
import {
  contextEditorLateReportReview,
  summarizeLateReportEdit,
} from "../packages/picker/src/context-editor-late-report-review.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function memoryFile(initial) {
  let content = initial;
  let writes = 0;
  return {
    get content() {
      return content;
    },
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

function seeded(entries) {
  const map = {};
  for (const [key, value] of entries) {
    map[JSON.stringify([key.agent, key.model])] = value;
  }
  return JSON.stringify(map);
}

const ABSENT = { totalWindow: null, freeSpace: null };
const REPORTED_128K = { totalWindow: 128_000, freeSpace: null };

test("keeps an equal unsaved draft separate from a differing saved fallback across incomplete, candidate, and cleared input", async () => {
  const key = { agent: "codex", model: "model-alpha" };
  const file = memoryFile(seeded([[key, 64_000]]));
  const flow = createContextPromptFlow(openContextSizes(file));

  const state = await flow.edit({
    key,
    report: REPORTED_128K,
    personPresent: true,
  });

  const cases = [
    {
      draft: "128,000",
      expectedStatus: "incomplete",
      expectedDisplay: "128,000",
      expectedNote: /preserved as text and is not treated as a measurement/i,
    },
    {
      draft: "128000",
      expectedStatus: "candidate",
      expectedDisplay: "128000",
      expectedNote:
        /preserved as text and is not saved or treated as a measurement/i,
    },
    {
      draft: "",
      expectedStatus: "empty",
      expectedDisplay: "(empty)",
      expectedNote: /draft is empty and is not treated as a measurement/i,
    },
  ];

  for (const {
    draft,
    expectedStatus,
    expectedDisplay,
    expectedNote,
  } of cases) {
    const summary = summarizeLateReportEdit({
      state,
      draft,
      previousReport: ABSENT,
    });
    const view = contextEditorLateReportReview({
      state,
      draft,
      previousReport: ABSENT,
    });
    const html = renderNodes(view.body);

    assert.equal(summary.reportStatus, "arrived");
    assert.equal(summary.draftText, draft);
    assert.equal(summary.draftStatus, expectedStatus);
    assert.equal(summary.savedFallbackLabel, "64000 tokens (estimate)");
    assert.equal(summary.reportedWindowLabel, "128000 tokens");
    assert.equal(
      summary.appliesNow,
      "Applies now: reported total window (128000 tokens).",
    );
    assert.match(
      summary.ifReportingStops,
      /saved fallback \(64000 tokens, estimate\) would apply for codex \/ model-alpha/,
    );
    assert.match(summary.draftNote, expectedNote);

    assert.match(html, /data-report-transition="arrived"/);
    assert.match(html, /data-report-status="differs"/);
    assert.doesNotMatch(html, /data-report-status="matches"/);
    assert.equal(
      html.includes(
        `Draft (not saved)</dt><dd><code>${expectedDisplay}</code></dd>`,
      ),
      true,
    );
    assert.match(
      html,
      /Saved fallback<\/dt><dd>64000 tokens \(estimate\)<\/dd>/,
    );
    assert.match(html, /Reported total window<\/dt><dd>128000 tokens<\/dd>/);
    assert.match(
      html,
      /Reported total window \(128000 tokens\) differs from saved answer \(64000 tokens\)\./,
    );
    assert.match(
      html,
      /Saved answer \(64000 tokens\) is kept for codex \/ model-alpha if reporting stops\./,
    );
    assert.doesNotMatch(html, /<form|<input|<button/);
  }

  assert.deepEqual(state.saved, { state: "set", tokens: 64_000 });
  assert.equal(file.writes, 0);
});

test("removes and restores the report while a second model has the same saved number", async () => {
  const modelA = { agent: "codex", model: "model-alpha" };
  const modelB = { agent: "codex", model: "model-beta" };
  const file = memoryFile(
    seeded([
      [modelA, 64_000],
      [modelB, 128_000],
    ]),
  );
  const flow = createContextPromptFlow(openContextSizes(file));

  // Model A: report disappears while draft equals 128000
  const aRemovedState = await flow.edit({
    key: modelA,
    report: ABSENT,
    personPresent: true,
  });

  for (const [draft, expectedStatus] of [
    ["128,000", "incomplete"],
    ["128000", "candidate"],
    ["", "empty"],
  ]) {
    const summary = summarizeLateReportEdit({
      state: aRemovedState,
      draft,
      previousReport: REPORTED_128K,
    });
    const html = renderNodes(
      contextEditorLateReportReview({
        state: aRemovedState,
        draft,
        previousReport: REPORTED_128K,
      }).body,
    );

    assert.equal(summary.reportStatus, "disappeared");
    assert.equal(summary.draftStatus, expectedStatus);
    assert.equal(summary.savedFallbackLabel, "64000 tokens (estimate)");
    assert.equal(
      summary.appliesNow,
      "Applies now: saved fallback (64000 tokens, estimate).",
    );
    assert.equal(summary.freeSpaceLabel, "Free space: 64000 tokens (estimate)");
    assert.match(html, /data-report-transition="disappeared"/);
    assert.match(html, /data-report-status="saved-only"/);
    assert.match(html, /Free space: 64000 tokens \(estimate\)/);
    assert.doesNotMatch(html, /model-beta/);
    assert.doesNotMatch(html, /128000 tokens/);
  }

  // Model B: same saved number (128000) stays isolated during removal and return
  const bRemovedState = await flow.edit({
    key: modelB,
    report: ABSENT,
    personPresent: true,
  });
  const bRemovedSummary = summarizeLateReportEdit({
    state: bRemovedState,
    draft: "128000",
    previousReport: REPORTED_128K,
  });
  const bRemovedHtml = renderNodes(
    contextEditorLateReportReview({
      state: bRemovedState,
      draft: "128000",
      previousReport: REPORTED_128K,
    }).body,
  );
  assert.equal(bRemovedSummary.reportStatus, "disappeared");
  assert.equal(bRemovedSummary.savedFallbackLabel, "128000 tokens (estimate)");
  assert.equal(
    bRemovedSummary.appliesNow,
    "Applies now: saved fallback (128000 tokens, estimate).",
  );
  assert.equal(
    bRemovedSummary.freeSpaceLabel,
    "Free space: 128000 tokens (estimate)",
  );
  assert.match(bRemovedHtml, /data-report-status="saved-only"/);
  assert.doesNotMatch(bRemovedHtml, /model-alpha/);
  assert.doesNotMatch(bRemovedHtml, /64000 tokens/);

  // Bring the 128000 report back for both models
  const aReturnedState = await flow.edit({
    key: modelA,
    report: REPORTED_128K,
    personPresent: true,
  });
  const aReturnedSummary = summarizeLateReportEdit({
    state: aReturnedState,
    draft: "128000",
    previousReport: ABSENT,
  });
  const aReturnedHtml = renderNodes(
    contextEditorLateReportReview({
      state: aReturnedState,
      draft: "128000",
      previousReport: ABSENT,
    }).body,
  );
  assert.equal(aReturnedSummary.reportStatus, "arrived");
  assert.equal(aReturnedSummary.draftStatus, "candidate");
  assert.equal(aReturnedSummary.savedFallbackLabel, "64000 tokens (estimate)");
  assert.equal(
    aReturnedSummary.appliesNow,
    "Applies now: reported total window (128000 tokens).",
  );
  assert.match(
    aReturnedSummary.ifReportingStops,
    /saved fallback \(64000 tokens, estimate\) would apply for codex \/ model-alpha/,
  );
  assert.match(aReturnedHtml, /data-report-transition="arrived"/);
  assert.match(aReturnedHtml, /data-report-status="differs"/);
  assert.doesNotMatch(aReturnedHtml, /model-beta/);

  const bReturnedState = await flow.edit({
    key: modelB,
    report: REPORTED_128K,
    personPresent: true,
  });
  const bReturnedSummary = summarizeLateReportEdit({
    state: bReturnedState,
    draft: "128000",
    previousReport: ABSENT,
  });
  const bReturnedHtml = renderNodes(
    contextEditorLateReportReview({
      state: bReturnedState,
      draft: "128000",
      previousReport: ABSENT,
    }).body,
  );
  assert.equal(bReturnedSummary.reportStatus, "arrived");
  assert.equal(bReturnedSummary.savedFallbackLabel, "128000 tokens (estimate)");
  assert.match(bReturnedHtml, /data-report-transition="arrived"/);
  assert.match(bReturnedHtml, /data-report-status="matches"/);
  assert.match(
    bReturnedHtml,
    /Reported total window \(128000 tokens\) matches saved answer \(128000 tokens\)\./,
  );
  assert.doesNotMatch(bReturnedHtml, /model-alpha/);
  assert.doesNotMatch(bReturnedHtml, /64000 tokens/);

  assert.equal(file.writes, 0);
});

test("aligns late report editor summary and wording with active source explanations for each model", async () => {
  const modelA = { agent: "codex", model: "model-alpha" };
  const modelB = { agent: "codex", model: "model-beta" };
  const file = memoryFile(
    seeded([
      [modelA, 64_000],
      [modelB, 128_000],
    ]),
  );
  const flow = createContextPromptFlow(openContextSizes(file));

  const observations = [
    { key: modelA, phase: "session-start", report: REPORTED_128K, label: "A1" },
    { key: modelB, phase: "session-start", report: REPORTED_128K, label: "B1" },
    { key: modelA, phase: "session-start", report: ABSENT, label: "A2" },
    { key: modelB, phase: "session-start", report: ABSENT, label: "B2" },
    { key: modelA, phase: "session-start", report: REPORTED_128K, label: "A3" },
    { key: modelB, phase: "session-start", report: REPORTED_128K, label: "B3" },
  ];

  // Incomplete draft ignored in active source comparison
  const aIncomplete = analyzeContextAnswerActiveSource({
    key: modelA,
    saved: { state: "set", tokens: 64_000 },
    proposed: { tokens: ["128,000"] },
    observations,
  });
  assert.equal(aIncomplete.proposed.status, "invalid");
  assert.equal(aIncomplete.ignoredObservations, 3);
  assert.equal(aIncomplete.summary.triggersPrompt, false);
  assert.equal(aIncomplete.summary.writesSettings, false);

  // Complete candidate draft is a preview only and would change only A2
  const aCandidate = analyzeContextAnswerActiveSource({
    key: modelA,
    saved: { state: "set", tokens: 64_000 },
    proposed: { tokens: ["128000"] },
    observations,
  });
  assert.equal(aCandidate.proposed.status, "valid");
  assert.deepEqual(
    aCandidate.observations.map((entry) => entry.saved.status),
    ["superseded", "active", "superseded"],
  );
  assert.deepEqual(
    aCandidate.observations.map((entry) => entry.wouldChangeFreeSpace),
    [false, true, false],
  );
  assert.equal(
    aCandidate.observations[1].saved.freeSpaceLabel,
    "Free space: 64000 tokens (estimate)",
  );
  assert.equal(
    aCandidate.observations[1].proposed?.freeSpaceLabel,
    "Free space: 128000 tokens (estimate)",
  );
  assert.match(
    aCandidate.headline,
    /codex \/ model-alpha: saved answer \(saved 64000 tokens\) is active in 1, superseded in 2, and insufficient in 0 of 3 reports\./,
  );

  // Cleared field clears the proposed draft cleanly
  const aCleared = analyzeContextAnswerActiveSource({
    key: modelA,
    saved: { state: "set", tokens: 64_000 },
    proposed: { tokens: [""] },
    observations,
  });
  assert.equal(aCleared.proposed.status, "none");

  // Compare editor summaries for Model A against active-source outcomes
  const aEditReturned = await flow.edit({
    key: modelA,
    report: REPORTED_128K,
    personPresent: true,
  });
  const aEditReturnedSummary = summarizeLateReportEdit({
    state: aEditReturned,
    draft: "128000",
    previousReport: ABSENT,
  });
  assert.equal(aCandidate.observations[2].saved.status, "superseded");
  assert.match(
    aEditReturnedSummary.appliesNow,
    /reported total window \(128000 tokens\)/,
  );
  assert.match(
    aCandidate.observations[2].saved.explanation,
    /reported total window/,
  );

  const aEditRemoved = await flow.edit({
    key: modelA,
    report: ABSENT,
    personPresent: true,
  });
  const aEditRemovedSummary = summarizeLateReportEdit({
    state: aEditRemoved,
    draft: "128000",
    previousReport: REPORTED_128K,
  });
  assert.equal(aCandidate.observations[1].saved.status, "active");
  assert.equal(
    aEditRemovedSummary.freeSpaceLabel,
    aCandidate.observations[1].saved.freeSpaceLabel,
  );

  // Model B active-source view stays completely separate from Model A
  const bReport = analyzeContextAnswerActiveSource({
    key: modelB,
    saved: { state: "set", tokens: 128_000 },
    proposed: { tokens: ["128000"] },
    observations,
  });
  assert.equal(bReport.ignoredObservations, 3);
  assert.equal(bReport.summary.affectedCount, 0);
  assert.equal(bReport.observations[1].saved.status, "active");
  assert.equal(
    bReport.observations[1].saved.freeSpaceLabel,
    "Free space: 128000 tokens (estimate)",
  );
  const bSourceHtml = renderNodes(
    contextAnswerActiveSourceView({
      key: modelB,
      saved: { state: "set", tokens: 128_000 },
      proposed: { tokens: ["128000"] },
      observations,
    }).body,
  );
  assert.match(bSourceHtml, /codex \/ model-beta/);
  assert.match(bSourceHtml, /Free space: 128000 tokens \(estimate\)/);
  assert.doesNotMatch(bSourceHtml, /model-alpha/);
  assert.doesNotMatch(bSourceHtml, /64000 tokens/);

  assert.equal(file.writes, 0);
});

test("never treats an equal draft number as a saved answer when the model is unanswered or skipped", async () => {
  const unasked = { agent: "codex", model: "unasked-equal-draft" };
  const skipped = { agent: "codex", model: "skipped-equal-draft" };
  const file = memoryFile(undefined);
  const store = openContextSizes(file);
  const flow = createContextPromptFlow(store);

  // Fixture: record skipped directly in memory store via separate flow only once
  // so the test below reads it without mutating preferences during review.
  const seedFile = memoryFile(
    JSON.stringify({
      [JSON.stringify([skipped.agent, skipped.model])]: "skipped",
    }),
  );
  const skippedFlow = createContextPromptFlow(openContextSizes(seedFile));

  const unaskedState = await flow.edit({
    key: unasked,
    report: REPORTED_128K,
    personPresent: true,
  });
  for (const draft of ["128,000", "128000", ""]) {
    const summary = summarizeLateReportEdit({
      state: unaskedState,
      draft,
      previousReport: ABSENT,
    });
    const html = renderNodes(
      contextEditorLateReportReview({
        state: unaskedState,
        draft,
        previousReport: ABSENT,
      }).body,
    );
    assert.equal(summary.savedFallbackLabel, "Not set yet (unanswered)");
    assert.match(
      summary.ifReportingStops,
      /no saved fallback would apply because this prompt is unanswered for codex \/ unasked-equal-draft; capacity would be unknown/,
    );
    assert.match(html, /data-report-status="unasked"/);
    assert.doesNotMatch(html, /data-report-status="matches"/);
  }

  const unaskedSource = analyzeContextAnswerActiveSource({
    key: unasked,
    saved: { state: "unasked" },
    proposed: { tokens: ["128000"] },
    observations: [
      { key: unasked, phase: "session-start", report: ABSENT, label: "U1" },
    ],
  });
  assert.equal(unaskedSource.observations[0].saved.status, "insufficient");
  assert.equal(unaskedSource.observations[0].saved.freeSpaceState, "unknown");
  assert.equal(
    unaskedSource.observations[0].saved.freeSpaceLabel,
    "Free space not known",
  );

  const skippedState = await skippedFlow.edit({
    key: skipped,
    report: REPORTED_128K,
    personPresent: true,
  });
  for (const draft of ["128,000", "128000", ""]) {
    const summary = summarizeLateReportEdit({
      state: skippedState,
      draft,
      previousReport: ABSENT,
    });
    const html = renderNodes(
      contextEditorLateReportReview({
        state: skippedState,
        draft,
        previousReport: ABSENT,
      }).body,
    );
    assert.equal(summary.savedFallbackLabel, "Skipped (no saved context size)");
    assert.match(
      summary.ifReportingStops,
      /no saved fallback would apply because this prompt was skipped for codex \/ skipped-equal-draft; capacity would be unknown/,
    );
    assert.match(html, /data-report-status="skipped"/);
    assert.doesNotMatch(html, /data-report-status="matches"/);
  }

  const skippedSource = analyzeContextAnswerActiveSource({
    key: skipped,
    saved: { state: "skipped" },
    proposed: { tokens: ["128000"] },
    observations: [
      { key: skipped, phase: "session-start", report: ABSENT, label: "S1" },
    ],
  });
  assert.equal(skippedSource.observations[0].saved.status, "insufficient");
  assert.equal(skippedSource.observations[0].saved.freeSpaceState, "unknown");
  assert.equal(
    skippedSource.observations[0].saved.freeSpaceLabel,
    "Free space not known",
  );

  assert.equal(file.writes, 0);
  assert.equal(seedFile.writes, 0);
});
