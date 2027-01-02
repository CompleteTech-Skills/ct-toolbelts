import assert from "node:assert/strict";
import test from "node:test";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import {
  SAVE_QUESTION_ACTION,
  saveQuestionView,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";
import {
  previewSaveNameFromSelection,
  resolveSaveNamePreview,
} from "../packages/picker/src/save-name-suggestion.ts";
import {
  applySaveSelectionRepositoryReview,
  openSaveSelectionRepositoryReview,
  SAVE_SELECTION_REPO_ACTION,
  SAVE_SELECTION_REPO_CHOICE_FIELD,
  SAVE_SELECTION_REPO_OPEN_FIELD,
  summarizeSaveSelectionByRepository,
} from "../packages/picker/src/save-selection-by-repository.ts";

const TIME = "2026-12-30T10:00:00.000Z";
const REPO_ALPHA = "github.com/example/repo-alpha";
const REPO_BETA = "github.com/example/repo-beta";
const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const COMMIT_C = "c".repeat(40);
const COMMIT_D = "d".repeat(40);
const TOOL_FP = `sha256:${"1".repeat(64)}`;

const REF_ALPHA_USED = { kind: "skill", id: "skill:alpha-used" };
const REF_ALPHA_UNUSED = { kind: "skill", id: "skill:alpha-unused" };
const REF_BETA_USED = { kind: "skill", id: "skill:beta-used" };
const REF_BETA_UNUSED = { kind: "skill", id: "skill:beta-unused" };
const REF_TOOL = { kind: "tool", id: "tool:site/links" };

const wireRef = (ref) => JSON.stringify([ref.kind, ref.id]);

function refKey(ref) {
  return `${ref.kind}\0${ref.id}`;
}

function makeQuestion(takenNames = []) {
  const candidates = [
    {
      ref: REF_ALPHA_USED,
      item: {
        kind: "skill",
        name: "lint",
        repo: REPO_ALPHA,
        path: "skills/lint",
        commit: COMMIT_A,
      },
    },
    {
      ref: REF_ALPHA_UNUSED,
      item: {
        kind: "skill",
        name: "fmt",
        repo: REPO_ALPHA,
        path: "skills/fmt",
        commit: COMMIT_B,
      },
    },
    {
      ref: REF_BETA_USED,
      item: {
        kind: "skill",
        name: "chk",
        repo: REPO_BETA,
        path: "skills/chk",
        commit: COMMIT_C,
      },
    },
    {
      ref: REF_BETA_UNUSED,
      item: {
        kind: "skill",
        name: "aud",
        repo: REPO_BETA,
        path: "skills/aud",
        commit: COMMIT_D,
      },
    },
    {
      ref: REF_TOOL,
      item: {
        kind: "tool",
        server: "site",
        package: "npm:@example/site@1.0.0",
        tools: [{ name: "links", fingerprint: TOOL_FP }],
      },
    },
  ];
  const events = [
    ...candidates.map((candidate) => ({
      type: "load",
      item: candidate.ref,
      cause: "user",
      time: TIME,
      round: 1,
    })),
    { type: "use", item: REF_ALPHA_USED, time: TIME, round: 1 },
    { type: "use", item: REF_BETA_USED, time: TIME, round: 1 },
    { type: "use", item: REF_TOOL, time: TIME, round: 1 },
  ];
  return buildSaveQuestion({
    candidates,
    events,
    job: "original audit",
    takenNames,
  });
}

function createRecordingLibrary(existingNames = []) {
  const stored = new Map();
  for (const name of existingNames) {
    stored.set(name.toLowerCase(), { id: `existing:${name}`, text: null });
  }
  const calls = [];
  const put = async (text, origin) => {
    const parsed = JSON.parse(text);
    calls.push({ text, origin, parsed });
    const key = String(parsed.name).toLowerCase();
    if (stored.has(key)) {
      return { status: "exists" };
    }
    const entry = { id: `saved:${parsed.name}`, text };
    stored.set(key, entry);
    return { status: "stored", entry: { id: entry.id } };
  };
  return { calls, stored, put };
}

function collectFormValues(view) {
  const values = {};
  function walk(node) {
    if (typeof node === "string") return;
    if (node.tag === "input") {
      const { type, name, value, checked } = node.attrs;
      if (
        name &&
        (type === "hidden" ||
          type === "text" ||
          (type === "checkbox" && checked))
      ) {
        (values[name] ??= []).push(value ?? "");
      }
    }
    node.children.forEach(walk);
  }
  const form = view.body.find((node) => node.tag === "form");
  assert.ok(form, "expected a form in picker view");
  walk(form);
  return values;
}

function editRepositoryGroup(
  question,
  repo,
  state,
  selectedRefs,
  choice = "apply",
) {
  const opened = openSaveSelectionRepositoryReview(
    question,
    {
      action: [SAVE_SELECTION_REPO_ACTION],
      [SAVE_SELECTION_REPO_OPEN_FIELD]: [repo],
    },
    state,
  );
  assert.ok(opened, `expected review view to open for ${repo}`);
  const hiddenValues = collectFormValues(opened.view);
  const applied = applySaveSelectionRepositoryReview(
    question,
    {
      ...hiddenValues,
      action: [SAVE_SELECTION_REPO_ACTION],
      [SAVE_SELECTION_REPO_CHOICE_FIELD]: [choice],
      selected: selectedRefs.map(wireRef),
    },
    opened.state,
  );
  assert.ok(applied, `expected review action ${choice} to succeed for ${repo}`);
  return applied;
}

function selectionIndexes(question, selectedRefs) {
  const wanted = new Set(selectedRefs.map(refKey));
  return question.items.flatMap((entry, index) =>
    wanted.has(refKey(entry.ref)) ? [String(index)] : [],
  );
}

test("suggested name tracks clearing one group, choosing an unused sibling, and restoring original choices", () => {
  const q = makeQuestion();
  const originalSnapshot = structuredClone(q);
  const lib = createRecordingLibrary();

  assert.equal(q.suggestedName, "original-audit");
  assert.deepEqual(
    q.items.map((item) => ({ id: item.ref.id, checked: item.checked })),
    [
      { id: "skill:alpha-used", checked: true },
      { id: "skill:alpha-unused", checked: false },
      { id: "skill:beta-used", checked: true },
      { id: "skill:beta-unused", checked: false },
      { id: "tool:site/links", checked: true },
    ],
  );

  // Clear repo-alpha while keeping repo-beta's used skill and the tool.
  const cleared = editRepositoryGroup(q, REPO_ALPHA, {}, []);
  assert.equal(cleared.status, "applied");
  assert.equal(cleared.selectedCount, 0);
  assert.equal(cleared.totalCount, 2);
  assert.deepEqual(cleared.state.selected, [REF_BETA_USED, REF_TOOL]);

  const clearedSummary = summarizeSaveSelectionByRepository(q, cleared.state);
  assert.equal(clearedSummary.selectedCount, 2);
  assert.equal(clearedSummary.selectedToolCount, 1);
  assert.equal(
    clearedSummary.repositories.find((g) => g.repo === REPO_BETA)
      ?.selectedCount,
    1,
  );

  const clearedPreview = previewSaveNameFromSelection(
    q,
    clearedSummary.name,
    cleared.state.selected,
    [],
  );
  assert.deepEqual(clearedPreview, {
    status: "preview",
    currentName: "original-audit",
    suggestedName: "chk-site-links",
  });
  // Input order does not change the suggestion; question order governs it.
  assert.deepEqual(
    previewSaveNameFromSelection(
      q,
      clearedSummary.name,
      [REF_TOOL, REF_BETA_USED],
      [],
    ),
    clearedPreview,
  );

  // Choose the unused sibling in repo-alpha.
  const sibling = editRepositoryGroup(q, REPO_ALPHA, cleared.state, [
    REF_ALPHA_UNUSED,
  ]);
  assert.equal(sibling.status, "applied");
  assert.equal(sibling.selectedCount, 1);
  assert.deepEqual(sibling.state.selected, [
    REF_ALPHA_UNUSED,
    REF_BETA_USED,
    REF_TOOL,
  ]);

  const siblingPreview = previewSaveNameFromSelection(
    q,
    sibling.state.name ?? q.suggestedName,
    sibling.state.selected,
    [],
  );
  assert.deepEqual(siblingPreview, {
    status: "preview",
    currentName: "original-audit",
    suggestedName: "fmt-chk-site-links",
  });

  // Return to the original used skill in repo-alpha.
  const restored = editRepositoryGroup(q, REPO_ALPHA, sibling.state, [
    REF_ALPHA_USED,
  ]);
  assert.equal(restored.status, "applied");
  assert.equal(restored.selectedCount, 1);
  assert.deepEqual(restored.state.selected, [
    REF_ALPHA_USED,
    REF_BETA_USED,
    REF_TOOL,
  ]);

  const restoredPreview = previewSaveNameFromSelection(
    q,
    restored.state.name ?? q.suggestedName,
    restored.state.selected,
    [],
  );
  assert.deepEqual(restoredPreview, {
    status: "preview",
    currentName: "original-audit",
    suggestedName: "lint-chk-site-links",
  });

  assert.deepEqual(q, originalSnapshot);
  assert.equal(lib.calls.length, 0);
});

test("handles taken suggestions, manually typed names, and keep vs replace choices", () => {
  const q = makeQuestion();
  const typedName = "team-audit-draft";
  const initialDraft = {
    name: typedName,
    selected: [REF_ALPHA_USED, REF_BETA_USED, REF_TOOL],
  };

  const edited = editRepositoryGroup(q, REPO_ALPHA, initialDraft, [
    REF_ALPHA_UNUSED,
  ]);
  assert.equal(edited.status, "applied");
  assert.equal(edited.state.name, typedName);
  assert.deepEqual(edited.state.selected, [
    REF_ALPHA_UNUSED,
    REF_BETA_USED,
    REF_TOOL,
  ]);

  // Taken suggestion triggers a case-insensitive numeric suffix without
  // mutating the typed name.
  const preview = previewSaveNameFromSelection(
    q,
    edited.state.name,
    edited.state.selected,
    ["FMT-CHK-SITE-LINKS"],
  );
  assert.deepEqual(preview, {
    status: "preview",
    currentName: typedName,
    suggestedName: "fmt-chk-site-links-2",
  });

  const keptName = resolveSaveNamePreview(preview, "keep-name");
  assert.equal(keptName, typedName);
  const keptForm = collectFormValues(
    saveQuestionView(q, { name: keptName, selected: edited.state.selected }),
  );
  assert.deepEqual(keptForm.name, [typedName]);
  assert.deepEqual(
    keptForm.selected,
    selectionIndexes(q, [REF_ALPHA_UNUSED, REF_BETA_USED, REF_TOOL]),
  );

  const replacedName = resolveSaveNamePreview(preview, "use-suggestion");
  assert.equal(replacedName, "fmt-chk-site-links-2");
  const replacedForm = collectFormValues(
    saveQuestionView(q, {
      name: replacedName,
      selected: edited.state.selected,
    }),
  );
  assert.deepEqual(replacedForm.name, ["fmt-chk-site-links-2"]);
  assert.deepEqual(
    replacedForm.selected,
    selectionIndexes(q, [REF_ALPHA_UNUSED, REF_BETA_USED, REF_TOOL]),
  );
});

test("empty-selection outcome and cancel preserve checks outside the edited group", async () => {
  const q = makeQuestion();
  const lib = createRecordingLibrary();

  // Cancelling a clearing edit keeps the draft name, checks, and suggestion.
  const cancelled = editRepositoryGroup(
    q,
    REPO_ALPHA,
    {
      name: "keep-my-name",
      selected: [REF_ALPHA_USED, REF_BETA_USED, REF_TOOL],
    },
    [],
    "cancel",
  );
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.state.name, "keep-my-name");
  assert.deepEqual(cancelled.state.selected, [
    REF_ALPHA_USED,
    REF_BETA_USED,
    REF_TOOL,
  ]);

  // Clearing repo-alpha when repo-beta and the tool are checked is not empty.
  const partialClear = editRepositoryGroup(q, REPO_ALPHA, cancelled.state, []);
  assert.equal(partialClear.status, "applied");
  assert.deepEqual(partialClear.state.selected, [REF_BETA_USED, REF_TOOL]);
  const partialPreview = previewSaveNameFromSelection(
    q,
    partialClear.state.name,
    partialClear.state.selected,
    [],
  );
  assert.equal(partialPreview.status, "preview");
  assert.equal(partialPreview.suggestedName, "chk-site-links");

  // When only repo-alpha remains checked, clearing it produces empty-selection.
  const onlyAlpha = {
    name: "keep-my-name",
    selected: [REF_ALPHA_USED],
  };
  const emptied = editRepositoryGroup(q, REPO_ALPHA, onlyAlpha, []);
  assert.equal(emptied.status, "applied");
  assert.deepEqual(emptied.state.selected, []);

  const emptyPreview = previewSaveNameFromSelection(
    q,
    emptied.state.name,
    emptied.state.selected,
    [],
  );
  assert.deepEqual(emptyPreview, { status: "empty-selection" });
  assert.equal(resolveSaveNamePreview(emptyPreview, "keep-name"), null);
  assert.equal(resolveSaveNamePreview(emptyPreview, "use-suggestion"), null);

  const emptySubmit = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: [emptied.state.name],
      selected: [],
    },
    lib.put,
  );
  assert.equal(emptySubmit.result.status, "invalid");
  assert.equal(lib.calls.length, 0);
});

test("preview and dismissal never write a belt; explicit save writes exact edited selection", async () => {
  const q = makeQuestion();
  const lib = createRecordingLibrary(["fmt-chk-site-links"]);

  const edited = editRepositoryGroup(
    q,
    REPO_ALPHA,
    {
      name: "manual-name",
      selected: [REF_ALPHA_USED, REF_BETA_USED, REF_TOOL],
    },
    [REF_ALPHA_UNUSED],
  );
  const preview = previewSaveNameFromSelection(
    q,
    edited.state.name,
    edited.state.selected,
    ["fmt-chk-site-links"],
  );
  assert.equal(preview.status, "preview");
  assert.equal(preview.suggestedName, "fmt-chk-site-links-2");
  assert.equal(lib.calls.length, 0);

  const notNow = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["not-now"],
      name: [resolveSaveNamePreview(preview, "keep-name")],
      selected: selectionIndexes(q, edited.state.selected),
    },
    lib.put,
  );
  assert.equal(notNow.result.status, "not-saved");
  assert.equal(lib.calls.length, 0);

  const optOut = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["never-in-project"],
      name: [resolveSaveNamePreview(preview, "use-suggestion")],
      selected: selectionIndexes(q, edited.state.selected),
    },
    lib.put,
  );
  assert.equal(optOut.result.status, "opt-out");
  assert.equal(lib.calls.length, 0);

  // Explicit save with the already-taken base name reports name-taken.
  const collision = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["fmt-chk-site-links"],
      selected: selectionIndexes(q, edited.state.selected),
    },
    lib.put,
  );
  assert.equal(collision.result.status, "name-taken");
  assert.equal(lib.calls.length, 1);

  // Explicit save with the replaced suggestion stores only the edited selection.
  const saved = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: [resolveSaveNamePreview(preview, "use-suggestion")],
      selected: selectionIndexes(q, edited.state.selected),
    },
    lib.put,
  );
  assert.equal(saved.result.status, "saved");
  assert.equal(lib.calls.length, 2);

  const written = lib.calls[1].parsed;
  assert.equal(lib.calls[1].origin, "saved");
  assert.equal(written.format_version, 1);
  assert.equal(written.version, "1.0.0");
  assert.equal(written.name, "fmt-chk-site-links-2");
  assert.deepEqual(
    written.items.map((item) =>
      item.kind === "skill"
        ? `skill:${item.repo}/${item.path}`
        : `tool:${item.server}/${item.tools.map((t) => t.name).join(",")}`,
    ),
    [
      `skill:${REPO_ALPHA}/skills/fmt`,
      `skill:${REPO_BETA}/skills/chk`,
      "tool:site/links",
    ],
  );
});
