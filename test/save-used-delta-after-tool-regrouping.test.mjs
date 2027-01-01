import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { prepareIndividualSaveCandidates } from "../packages/core/src/individual-save-candidates.ts";
import {
  answerSaveQuestion,
  buildSaveQuestion,
} from "../packages/core/src/save-question.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import {
  SAVE_QUESTION_ACTION,
  saveQuestionAnswer,
  saveQuestionView,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";
import {
  previewSaveChoiceFile,
  saveChoiceFilePreviewView,
} from "../packages/picker/src/save-choice-file-preview.ts";
import {
  compareSaveQuestionUsedSelection,
  saveQuestionUsedSelectionDeltaView,
} from "../packages/picker/src/save-question-used-selection-delta.ts";
import {
  rebaseSaveReviewSelection,
  saveReviewSelectionRebaseView,
} from "../packages/picker/src/save-review-selection-rebase.ts";

const TIME = "2026-12-30T14:00:00.000Z";
const COMMIT_NOTES = "3333333333333333333333333333333333333333";

const FP_ALPHA_SEARCH = `sha256:${"1".repeat(64)}`;
const FP_ALPHA_FETCH = `sha256:${"2".repeat(64)}`;
const FP_BETA_SEARCH = `sha256:${"3".repeat(64)}`;

const ALPHA_SEARCH_REF = { kind: "tool", id: "tool:alpha/search" };
const ALPHA_FETCH_REF = { kind: "tool", id: "tool:alpha/fetch" };
const BETA_SEARCH_REF = { kind: "tool", id: "tool:beta/search" };
const SKILL_NOTES_REF = { kind: "skill", id: "skill:notes" };

const ALL_REFS = [
  ALPHA_SEARCH_REF,
  ALPHA_FETCH_REF,
  BETA_SEARCH_REF,
  SKILL_NOTES_REF,
];

function refKey(ref) {
  return `${ref.kind}\0${ref.id}`;
}

function makeGroupedMetadata() {
  return [
    {
      ref: { kind: "tool", id: "alpha" },
      item: {
        kind: "tool",
        server: "alpha",
        package: "npm:@example/alpha@1.0.0",
        tools: [
          { name: "search", fingerprint: FP_ALPHA_SEARCH },
          { name: "fetch", fingerprint: FP_ALPHA_FETCH },
        ],
      },
    },
    {
      ref: { kind: "tool", id: "beta" },
      item: {
        kind: "tool",
        server: "beta",
        url: "https://beta.example/mcp",
        tools: [{ name: "search", fingerprint: FP_BETA_SEARCH }],
      },
    },
    {
      ref: SKILL_NOTES_REF,
      item: {
        kind: "skill",
        name: "notes",
        repo: "github.com/example/skills",
        path: "skills/notes",
        commit: COMMIT_NOTES,
      },
    },
  ];
}

function makeSplitReversedMetadata() {
  return [
    {
      ref: SKILL_NOTES_REF,
      item: {
        kind: "skill",
        name: "notes",
        repo: "github.com/example/skills",
        path: "skills/notes",
        commit: COMMIT_NOTES,
      },
    },
    {
      ref: BETA_SEARCH_REF,
      item: {
        kind: "tool",
        server: "beta",
        url: "https://beta.example/mcp",
        tools: [{ name: "search", fingerprint: FP_BETA_SEARCH }],
      },
    },
    {
      ref: ALPHA_FETCH_REF,
      item: {
        kind: "tool",
        server: "alpha",
        package: "npm:@example/alpha@1.0.0",
        tools: [{ name: "fetch", fingerprint: FP_ALPHA_FETCH }],
      },
    },
    {
      ref: ALPHA_SEARCH_REF,
      item: {
        kind: "tool",
        server: "alpha",
        package: "npm:@example/alpha@1.0.0",
        tools: [{ name: "search", fingerprint: FP_ALPHA_SEARCH }],
      },
    },
  ];
}

function buildCandidates(metadata) {
  const prepared = prepareIndividualSaveCandidates(ALL_REFS, metadata);
  assert.deepEqual(prepared.missing, []);
  assert.deepEqual(prepared.ambiguous, []);
  return prepared.candidates;
}

function useEvent(ref, round = 1) {
  return { type: "use", item: ref, time: TIME, round };
}

function createPutSpy() {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    async put() {
      calls += 1;
      throw new Error("put must not be called in this test");
    },
  };
}

function checkedIndexesFromHtml(html) {
  return [
    ...html.matchAll(
      /<input[^>]*name="selected"[^>]*value="([0-9]+)"[^>]*checked[^>]*>/g,
    ),
  ].map((match) => match[1]);
}

function parsedToolFingerprints(belt) {
  const entries = [];
  for (const item of belt.items) {
    if (item.kind !== "tool") continue;
    for (const tool of item.tools) {
      entries.push(`${item.server}/${tool.name}=${tool.fingerprint}`);
    }
  }
  return entries.sort();
}

function indexByRef(question, ref) {
  const key = refKey(ref);
  return question.items.findIndex((item) => refKey(item.ref) === key);
}

test("reconciles used-selection delta, rebase, and preview when two tools on the same server swap used status and reverse order", async () => {
  const initialCandidates = buildCandidates(makeGroupedMetadata());
  const refreshedCandidates = buildCandidates(
    makeSplitReversedMetadata(),
  ).toReversed();

  // Before refresh: alpha/search is used, alpha/fetch, beta/search, and skill:notes are unused.
  const initialQuestion = buildSaveQuestion({
    candidates: initialCandidates,
    events: [useEvent(ALPHA_SEARCH_REF)],
    job: "audit site tools",
    takenNames: [],
  });
  const initialSnapshot = structuredClone(initialQuestion);

  // After refresh: candidate order is reversed and alpha/fetch exchanges used status with alpha/search.
  const refreshedQuestion = buildSaveQuestion({
    candidates: refreshedCandidates,
    events: [useEvent(ALPHA_FETCH_REF, 2)],
    job: "audit site tools",
    takenNames: [],
  });
  const refreshedSnapshot = structuredClone(refreshedQuestion);

  // Verify candidate order really reversed and labels identify the correct servers.
  assert.deepEqual(
    refreshedQuestion.items.map((item) => item.ref),
    initialQuestion.items.map((item) => item.ref).toReversed(),
  );
  assert.deepEqual(
    initialQuestion.items.map((item) => item.label),
    ["alpha/search", "alpha/fetch", "beta/search", "notes"],
  );
  assert.deepEqual(
    refreshedQuestion.items.map((item) => item.label),
    ["notes", "beta/search", "alpha/fetch", "alpha/search"],
  );

  // User manually selects only alpha/fetch (deselecting alpha/search, leaving beta/search and skill:notes untouched).
  const initialFetchIndex = indexByRef(initialQuestion, ALPHA_FETCH_REF);
  const initialAnswer = saveQuestionAnswer(initialQuestion, {
    action: [SAVE_QUESTION_ACTION],
    choice: ["save"],
    name: ["site-audit-belt"],
    selected: [String(initialFetchIndex)],
  });

  // Original delta reports alpha/search left out and alpha/fetch added, with correct server labels.
  const initialDelta = compareSaveQuestionUsedSelection(
    initialQuestion,
    initialAnswer.selected,
  );
  assert.equal(initialDelta.hasChanges, true);
  assert.equal(initialDelta.initialCheckedCount, 1);
  assert.equal(initialDelta.currentSelectedCount, 1);
  assert.deepEqual(
    initialDelta.leftOutUsed.map((item) => [item.ref, item.displayLabel]),
    [[ALPHA_SEARCH_REF, "alpha/search"]],
  );
  assert.deepEqual(
    initialDelta.addedUnused.map((item) => [item.ref, item.displayLabel]),
    [[ALPHA_FETCH_REF, "alpha/fetch"]],
  );

  const initialDeltaHtml = renderNodes([
    saveQuestionUsedSelectionDeltaView(initialQuestion, initialAnswer.selected),
  ]);
  assert.match(initialDeltaHtml, /alpha\/search/);
  assert.match(initialDeltaHtml, /alpha\/fetch/);
  assert.doesNotMatch(initialDeltaHtml, /beta\/search/);

  // Rebase onto the reversed refreshed question where alpha/fetch is now used and alpha/search is unused.
  const rebase = rebaseSaveReviewSelection(
    initialQuestion,
    { name: initialAnswer.name, selected: initialAnswer.selected },
    refreshedQuestion,
  );
  assert.equal(rebase.reordered, true);
  assert.equal(rebase.namePreserved, true);
  assert.equal(rebase.name, "site-audit-belt");
  assert.equal(rebase.needsFreshReview, false);
  assert.deepEqual(rebase.selected, [ALPHA_FETCH_REF]);
  assert.deepEqual(rebase.carriedSelections, [ALPHA_FETCH_REF]);
  assert.deepEqual(rebase.carriedDeselections, [ALPHA_SEARCH_REF]);
  assert.deepEqual(rebase.followedDefaults, [SKILL_NOTES_REF, BETA_SEARCH_REF]);

  // Against refreshed defaults, the rebased selection now matches used items exactly.
  const refreshedDelta = compareSaveQuestionUsedSelection(
    refreshedQuestion,
    rebase.selected,
  );
  assert.equal(refreshedDelta.hasChanges, false);
  assert.equal(refreshedDelta.initialCheckedCount, 1);
  assert.equal(refreshedDelta.currentSelectedCount, 1);
  assert.deepEqual(refreshedDelta.leftOutUsed, []);
  assert.deepEqual(refreshedDelta.addedUnused, []);
  assert.equal(
    saveQuestionUsedSelectionDeltaView(refreshedQuestion, rebase.selected),
    null,
  );

  // Preview documents agree across the refresh and carry only the selected alpha/fetch fingerprint.
  const initialPreview = await previewSaveChoiceFile(initialQuestion, {
    name: initialAnswer.name,
    selected: initialAnswer.selected,
  });
  const refreshedPreview = await previewSaveChoiceFile(refreshedQuestion, {
    name: rebase.name,
    selected: rebase.selected,
  });

  assert.equal(initialPreview.status, "ready");
  assert.equal(refreshedPreview.status, "ready");
  assert.equal(refreshedPreview.text, initialPreview.text);

  const parsed = readBelt(refreshedPreview.text, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, "site-audit-belt");
  assert.deepEqual(
    parsed.belt.items.map((item) => item.kind),
    ["tool"],
  );
  assert.deepEqual(parsedToolFingerprints(parsed.belt), [
    `alpha/fetch=${FP_ALPHA_FETCH}`,
  ]);

  // Rebased HTML checks only the refreshed alpha/fetch index (2), never alpha/search (3), beta/search (1), or notes (0).
  const rebaseHtml = renderPage(saveReviewSelectionRebaseView(rebase));
  assert.deepEqual(checkedIndexesFromHtml(rebaseHtml), [
    String(indexByRef(refreshedQuestion, ALPHA_FETCH_REF)),
  ]);
  assert.match(rebaseHtml, /alpha\/fetch/);
  assert.match(rebaseHtml, /beta\/search/);

  // Preview view renders the exact server-qualified labels and fingerprint without mutating inputs.
  const previewHtml = renderPage(
    await saveChoiceFilePreviewView(refreshedQuestion, {
      name: rebase.name,
      selected: rebase.selected,
    }),
  );
  assert.match(previewHtml, /alpha\/fetch/);
  assert.match(previewHtml, new RegExp(FP_ALPHA_FETCH));
  assert.doesNotMatch(previewHtml, new RegExp(FP_ALPHA_SEARCH));
  assert.doesNotMatch(previewHtml, new RegExp(FP_BETA_SEARCH));

  assert.deepEqual(initialQuestion, initialSnapshot);
  assert.deepEqual(refreshedQuestion, refreshedSnapshot);
});

test("changed defaults affect only choices still following defaults after tool used-status swap", async () => {
  const initialCandidates = buildCandidates(makeGroupedMetadata());
  const refreshedCandidates = buildCandidates(
    makeSplitReversedMetadata(),
  ).toReversed();

  const initialQuestion = buildSaveQuestion({
    candidates: initialCandidates,
    events: [useEvent(ALPHA_SEARCH_REF)],
    job: "default drift check",
    takenNames: [],
  });
  const refreshedQuestion = buildSaveQuestion({
    candidates: refreshedCandidates,
    events: [useEvent(ALPHA_FETCH_REF, 2)],
    job: "default drift check",
    takenNames: [],
  });

  // Scenario A: user manually unchecked alpha/search only; alpha/fetch, beta/search, and notes follow defaults.
  const uncheckSearchOnly = rebaseSaveReviewSelection(
    initialQuestion,
    { name: "keep-search-off", selected: [] },
    refreshedQuestion,
  );
  assert.equal(uncheckSearchOnly.reordered, true);
  assert.deepEqual(uncheckSearchOnly.carriedDeselections, [ALPHA_SEARCH_REF]);
  assert.deepEqual(uncheckSearchOnly.carriedSelections, []);
  assert.deepEqual(uncheckSearchOnly.followedDefaults, [
    SKILL_NOTES_REF,
    BETA_SEARCH_REF,
    ALPHA_FETCH_REF,
  ]);
  // alpha/fetch followed its new used default; alpha/search stayed manually off; beta/search and notes stayed off.
  assert.deepEqual(uncheckSearchOnly.selected, [ALPHA_FETCH_REF]);

  const uncheckDelta = compareSaveQuestionUsedSelection(
    refreshedQuestion,
    uncheckSearchOnly.selected,
  );
  assert.equal(uncheckDelta.hasChanges, false);

  // Scenario B: user explicitly edited only alpha/fetch to be checked (leaving alpha/search following defaults).
  const checkFetchExplicitly = rebaseSaveReviewSelection(
    initialQuestion,
    {
      name: "explicit-fetch-only",
      selected: [ALPHA_SEARCH_REF, ALPHA_FETCH_REF],
      editedRefs: new Set([ALPHA_FETCH_REF]),
    },
    refreshedQuestion,
  );
  assert.equal(checkFetchExplicitly.reordered, true);
  assert.deepEqual(checkFetchExplicitly.carriedSelections, [ALPHA_FETCH_REF]);
  assert.deepEqual(checkFetchExplicitly.carriedDeselections, []);
  assert.deepEqual(checkFetchExplicitly.followedDefaults, [
    SKILL_NOTES_REF,
    BETA_SEARCH_REF,
    ALPHA_SEARCH_REF,
  ]);
  // alpha/search followed its new unused default; alpha/fetch stayed manually checked.
  assert.deepEqual(checkFetchExplicitly.selected, [ALPHA_FETCH_REF]);

  // Verify the same-named tool on beta stays distinct when beta/search is manually selected alongside alpha/fetch.
  const withBeta = rebaseSaveReviewSelection(
    initialQuestion,
    {
      name: "alpha-and-beta",
      selected: [ALPHA_FETCH_REF, BETA_SEARCH_REF],
    },
    refreshedQuestion,
  );
  assert.deepEqual(withBeta.carriedSelections, [
    BETA_SEARCH_REF,
    ALPHA_FETCH_REF,
  ]);
  assert.deepEqual(withBeta.carriedDeselections, [ALPHA_SEARCH_REF]);
  assert.deepEqual(withBeta.followedDefaults, [SKILL_NOTES_REF]);

  const withBetaDelta = compareSaveQuestionUsedSelection(
    refreshedQuestion,
    withBeta.selected,
  );
  assert.equal(withBetaDelta.hasChanges, true);
  assert.deepEqual(withBetaDelta.leftOutUsed, []);
  assert.deepEqual(
    withBetaDelta.addedUnused.map((item) => [item.ref, item.displayLabel]),
    [[BETA_SEARCH_REF, "beta/search"]],
  );

  const withBetaPreview = await previewSaveChoiceFile(refreshedQuestion, {
    name: withBeta.name,
    selected: withBeta.selected,
  });
  assert.equal(withBetaPreview.status, "ready");
  const parsedWithBeta = readBelt(withBetaPreview.text, "local");
  assert.equal(parsedWithBeta.ok, true);
  assert.deepEqual(parsedToolFingerprints(parsedWithBeta.belt), [
    `alpha/fetch=${FP_ALPHA_FETCH}`,
    `beta/search=${FP_BETA_SEARCH}`,
  ]);

  // Parsed preview members and fingerprints are independent of candidate order.
  const forwardWithBetaPreview = await previewSaveChoiceFile(initialQuestion, {
    name: withBeta.name,
    selected: [ALPHA_FETCH_REF, BETA_SEARCH_REF],
  });
  assert.equal(forwardWithBetaPreview.status, "ready");
  const parsedForwardWithBeta = readBelt(forwardWithBetaPreview.text, "local");
  assert.equal(parsedForwardWithBeta.ok, true);
  assert.equal(parsedForwardWithBeta.belt.name, parsedWithBeta.belt.name);
  assert.equal(parsedForwardWithBeta.belt.version, parsedWithBeta.belt.version);
  assert.deepEqual(
    parsedToolFingerprints(parsedForwardWithBeta.belt),
    parsedToolFingerprints(parsedWithBeta.belt),
  );
});

test("cancel, not-now, and opt-out paths never call the supplied save function", async () => {
  const candidates = buildCandidates(makeSplitReversedMetadata()).toReversed();
  const question = buildSaveQuestion({
    candidates,
    events: [useEvent(ALPHA_FETCH_REF)],
    job: "no-write check",
    takenNames: [],
  });
  const fetchIndex = String(indexByRef(question, ALPHA_FETCH_REF));
  const betaIndex = String(indexByRef(question, BETA_SEARCH_REF));

  // Rendering the form, delta, and preview must never write.
  renderPage(saveQuestionView(question, { selected: [ALPHA_FETCH_REF] }));
  saveQuestionUsedSelectionDeltaView(question, [ALPHA_FETCH_REF]);
  await previewSaveChoiceFile(question, { selected: [ALPHA_FETCH_REF] });

  const spy = createPutSpy();

  const notNow = await submitSaveQuestion(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["not-now"],
      name: ["never-written"],
      selected: [fetchIndex, betaIndex],
    },
    spy.put,
  );
  assert.equal(notNow.result.status, "not-saved");
  assert.equal(spy.calls, 0);

  const neverAsk = await submitSaveQuestion(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["never-in-project"],
      name: ["never-written"],
      selected: [fetchIndex],
    },
    spy.put,
  );
  assert.equal(neverAsk.result.status, "opt-out");
  assert.equal(spy.calls, 0);

  const cancelledAction = await submitSaveQuestion(
    question,
    {
      action: ["cancel"],
      choice: ["save"],
      name: ["never-written"],
      selected: [fetchIndex],
    },
    spy.put,
  );
  assert.equal(cancelledAction.result.status, "not-saved");
  assert.equal(spy.calls, 0);

  const cancelledChoice = await answerSaveQuestion(
    question,
    {
      choice: "cancel",
      name: "never-written",
      selected: [ALPHA_FETCH_REF],
    },
    spy.put,
  );
  assert.equal(cancelledChoice.status, "not-saved");
  assert.equal(spy.calls, 0);

  const nullAnswer = await answerSaveQuestion(question, null, spy.put);
  assert.equal(nullAnswer.status, "not-saved");
  assert.equal(spy.calls, 0);
});
