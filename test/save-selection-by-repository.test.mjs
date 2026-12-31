import assert from "node:assert/strict";
import test from "node:test";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  SAVE_QUESTION_ACTION,
  saveQuestionView,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";
import {
  applySaveSelectionRepositoryReview,
  openSaveSelectionRepositoryReview,
  SAVE_SELECTION_REPO_ACTION,
  SAVE_SELECTION_REPO_CHOICE_FIELD,
  SAVE_SELECTION_REPO_FIELD,
  SAVE_SELECTION_REPO_OPEN_FIELD,
  saveSelectionByRepositoryOverviewView,
  saveSelectionRepositoryReviewView,
  summarizeSaveSelectionByRepository,
} from "../packages/picker/src/save-selection-by-repository.ts";

const wireRef = (ref) => JSON.stringify([ref.kind, ref.id]);

const TIME = "2026-12-30T10:00:00.000Z";
const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;

const skill = (name, repo, path, commit = COMMIT_A) => ({
  kind: "skill",
  name,
  repo,
  path,
  commit,
});

const tool = (server, toolName, fingerprint) => ({
  kind: "tool",
  server,
  package: `npm:@example/${server}@1.0.0`,
  tools: [{ name: toolName, fingerprint }],
});

function formValues(view, submitValue) {
  const values = {};
  function collect(node) {
    if (typeof node === "string") return;
    const { name, value, type, checked } = node.attrs;
    if (
      (node.tag === "input" && (type === "hidden" || checked)) ||
      (node.tag === "button" && value === submitValue)
    ) {
      (values[name] ??= []).push(value);
    }
    node.children.forEach(collect);
  }
  collect(view.body.find((node) => node.tag === "form"));
  return values;
}

function makeQuestion() {
  const candidates = [
    // Sibling folders in repo-alpha with the same display name.
    {
      ref: { kind: "skill", id: "skill:alpha-v1" },
      item: skill("lint", "github.com/example/repo-alpha", "skills/lint-v1"),
    },
    {
      ref: { kind: "skill", id: "skill:alpha-v2" },
      item: skill("lint", "github.com/example/repo-alpha", "skills/lint-v2"),
    },
    // Equal display name in a different repository.
    {
      ref: { kind: "skill", id: "skill:beta-lint" },
      item: skill(
        "lint",
        "github.com/example/repo-beta",
        "plugins/lint",
        COMMIT_B,
      ),
    },
    // Server tools that must survive repository review edits.
    {
      ref: { kind: "tool", id: "tool:site-tools/check_links" },
      item: tool("site-tools", "check_links", FP_1),
    },
    {
      ref: { kind: "tool", id: "tool:other-tools/read_meta" },
      item: tool("other-tools", "read_meta", FP_2),
    },
  ];
  return buildSaveQuestion({
    candidates,
    events: [
      { type: "use", item: candidates[0].ref, time: TIME, round: 1 },
      { type: "use", item: candidates[2].ref, time: TIME, round: 1 },
      { type: "use", item: candidates[3].ref, time: TIME, round: 1 },
    ],
    job: "lint check",
    takenNames: [],
  });
}

test("groups sibling folders and equal display names across repositories with paths and defaults", () => {
  const q = makeQuestion();
  const snapshot = structuredClone(q);
  const summary = summarizeSaveSelectionByRepository(q);

  assert.equal(summary.suggestedName, "lint-check");
  assert.equal(summary.name, "lint-check");
  assert.equal(summary.totalCount, 5);
  assert.equal(summary.selectedCount, 3);
  assert.equal(summary.initialCheckedCount, 3);
  assert.equal(summary.toolCount, 2);
  assert.equal(summary.selectedToolCount, 1);
  assert.equal(summary.droppedRefCount, 0);
  assert.equal(summary.repositories.length, 2);

  const [alpha, beta] = summary.repositories;
  assert.equal(alpha.repo, "github.com/example/repo-alpha");
  assert.equal(alpha.selectedCount, 1);
  assert.equal(alpha.totalCount, 2);
  assert.equal(alpha.initialCheckedCount, 1);
  assert.deepEqual(
    alpha.items.map((item) => ({
      path: item.path,
      checked: item.checked,
      initialChecked: item.initialChecked,
    })),
    [
      { path: "skills/lint-v1", checked: true, initialChecked: true },
      { path: "skills/lint-v2", checked: false, initialChecked: false },
    ],
  );

  assert.equal(beta.repo, "github.com/example/repo-beta");
  assert.equal(beta.selectedCount, 1);
  assert.equal(beta.totalCount, 1);
  assert.equal(beta.initialCheckedCount, 1);
  assert.equal(beta.items[0].path, "plugins/lint");

  const html = renderPage(saveSelectionByRepositoryOverviewView(q));
  assert.match(html, /github\.com\/example\/repo-alpha/);
  assert.match(html, /github\.com\/example\/repo-beta/);
  assert.match(html, /skills\/lint-v1/);
  assert.match(html, /skills\/lint-v2/);
  assert.match(html, /plugins\/lint/);
  assert.match(html, /Used in this session/);
  assert.match(html, /Unused in this session/);
  // Overview view has no final save button.
  assert.doesNotMatch(html, /name="choice"\s+value="save"/);
  assert.deepEqual(q, snapshot);
});

test("counts individual server tools separately from the selected checkboxes in both views", () => {
  const q = makeQuestion();
  q.items[3].item.tools.push({ name: "publish_page", fingerprint: FP_2 });
  const draft = { selected: [q.items[3].ref] };
  const summary = summarizeSaveSelectionByRepository(q, draft);
  assert.equal(summary.totalCount, 5);
  assert.equal(summary.selectedCount, 1);
  assert.equal(summary.toolCount, 3);
  assert.equal(summary.selectedToolCount, 2);
  assert.match(
    renderPage(saveSelectionByRepositoryOverviewView(q, draft)),
    /1 of 5 items selected overall \(2 server tools selected\)/,
  );
  assert.match(
    renderPage(
      saveSelectionRepositoryReviewView(q, q.items[0].item.repo, draft),
    ),
    /in other repositories and 2 server tools\./,
  );
  assert.equal(
    summarizeSaveSelectionByRepository(q, { selected: [q.items[4].ref] })
      .selectedToolCount,
    1,
  );
});

test("reviews one repository and returns with edits while keeping draft name and unrelated selections", () => {
  const q = makeQuestion();
  const initialDraft = {
    name: "custom-lint-belt",
    selected: [q.items[0].ref, q.items[2].ref, q.items[3].ref, q.items[4].ref],
  };

  const opened = openSaveSelectionRepositoryReview(
    q,
    {
      action: [SAVE_SELECTION_REPO_ACTION],
      [SAVE_SELECTION_REPO_OPEN_FIELD]: ["github.com/example/repo-alpha"],
      name: ["custom-lint-belt"],
      selected: [0, 2, 3, 4].map((index) => wireRef(q.items[index].ref)),
    },
    initialDraft,
  );
  assert.ok(opened);
  assert.equal(opened.repo, "github.com/example/repo-alpha");
  const reviewHtml = renderPage(opened.view);
  assert.match(
    reviewHtml,
    /Review repository: github\.com\/example\/repo-alpha/,
  );
  assert.match(reviewHtml, /skills\/lint-v1/);
  assert.match(reviewHtml, /skills\/lint-v2/);
  assert.match(
    reviewHtml,
    /name="selected" value="\[&quot;skill&quot;,&quot;skill:alpha-v1&quot;\]" checked/,
  );
  assert.match(
    reviewHtml,
    /name="selected" value="\[&quot;skill&quot;,&quot;skill:alpha-v2&quot;\]"/,
  );
  assert.match(reviewHtml, /1 skill in other repositories and 2 server tools/);
  assert.doesNotMatch(reviewHtml, /name="preserved"/);
  // No save button inside repository review.
  assert.doesNotMatch(reviewHtml, /name="choice"\s+value="save"/);

  // Swap lint-v1 out for lint-v2, and also try sneaking in an unrelated index (2).
  // Unrelated selections come from the typed refs in the current draft.
  const applied = applySaveSelectionRepositoryReview(
    q,
    {
      action: [SAVE_SELECTION_REPO_ACTION],
      [SAVE_SELECTION_REPO_FIELD]: ["github.com/example/repo-alpha"],
      [SAVE_SELECTION_REPO_CHOICE_FIELD]: ["apply"],
      name: ["custom-lint-belt"],
      selected: [wireRef(q.items[1].ref)],
    },
    opened.state,
  );
  assert.ok(applied);
  assert.equal(applied.status, "applied");
  assert.equal(applied.state.name, "custom-lint-belt");
  assert.equal(applied.selectedCount, 1);
  assert.equal(applied.totalCount, 2);
  assert.deepEqual(applied.state.selected, [
    q.items[1].ref,
    q.items[2].ref,
    q.items[3].ref,
    q.items[4].ref,
  ]);
  const afterHtml = renderPage(applied.view);
  assert.match(afterHtml, /custom-lint-belt/);
  assert.match(afterHtml, /2 server tools selected/);

  // Tampered apply trying to drop repo-beta via selected=[] without preserved
  // still keeps unrelated selections from state.
  const tampered = applySaveSelectionRepositoryReview(
    q,
    {
      action: [SAVE_SELECTION_REPO_ACTION],
      [SAVE_SELECTION_REPO_FIELD]: ["github.com/example/repo-alpha"],
      [SAVE_SELECTION_REPO_CHOICE_FIELD]: ["apply"],
      selected: [wireRef(q.items[0].ref), wireRef(q.items[2].ref)],
    },
    {
      name: "keep-me",
      selected: [q.items[1].ref, q.items[3].ref],
    },
  );
  assert.ok(tampered);
  assert.equal(tampered.state.name, "keep-me");
  // Item 2 (repo-beta) is ignored because it does not belong to repo-alpha.
  assert.deepEqual(tampered.state.selected, [q.items[0].ref, q.items[3].ref]);
});

test("review checkboxes expose current selection and describe only original usage", () => {
  const q = makeQuestion();
  const repo = q.items[0].item.repo;
  for (const selected of [[q.items[0].ref], [q.items[1].ref]]) {
    const view = saveSelectionRepositoryReviewView(q, repo, { selected });
    assert.deepEqual(formValues(view, "apply").selected, selected.map(wireRef));
    const html = renderPage(view);
    assert.match(html, /aria-describedby="save-repo-item-status-0"/);
    assert.match(
      html,
      /id="save-repo-item-status-0">Used in this session<\/small>/,
    );
    assert.match(html, /aria-describedby="save-repo-item-status-1"/);
    assert.match(
      html,
      /id="save-repo-item-status-1">Unused in this session<\/small>/,
    );
  }
});

test("keeps unrelated typed refs when candidates reorder between review and apply", () => {
  const q = makeQuestion();
  const chosenTool = q.items[3];
  const unchosenTool = q.items[4];
  const reordered = buildSaveQuestion({
    candidates: [q.items[0], unchosenTool, chosenTool].map(({ ref, item }) => ({
      ref,
      item,
    })),
    events: [],
    job: "lint check",
    takenNames: [],
  });

  const applied = applySaveSelectionRepositoryReview(
    reordered,
    {
      action: [SAVE_SELECTION_REPO_ACTION],
      [SAVE_SELECTION_REPO_FIELD]: ["github.com/example/repo-alpha"],
      [SAVE_SELECTION_REPO_CHOICE_FIELD]: ["apply"],
      selected: [wireRef(reordered.items[0].ref)],
      // Stale hidden indexes from an older form must not override typed refs.
      preserved: ["1"],
    },
    { selected: [q.items[0].ref, chosenTool.ref] },
  );

  assert.ok(applied);
  assert.deepEqual(applied.state.selected, [
    reordered.items[0].ref,
    reordered.items[2].ref,
  ]);
  assert.equal(
    applied.state.selected.some((ref) => ref.id === unchosenTool.ref.id),
    false,
  );
});

test("repository form values keep item identity when candidates reorder", () => {
  const q = makeQuestion();
  const rendered = renderPage(
    saveSelectionRepositoryReviewView(q, "github.com/example/repo-alpha", {
      selected: [q.items[1].ref],
    }),
  );
  assert.match(
    rendered,
    /name="selected" value="\[&quot;skill&quot;,&quot;skill:alpha-v2&quot;\]" checked/,
  );

  const reordered = buildSaveQuestion({
    candidates: [q.items[1], q.items[0], ...q.items.slice(2)].map(
      ({ ref, item }) => ({ ref, item }),
    ),
    events: [],
    job: "lint check",
    takenNames: [],
  });
  const reopened = openSaveSelectionRepositoryReview(reordered, {
    action: [SAVE_SELECTION_REPO_ACTION],
    [SAVE_SELECTION_REPO_OPEN_FIELD]: ["github.com/example/repo-alpha"],
    selected: [wireRef(q.items[1].ref)],
  });
  assert.ok(reopened);
  assert.deepEqual(reopened.state.selected, [reordered.items[0].ref]);

  const applied = applySaveSelectionRepositoryReview(
    reordered,
    {
      action: [SAVE_SELECTION_REPO_ACTION],
      [SAVE_SELECTION_REPO_FIELD]: ["github.com/example/repo-alpha"],
      [SAVE_SELECTION_REPO_CHOICE_FIELD]: ["apply"],
      selected: [wireRef(q.items[1].ref)],
    },
    { selected: [q.items[0].ref, q.items[3].ref] },
  );
  assert.ok(applied);
  assert.deepEqual(applied.state.selected, [
    reordered.items[0].ref,
    reordered.items[3].ref,
  ]);
});

test("opening a cleared overview with the suggested name needs no separate draft state", () => {
  const q = makeQuestion();
  const overview = saveSelectionByRepositoryOverviewView(q, { selected: [] });
  assert.match(renderPage(overview), /0 of 5 items selected overall/);

  const values = formValues(overview, q.items[0].item.repo);
  const opened = openSaveSelectionRepositoryReview(q, values);
  assert.ok(opened);
  assert.deepEqual(opened.state.selected, []);
  assert.doesNotMatch(renderPage(opened.view), / checked/);
  assert.match(renderPage(opened.view), /lint-check/);
});

test("opening a stale overview keeps a newer cleared draft through cancel and apply", () => {
  const q = makeQuestion();
  const overview = saveSelectionByRepositoryOverviewView(q, {
    name: "old",
    selected: [q.items[0].ref, q.items[3].ref],
  });
  const current = { name: "new", selected: [] };
  const opened = openSaveSelectionRepositoryReview(
    q,
    formValues(overview, q.items[0].item.repo),
    current,
  );
  assert.deepEqual(opened.state, current);
  assert.equal(formValues(opened.view, "apply").selected, undefined);
  for (const choice of ["cancel", "apply"]) {
    const edited = q.items[1].ref;
    const result = applySaveSelectionRepositoryReview(
      q,
      { ...formValues(opened.view, choice), selected: [wireRef(edited)] },
      opened.state,
    );
    assert.equal(result.state.name, current.name);
    assert.deepEqual(result.state.selected, choice === "apply" ? [edited] : []);
  }
});

test("opening uses overview fields only for missing state and drops removed references", () => {
  const q = makeQuestion();
  const overview = saveSelectionByRepositoryOverviewView(q, {
    name: "original",
    selected: [q.items[2].ref, q.items[3].ref],
  });
  const values = formValues(overview, q.items[0].item.repo);
  const changed = {
    ...q,
    items: q.items.filter((item) => item !== q.items[2]),
  };
  assert.deepEqual(
    openSaveSelectionRepositoryReview(changed, values, { name: "" }).state,
    { name: "", selected: [q.items[3].ref] },
  );
  assert.deepEqual(
    openSaveSelectionRepositoryReview(changed, values, {
      selected: [q.items[4].ref, q.items[2].ref, q.items[1].ref],
    }).state,
    { name: "original", selected: [q.items[1].ref, q.items[4].ref] },
  );
});

test("applying or cancelling a review without separate state preserves an empty draft", () => {
  const q = makeQuestion();
  const view = saveSelectionRepositoryReviewView(q, q.items[0].item.repo, {
    selected: [],
  });
  for (const choice of ["apply", "cancel"]) {
    const result = applySaveSelectionRepositoryReview(
      q,
      formValues(view, choice),
    );
    assert.deepEqual(result.state.selected, []);
  }
});

test("review fields preserve typed draft refs unless newer state is supplied", () => {
  const q = makeQuestion();
  const draft = {
    name: "my-draft",
    selected: [q.items[1].ref, q.items[4].ref],
  };
  const view = saveSelectionRepositoryReviewView(
    q,
    q.items[0].item.repo,
    draft,
  );
  const reordered = { ...q, items: [...q.items].reverse() };
  const edits = [wireRef(q.items[0].ref)];
  const cancel = { ...formValues(view, "cancel"), selected: edits };
  const cancelled = applySaveSelectionRepositoryReview(reordered, cancel);
  assert.deepEqual(cancelled.state.selected, [q.items[4].ref, q.items[1].ref]);
  assert.equal(cancelled.state.name, draft.name);

  const apply = { ...formValues(view, "apply"), selected: edits };
  const applied = applySaveSelectionRepositoryReview(reordered, apply);
  assert.deepEqual(applied.state.selected, [q.items[4].ref, q.items[0].ref]);
  const current = { name: "new-name", selected: [q.items[2].ref] };
  const updated = applySaveSelectionRepositoryReview(reordered, apply, current);
  assert.deepEqual(updated.state.selected, [q.items[2].ref, q.items[0].ref]);
  assert.equal(updated.state.name, current.name);
});

test("preserves an explicitly cleared selection instead of falling back to defaults", () => {
  const q = makeQuestion();
  const clearedState = { name: "empty-draft", selected: [] };
  const summary = summarizeSaveSelectionByRepository(q, clearedState);

  assert.equal(summary.selectedCount, 0);
  assert.equal(summary.selectedToolCount, 0);
  assert.equal(summary.initialCheckedCount, 3);
  for (const repo of summary.repositories) {
    assert.equal(repo.selectedCount, 0);
    for (const item of repo.items) {
      assert.equal(item.checked, false);
    }
  }

  // Opening and applying with no checkboxes checked keeps zero items selected.
  const opened = openSaveSelectionRepositoryReview(
    q,
    {
      action: [SAVE_SELECTION_REPO_ACTION],
      [SAVE_SELECTION_REPO_OPEN_FIELD]: ["github.com/example/repo-alpha"],
    },
    clearedState,
  );
  assert.ok(opened);
  assert.deepEqual(opened.state.selected, []);

  const applied = applySaveSelectionRepositoryReview(
    q,
    {
      action: [SAVE_SELECTION_REPO_ACTION],
      [SAVE_SELECTION_REPO_FIELD]: ["github.com/example/repo-alpha"],
      [SAVE_SELECTION_REPO_CHOICE_FIELD]: ["apply"],
    },
    clearedState,
  );
  assert.ok(applied);
  assert.deepEqual(applied.state.selected, []);
  assert.equal(applied.state.name, "empty-draft");
});

test("handles a changed candidate set by dropping stale refs and returning null for removed repos", () => {
  const q = makeQuestion();
  const staleDraft = {
    name: "renamed-draft",
    selected: [
      q.items[0].ref,
      { kind: "skill", id: "skill:removed-from-session" },
      q.items[3].ref,
    ],
  };

  // Candidate set now excludes repo-beta and includes a new skill in repo-alpha.
  const changedQuestion = buildSaveQuestion({
    candidates: [
      {
        ref: q.items[0].ref,
        item: q.items[0].item,
      },
      {
        ref: { kind: "skill", id: "skill:alpha-v3" },
        item: skill("lint", "github.com/example/repo-alpha", "skills/lint-v3"),
      },
      {
        ref: q.items[3].ref,
        item: q.items[3].item,
      },
    ],
    events: [
      {
        type: "use",
        item: { kind: "skill", id: "skill:alpha-v3" },
        time: TIME,
        round: 1,
      },
    ],
    job: "lint check",
    takenNames: [],
  });

  const summary = summarizeSaveSelectionByRepository(
    changedQuestion,
    staleDraft,
  );
  assert.equal(summary.droppedRefCount, 1);
  assert.equal(summary.repositories.length, 1);
  assert.equal(summary.selectedCount, 2);
  assert.equal(summary.selectedToolCount, 1);

  const overviewHtml = renderPage(
    saveSelectionByRepositoryOverviewView(changedQuestion, staleDraft),
  );
  assert.match(
    overviewHtml,
    /1 previous selection is no longer in the candidate set/,
  );

  // Removed repository cannot be opened or applied.
  assert.equal(
    saveSelectionRepositoryReviewView(
      changedQuestion,
      "github.com/example/repo-beta",
      staleDraft,
    ),
    null,
  );
  assert.equal(
    applySaveSelectionRepositoryReview(
      changedQuestion,
      {
        action: [SAVE_SELECTION_REPO_ACTION],
        [SAVE_SELECTION_REPO_FIELD]: ["github.com/example/repo-beta"],
        [SAVE_SELECTION_REPO_CHOICE_FIELD]: ["apply"],
      },
      staleDraft,
    ),
    null,
  );

  // Applying on the surviving repository drops the stale ref.
  const applied = applySaveSelectionRepositoryReview(
    changedQuestion,
    {
      action: [SAVE_SELECTION_REPO_ACTION],
      [SAVE_SELECTION_REPO_FIELD]: ["github.com/example/repo-alpha"],
      [SAVE_SELECTION_REPO_CHOICE_FIELD]: ["apply"],
      selected: [wireRef(changedQuestion.items[1].ref)],
    },
    staleDraft,
  );
  assert.ok(applied);
  assert.deepEqual(applied.state.selected, [
    changedQuestion.items[1].ref,
    changedQuestion.items[2].ref,
  ]);
});

test("cancelling repository review discards checkbox edits and leaves draft unchanged", () => {
  const q = makeQuestion();
  const draft = {
    name: "keep-draft-name",
    selected: [q.items[0].ref, q.items[3].ref],
  };

  const cancelled = applySaveSelectionRepositoryReview(
    q,
    {
      action: [SAVE_SELECTION_REPO_ACTION],
      [SAVE_SELECTION_REPO_FIELD]: ["github.com/example/repo-alpha"],
      [SAVE_SELECTION_REPO_CHOICE_FIELD]: ["cancel"],
      name: ["discard-this-name"],
      selected: [wireRef(q.items[1].ref)],
    },
    draft,
  );
  assert.ok(cancelled);
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.state.name, "keep-draft-name");
  assert.deepEqual(cancelled.state.selected, [q.items[0].ref, q.items[3].ref]);
});

test("only the ordinary final save choice can reach the fake writer", async () => {
  const q = makeQuestion();
  let writes = 0;
  const written = [];
  const fakePut = async (text, origin) => {
    writes++;
    written.push({ text, origin });
    return { status: "stored", entry: { id: "saved-1" } };
  };

  // Repository review actions cannot reach the writer even if passed to submitSaveQuestion.
  const repoActionAttempt = await submitSaveQuestion(
    q,
    {
      action: [SAVE_SELECTION_REPO_ACTION],
      [SAVE_SELECTION_REPO_FIELD]: ["github.com/example/repo-alpha"],
      [SAVE_SELECTION_REPO_CHOICE_FIELD]: ["apply"],
      name: ["attempt-write"],
      selected: [wireRef(q.items[0].ref)],
    },
    fakePut,
  );
  assert.equal(repoActionAttempt.result.status, "not-saved");
  assert.equal(writes, 0);

  // Cancel and opt-out choices cannot reach the writer.
  for (const choice of ["not-now", "never-in-project"]) {
    const res = await submitSaveQuestion(
      q,
      {
        action: [SAVE_QUESTION_ACTION],
        choice: [choice],
        name: ["attempt-write"],
        selected: [wireRef(q.items[0].ref)],
      },
      fakePut,
    );
    assert.equal(
      res.result.status,
      choice === "not-now" ? "not-saved" : "opt-out",
    );
  }
  assert.equal(writes, 0);

  // Perform a real repository edit, feed the resulting draft into saveQuestionView,
  // and submit with the ordinary final save choice.
  const edited = applySaveSelectionRepositoryReview(
    q,
    {
      action: [SAVE_SELECTION_REPO_ACTION],
      [SAVE_SELECTION_REPO_FIELD]: ["github.com/example/repo-alpha"],
      [SAVE_SELECTION_REPO_CHOICE_FIELD]: ["apply"],
      name: ["final-belt-name"],
      selected: [wireRef(q.items[1].ref)],
    },
    { name: "final-belt-name", selected: [q.items[0].ref, q.items[3].ref] },
  );
  assert.ok(edited);
  const finalViewHtml = renderPage(saveQuestionView(q, edited.state));
  assert.match(finalViewHtml, /value="final-belt-name"/);
  assert.match(finalViewHtml, /name="selected" value="1" checked/);
  assert.match(finalViewHtml, /name="selected" value="3" checked/);

  const saved = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: [edited.state.name],
      selected: ["1", "3"],
    },
    fakePut,
  );
  assert.equal(saved.result.status, "saved");
  assert.equal(writes, 1);
  assert.equal(written[0].origin, "saved");
  const parsed = JSON.parse(written[0].text);
  assert.equal(parsed.name, "final-belt-name");
  assert.equal(parsed.items.length, 2);
});
