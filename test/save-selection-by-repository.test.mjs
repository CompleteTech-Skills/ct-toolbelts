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
      (node.tag === "input" &&
        (type === "hidden" || type === "text" || checked)) ||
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

  // Swap lint-v1 out for lint-v2.
  // Unrelated selections come from the typed refs in the current draft.
  const applied = applySaveSelectionRepositoryReview(
    q,
    {
      ...formValues(opened.view, "apply"),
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

  // Unrelated values submitted as checkbox edits cannot select repo-beta.
  const tampered = applySaveSelectionRepositoryReview(
    q,
    {
      ...formValues(opened.view, "apply"),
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

  const original = { ...q, items: [q.items[0], chosenTool, unchosenTool] };
  const applied = applySaveSelectionRepositoryReview(
    reordered,
    {
      ...formValues(
        saveSelectionRepositoryReviewView(original, q.items[0].item.repo),
        "apply",
      ),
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
  const view = saveSelectionRepositoryReviewView(q, q.items[0].item.repo, {
    selected: [q.items[1].ref],
  });
  const rendered = renderPage(view);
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
  const reopened = openSaveSelectionRepositoryReview(
    reordered,
    formValues(
      saveSelectionByRepositoryOverviewView(q, { selected: [q.items[1].ref] }),
      q.items[0].item.repo,
    ),
  );
  assert.ok(reopened);
  assert.deepEqual(reopened.state.selected, [reordered.items[0].ref]);

  const applied = applySaveSelectionRepositoryReview(
    reordered,
    formValues(view, "apply"),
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
  assert.deepEqual(opened.state, { ...current, selectedDefinitions: {} });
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
  const restored = openSaveSelectionRepositoryReview(changed, values, {
    name: "",
  });
  assert.equal(restored.state.name, "");
  assert.deepEqual(restored.state.selected, [q.items[3].ref]);
  assert.deepEqual(restored.state.selectedDefinitions, {
    [wireRef(q.items[3].ref)]: [values.selected[1]],
  });
  const current = openSaveSelectionRepositoryReview(changed, values, {
    selected: [q.items[4].ref, q.items[2].ref, q.items[1].ref],
  });
  assert.equal(current.state.name, "original");
  assert.deepEqual(current.state.selected, [q.items[1].ref, q.items[4].ref]);
  assert.deepEqual(
    Object.keys(current.state.selectedDefinitions).sort(),
    current.state.selected.map(wireRef).sort(),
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
    formValues(opened.view, "apply"),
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
      ...formValues(
        saveSelectionRepositoryReviewView(
          changedQuestion,
          changedQuestion.items[0].item.repo,
          staleDraft,
        ),
        "apply",
      ),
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
      ...formValues(
        saveSelectionRepositoryReviewView(q, q.items[0].item.repo),
        "apply",
      ),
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

test("old checkboxes cannot select a replacement skill after a draft refresh", () => {
  const q = makeQuestion();
  const [first, sibling, other, server] = q.items;
  const repo = first.item.repo;
  const draft = { name: "draft", selected: [first.ref, other.ref, server.ref] };
  const view = saveSelectionRepositoryReviewView(q, repo, draft);
  const values = formValues(view, "apply");
  const current = {
    name: "new-name",
    selected: [sibling.ref, other.ref, server.ref],
  };
  for (const change of [
    { path: "skills/other" },
    { commit: COMMIT_B },
    { name: "renamed" },
    { found_on: ["skills.sh"] },
  ]) {
    const latest = structuredClone(q);
    Object.assign(latest.items[0].item, change);
    for (const selected of [values.selected, []]) {
      const result = applySaveSelectionRepositoryReview(
        latest,
        { ...values, selected },
        current,
      );
      assert.equal(result.status, "review-required");
      assert.deepEqual(result.state.selected, current.selected);
      assert.equal(result.state.name, current.name);
      assert.match(result.view.announcement, /review again/i);
      assert.deepEqual(
        formValues(saveQuestionView(latest, result.state), "save").selected,
        ["1", "2", "3"],
      );
    }
    const fresh = saveSelectionRepositoryReviewView(latest, repo, current);
    const retried = applySaveSelectionRepositoryReview(
      latest,
      { ...formValues(fresh, "apply"), selected: [wireRef(first.ref)] },
      current,
    );
    assert.equal(retried.status, "applied");
    assert.deepEqual(retried.state.selected, draft.selected);
  }
});

test("missing review definitions cannot authorize edits", () => {
  const q = makeQuestion();
  const repo = q.items[0].item.repo;
  const draft = { selected: [q.items[0].ref] };
  const result = applySaveSelectionRepositoryReview(
    q,
    {
      action: [SAVE_SELECTION_REPO_ACTION],
      [SAVE_SELECTION_REPO_FIELD]: [repo],
      [SAVE_SELECTION_REPO_CHOICE_FIELD]: ["apply"],
      selected: [wireRef(q.items[1].ref)],
    },
    draft,
  );
  assert.equal(result.status, "review-required");
  assert.deepEqual(result.state.selected, draft.selected);
});

test("draft fields cannot restore changed skills or tools when separate state is missing", () => {
  const q = makeQuestion();
  const repo = q.items[0].item.repo;
  const overview = saveSelectionByRepositoryOverviewView(q);
  const review = saveSelectionRepositoryReviewView(q, repo);
  const latest = structuredClone(q);
  latest.items[0].item.commit = COMMIT_B;
  latest.items[3].item.tools[0].fingerprint = FP_2;
  const opened = openSaveSelectionRepositoryReview(
    latest,
    formValues(overview, repo),
  );
  assert.deepEqual(opened.state.selected, [q.items[2].ref]);
  for (const choice of ["apply", "cancel"]) {
    const result = applySaveSelectionRepositoryReview(
      latest,
      formValues(review, choice),
    );
    assert.deepEqual(result.state.selected, [q.items[2].ref]);
  }
});

test("conflicting rows for a reviewed reference block edits and keep the whole draft", () => {
  const [first, sibling, other, server] = makeQuestion().items;
  const repo = first.item.repo;
  const draft = { name: "keep", selected: [first.ref, server.ref] };
  for (const item of [
    other.item,
    { ...first.item, repo: other.item.repo },
    sibling.item,
    { ...first.item, commit: COMMIT_B },
    { ...first.item, name: "different" },
    server.item,
  ]) {
    const conflict = { ref: first.ref, item };
    const q = buildSaveQuestion({
      candidates: [conflict, first, sibling, server],
      events: [],
      takenNames: [],
    });
    const view = saveSelectionRepositoryReviewView(q, repo, draft);
    const values = {
      ...formValues(view, "apply"),
      selected: [wireRef(sibling.ref)],
    };
    for (const state of [draft, undefined]) {
      const result = applySaveSelectionRepositoryReview(q, values, state);
      assert.equal(result.status, "review-required");
      assert.match(result.announcement, /refresh.*unambiguous/i);
      assert.equal(result.state.name, draft.name);
      assert.deepEqual(result.state.selected, draft.selected);
    }
    assert.match(renderPage(view), /refresh.*unambiguous/i);
    assert.match(renderPage(view), /value="apply" disabled/);
  }
});

test("identical candidates count as two rows but share one draft reference", () => {
  const [first] = makeQuestion().items;
  const repo = first.item.repo;
  const q = buildSaveQuestion({
    candidates: [first, first],
    events: [],
    takenNames: [],
  });
  const draft = { selected: [first.ref] };
  const view = saveSelectionRepositoryReviewView(q, repo, draft);
  for (const choice of ["apply", "cancel"]) {
    const result = applySaveSelectionRepositoryReview(
      q,
      formValues(view, choice),
    );
    assert.equal(result.selectedCount, 2);
    assert.equal(result.totalCount, 2);
    assert.match(result.announcement, /2 of 2 selected/);
    assert.match(renderPage(result.view), /2 of 2 items selected overall/);
    assert.deepEqual(result.state.selected, [first.ref]);
  }
});

test("a newly shared reference cannot be cleared through an older review", () => {
  const q = makeQuestion();
  const [first, , other, server] = q.items;
  const draft = { selected: [first.ref, server.ref] };
  const view = saveSelectionRepositoryReviewView(q, first.item.repo, draft);
  const changed = { ...q, items: [...q.items, { ...other, ref: first.ref }] };
  for (const state of [draft, undefined]) {
    const result = applySaveSelectionRepositoryReview(
      changed,
      { ...formValues(view, "apply"), selected: [] },
      state,
    );
    assert.equal(result.status, "review-required");
    assert.deepEqual(result.state.selected, draft.selected);
  }
});

test("discovery sites do not make otherwise identical skills conflict", () => {
  const [first] = makeQuestion().items;
  const candidates = ["skills.sh", "skillsmp"].map((site) => ({
    ref: first.ref,
    item: { ...first.item, found_on: [site] },
  }));
  const q = buildSaveQuestion({ candidates, events: [], takenNames: [] });
  const view = saveSelectionRepositoryReviewView(q, first.item.repo, {
    selected: [first.ref],
  });
  const result = applySaveSelectionRepositoryReview(
    q,
    formValues(view, "apply"),
  );
  assert.equal(result.status, "applied");
  assert.equal(result.selectedCount, 2);
});

test("a fresh review shows the commit that the checkbox will select", () => {
  const q = makeQuestion();
  const view = saveSelectionRepositoryReviewView(q, q.items[0].item.repo);
  assert.ok(renderPage(view).includes(`<code>${COMMIT_A}</code>`));
});

test("one matching tool does not restore a changed multi-row server reference", () => {
  const [first, , , server] = makeQuestion().items;
  const second = {
    ref: server.ref,
    item: tool(server.item.server, "publish_page", FP_2),
  };
  const q = buildSaveQuestion({
    candidates: [first, server, second],
    events: [],
    takenNames: [],
  });
  const view = saveSelectionRepositoryReviewView(q, first.item.repo, {
    selected: [server.ref],
  });
  const latest = structuredClone(q);
  latest.items[2].item.tools[0].fingerprint = FP_1;
  const result = applySaveSelectionRepositoryReview(
    latest,
    formValues(view, "apply"),
  );
  assert.equal(result.status, "applied");
  assert.deepEqual(result.state.selected, []);
});

async function saveRenderedDraft(question, state) {
  const writes = [];
  const { result } = await submitSaveQuestion(
    question,
    formValues(saveQuestionView(question, state), "save"),
    async (text) => {
      writes.push(JSON.parse(text).items);
      return { status: "stored", entry: { id: "saved" } };
    },
  );
  assert.equal(result.status, writes.length ? "saved" : "invalid");
  return writes;
}

for (const choice of ["apply", "cancel"]) {
  test(`${choice} checks opened selections against the current definitions before final save`, async () => {
    const q = makeQuestion();
    const repo = q.items[0].item.repo;
    const overview = saveSelectionByRepositoryOverviewView(q, {
      selected: [q.items[3].ref],
    });
    const opened = openSaveSelectionRepositoryReview(
      q,
      formValues(overview, repo),
    );
    const values = formValues(opened.view, choice);
    const latest = structuredClone(q);
    latest.items[3].item.tools[0].fingerprint = FP_2;
    for (const state of [opened.state, structuredClone(opened.state)]) {
      const result = applySaveSelectionRepositoryReview(latest, values, state);
      assert.deepEqual(await saveRenderedDraft(latest, result.state), []);
      assert.deepEqual(result.state.selected, []);
      assert.match(result.announcement, /review/i);
      assert.doesNotMatch(result.announcement, /draft unchanged/i);
    }

    // A separate draft can have deliberately selected the replacement.
    const current = { name: "fresh", selected: [latest.items[3].ref] };
    const updated = applySaveSelectionRepositoryReview(latest, values, current);
    assert.equal(updated.state.name, current.name);
    assert.deepEqual(await saveRenderedDraft(latest, updated.state), [
      [latest.items[3].item],
    ]);
  });

  test(`${choice} cannot transfer a selection from B through B plus A to A using forms alone`, async () => {
    const q = makeQuestion();
    const [alpha, , beta, tool] = q.items;
    const review = saveSelectionRepositoryReviewView(q, alpha.item.repo, {
      selected: [beta.ref, tool.ref],
    });
    const replacement = { ...beta, item: { ...beta.item, commit: COMMIT_A } };
    const latest = { ...q, items: [alpha, replacement, tool] };
    for (const pair of [
      [beta, replacement],
      [replacement, beta],
    ]) {
      const ambiguous = { ...q, items: [alpha, ...pair, tool] };
      const result = applySaveSelectionRepositoryReview(
        ambiguous,
        formValues(review, choice),
      );
      const fields = formValues(result.view, alpha.item.repo);
      const reopened = openSaveSelectionRepositoryReview(latest, fields);
      assert.deepEqual(await saveRenderedDraft(latest, reopened.state), [
        [tool.item],
      ]);
      assert.deepEqual(reopened.state.selected, [tool.ref]);
      assert.deepEqual(await saveRenderedDraft(ambiguous, result.state), [
        [tool.item],
      ]);
    }
  });
}

test("bound drafts drop changed skills when rendered or reopened and preserve unmodified tools", async () => {
  const q = makeQuestion();
  const [alpha, , beta, tool] = q.items;
  const repo = alpha.item.repo;
  const opened = openSaveSelectionRepositoryReview(
    q,
    formValues(saveSelectionByRepositoryOverviewView(q), repo),
  );
  const applied = applySaveSelectionRepositoryReview(
    q,
    formValues(opened.view, "apply"),
    opened.state,
  );
  const latest = structuredClone(q);
  latest.items[0].item.commit = COMMIT_B;
  latest.items[2].item.path = "plugins/other";
  for (const state of [opened.state, applied.state]) {
    const stale = applySaveSelectionRepositoryReview(
      latest,
      formValues(opened.view, "apply"),
      state,
    );
    assert.equal(stale.status, "review-required");
    assert.deepEqual(await saveRenderedDraft(latest, stale.state), [
      [tool.item],
    ]);
    const overview = saveSelectionByRepositoryOverviewView(latest, state);
    const fields = formValues(overview, repo);
    for (const supplied of [state, undefined]) {
      const reopened = openSaveSelectionRepositoryReview(
        latest,
        fields,
        supplied,
      );
      assert.deepEqual(reopened.state.selected, [tool.ref]);
    }
    assert.equal(
      summarizeSaveSelectionByRepository(latest, state).droppedRefCount,
      2,
    );
    assert.deepEqual(state.selected, [alpha.ref, beta.ref, tool.ref]);
  }
});

test("a blocked edit preserves the original definition without authorizing a conflicting row", async () => {
  const q = makeQuestion();
  const [first, , , tool] = q.items;
  const repo = first.item.repo;
  const draft = { selected: [first.ref, tool.ref] };
  const opened = openSaveSelectionRepositoryReview(
    q,
    formValues(saveSelectionByRepositoryOverviewView(q, draft), repo),
  );
  const replacement = { ...first, item: { ...first.item, commit: COMMIT_B } };
  const ambiguous = { ...q, items: [first, replacement, tool] };
  const latest = { ...q, items: [replacement, tool] };
  for (const supplied of [undefined, opened.state]) {
    const blocked = applySaveSelectionRepositoryReview(
      ambiguous,
      { ...formValues(opened.view, "apply"), selected: [] },
      supplied,
    );
    assert.equal(blocked.status, "review-required");
    assert.deepEqual(blocked.state.selected, draft.selected);
    assert.equal(blocked.selectedCount, 0);
    assert.equal(blocked.totalCount, 2);
    const html = renderPage(blocked.view);
    assert.match(html, /0 of 2 selected/);
    assert.match(html, /1 of 3 items selected overall/);
    assert.equal(
      summarizeSaveSelectionByRepository(q, blocked.state).repositories[0]
        .selectedCount,
      1,
    );
    const fields = formValues(blocked.view, repo);
    for (const state of [undefined, blocked.state]) {
      const reopened = openSaveSelectionRepositoryReview(latest, fields, state);
      assert.deepEqual(await saveRenderedDraft(latest, reopened.state), [
        [tool.item],
      ]);
    }
  }
});

test("a blocked review still counts matching siblings in the reviewed repository", () => {
  const q = makeQuestion();
  const [first, sibling, other, tool] = q.items;
  const repo = first.item.repo;
  const draft = { selected: [first.ref, sibling.ref, tool.ref] };
  const opened = openSaveSelectionRepositoryReview(
    q,
    formValues(saveSelectionByRepositoryOverviewView(q, draft), repo),
  );
  const conflict = { ...other, ref: first.ref };
  const blocked = applySaveSelectionRepositoryReview(
    { ...q, items: [conflict, first, sibling, tool] },
    formValues(opened.view, "apply"),
    opened.state,
  );
  assert.equal(blocked.status, "review-required");
  assert.equal(blocked.selectedCount, 1);
  assert.equal(blocked.totalCount, 2);
  const html = renderPage(blocked.view);
  assert.match(html, /1 of 2 selected/);
  assert.match(html, /2 of 4 items selected overall/);
});
