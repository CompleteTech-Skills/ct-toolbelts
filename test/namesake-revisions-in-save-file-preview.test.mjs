import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  SAVE_QUESTION_ACTION,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";
import {
  previewSaveChoiceFile,
  previewSaveChoiceFileFromValues,
  saveChoiceFilePreviewView,
} from "../packages/picker/src/save-choice-file-preview.ts";
import {
  findSaveReviewPinCollisions,
  saveReviewPinCollisionsView,
} from "../packages/picker/src/save-review-pin-collisions.ts";

const TIME = "2026-12-30T10:00:00.000Z";
const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const SERVER_URL = "https://example.com/docs-mcp";

const usedSkillRef = { kind: "skill", id: "skill:site-check-used" };
const unusedSkillRef = { kind: "skill", id: "skill:site-check-unused" };
const usedToolRef = { kind: "tool", id: "tool:read_doc" };
const unusedToolRef = { kind: "tool", id: "tool:search_doc" };

function sameFolderNamesakeQuestion() {
  return buildSaveQuestion({
    candidates: [
      {
        ref: usedSkillRef,
        item: {
          kind: "skill",
          name: "site-check",
          repo: "github.com/example/skills",
          path: "skills/site-check",
          commit: COMMIT_A,
        },
      },
      {
        ref: unusedSkillRef,
        item: {
          kind: "skill",
          name: "site-check",
          repo: "github.com/example/skills",
          path: "skills/site-check",
          commit: COMMIT_B,
        },
      },
      {
        ref: usedToolRef,
        item: {
          kind: "tool",
          server: "docs-server",
          url: SERVER_URL,
          tools: [{ name: "read_doc", fingerprint: FP_1 }],
        },
      },
      {
        ref: unusedToolRef,
        item: {
          kind: "tool",
          server: "docs-server",
          url: SERVER_URL,
          tools: [{ name: "search_doc", fingerprint: FP_2 }],
        },
      },
    ],
    events: [
      { type: "use", item: usedSkillRef, time: TIME, round: 1 },
      {
        type: "load",
        item: unusedSkillRef,
        time: TIME,
        round: 1,
        cause: "user",
      },
      { type: "use", item: usedToolRef, time: TIME, round: 1 },
      {
        type: "load",
        item: unusedToolRef,
        time: TIME,
        round: 1,
        cause: "user",
      },
    ],
    job: "site check",
    takenNames: [],
  });
}

function differentOriginNamesakeQuestion() {
  return buildSaveQuestion({
    candidates: [
      {
        ref: usedSkillRef,
        item: {
          kind: "skill",
          name: "site-check",
          repo: "github.com/example/team-a",
          path: "skills/team-a/site-check",
          commit: COMMIT_A,
        },
      },
      {
        ref: unusedSkillRef,
        item: {
          kind: "skill",
          name: "site-check",
          repo: "github.com/example/team-b",
          path: "skills/team-b/site-check",
          commit: COMMIT_B,
        },
      },
      {
        ref: usedToolRef,
        item: {
          kind: "tool",
          server: "docs-server",
          url: SERVER_URL,
          tools: [{ name: "read_doc", fingerprint: FP_1 }],
        },
      },
    ],
    events: [
      { type: "use", item: usedSkillRef, time: TIME, round: 1 },
      {
        type: "load",
        item: unusedSkillRef,
        time: TIME,
        round: 1,
        cause: "user",
      },
      { type: "use", item: usedToolRef, time: TIME, round: 1 },
    ],
    job: "site check",
    takenNames: [],
  });
}

function parseReadyLocalPreview(preview) {
  assert.equal(preview.status, "ready");
  assert.deepEqual(preview.problems, []);
  assert.ok(preview.text !== null);
  const parsed = readBelt(preview.text, "local");
  assert.equal(parsed.ok, true);
  return {
    json: JSON.parse(preview.text),
    belt: parsed.belt,
  };
}

function formValues(selectedIndices, name, choice = "save") {
  return {
    action: [SAVE_QUESTION_ACTION],
    choice: [choice],
    name: [name],
    selected: selectedIndices.map((index) => String(index)),
  };
}

async function withTempLibrary(fn) {
  const raw = await mkdtemp(join(tmpdir(), "ct-namesake-save-preview-"));
  const root = await realpath(raw);
  const library = openBeltLibrary({
    root,
    read: (text) => readBelt(text, "local"),
    now: () => new Date(TIME),
  });
  try {
    await fn(library);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("same-folder namesake previews match collision groups before and after reversing checks", async () => {
  const q = sameFolderNamesakeQuestion();

  // Default collision report matches used vs unused checkmarks.
  const defaultGroups = findSaveReviewPinCollisions(q);
  assert.equal(defaultGroups.length, 1);
  assert.equal(defaultGroups[0].label, "site-check");
  assert.deepEqual(
    defaultGroups[0].entries.map((entry) => ({
      ref: entry.ref,
      commit: entry.commit,
      initiallyChecked: entry.initiallyChecked,
      currentlySelected: entry.currentlySelected,
    })),
    [
      {
        ref: usedSkillRef,
        commit: COMMIT_A,
        initiallyChecked: true,
        currentlySelected: true,
      },
      {
        ref: unusedSkillRef,
        commit: COMMIT_B,
        initiallyChecked: false,
        currentlySelected: false,
      },
    ],
  );

  // Default preview saves only the used revision and the used tool.
  const defaultPreview = await previewSaveChoiceFile(q);
  const defaultParsed = parseReadyLocalPreview(defaultPreview);
  assert.deepEqual(defaultPreview.selected, [usedSkillRef, usedToolRef]);
  assert.deepEqual(defaultParsed.belt.items, [
    {
      kind: "skill",
      name: "site-check",
      repo: "github.com/example/skills",
      path: "skills/site-check",
      commit: COMMIT_A,
    },
    {
      kind: "tool",
      server: "docs-server",
      url: SERVER_URL,
      tools: [{ name: "read_doc", fingerprint: FP_1 }],
    },
  ]);

  // Reversing the checked namesake switches both collision selection and preview pin.
  const reversedSelection = [unusedSkillRef, usedToolRef];
  const reversedGroups = findSaveReviewPinCollisions(q, reversedSelection);
  assert.equal(reversedGroups.length, 1);
  assert.deepEqual(
    reversedGroups[0].entries.map((entry) => ({
      ref: entry.ref,
      commit: entry.commit,
      initiallyChecked: entry.initiallyChecked,
      currentlySelected: entry.currentlySelected,
    })),
    [
      {
        ref: usedSkillRef,
        commit: COMMIT_A,
        initiallyChecked: true,
        currentlySelected: false,
      },
      {
        ref: unusedSkillRef,
        commit: COMMIT_B,
        initiallyChecked: false,
        currentlySelected: true,
      },
    ],
  );

  const reversedPreview = await previewSaveChoiceFile(q, {
    name: q.suggestedName,
    selected: reversedSelection,
  });
  const reversedParsed = parseReadyLocalPreview(reversedPreview);
  assert.deepEqual(reversedPreview.selected, [unusedSkillRef, usedToolRef]);
  assert.deepEqual(reversedParsed.belt.items, [
    {
      kind: "skill",
      name: "site-check",
      repo: "github.com/example/skills",
      path: "skills/site-check",
      commit: COMMIT_B,
    },
    {
      kind: "tool",
      server: "docs-server",
      url: SERVER_URL,
      tools: [{ name: "read_doc", fingerprint: FP_1 }],
    },
  ]);

  // Changing selection input order produces the exact same preview and rendered identities.
  const reorderedPreview = await previewSaveChoiceFile(q, {
    name: q.suggestedName,
    selected: [usedToolRef, unusedSkillRef],
  });
  const reorderedParsed = parseReadyLocalPreview(reorderedPreview);
  assert.deepEqual(reorderedPreview.selected, [unusedSkillRef, usedToolRef]);
  assert.equal(reorderedPreview.text, reversedPreview.text);
  assert.deepEqual(reorderedParsed.json, reversedParsed.json);

  // Rendered collision view preserves both commits and the original used/unused checks.
  const collisionHtml = renderPage(
    saveReviewPinCollisionsView(q, { selected: reversedSelection }),
  );
  assert.ok(collisionHtml.includes(COMMIT_A));
  assert.ok(collisionHtml.includes(COMMIT_B));
  assert.match(
    collisionHtml,
    /Checked \(used in this session\).*?Not selected/s,
  );
  assert.match(
    collisionHtml,
    /Unchecked \(unused in this session\).*?Selected/s,
  );
});

test("selecting both conflicting namesake revisions uses the existing validation outcome", async () => {
  const q = sameFolderNamesakeQuestion();
  const conflictingSelection = [usedSkillRef, unusedSkillRef, usedToolRef];

  const groups = findSaveReviewPinCollisions(q, conflictingSelection);
  assert.equal(groups.length, 1);
  assert.deepEqual(
    groups[0].entries.map((entry) => ({
      ref: entry.ref,
      initiallyChecked: entry.initiallyChecked,
      currentlySelected: entry.currentlySelected,
    })),
    [
      {
        ref: usedSkillRef,
        initiallyChecked: true,
        currentlySelected: true,
      },
      {
        ref: unusedSkillRef,
        initiallyChecked: false,
        currentlySelected: true,
      },
    ],
  );

  const preview = await previewSaveChoiceFile(q, {
    name: q.suggestedName,
    selected: conflictingSelection,
  });
  assert.equal(preview.status, "invalid");
  assert.equal(preview.version, null);
  assert.equal(preview.text, null);
  assert.deepEqual(preview.selected, [
    usedSkillRef,
    unusedSkillRef,
    usedToolRef,
  ]);
  assert.deepEqual(
    preview.problems.map((problem) => ({
      target: problem.target,
      field: problem.field,
      message: problem.message,
      selectionIndex: problem.selectionIndex,
      ref: problem.ref,
    })),
    [
      {
        target: "item",
        field: "selected",
        message: "Conflict: site-check",
        selectionIndex: 0,
        ref: usedSkillRef,
      },
      {
        target: "item",
        field: "selected",
        message: "Conflict: site-check",
        selectionIndex: 1,
        ref: unusedSkillRef,
      },
    ],
  );

  // Submitting the same conflicting selection produces the existing invalid outcome and no write.
  let writes = 0;
  const submitted = await submitSaveQuestion(
    q,
    formValues([0, 1, 2], q.suggestedName),
    async () => {
      writes += 1;
      return { status: "stored", entry: { id: "should-not-write" } };
    },
  );
  assert.equal(submitted.result.status, "invalid");
  assert.deepEqual(submitted.result.problems, ["Conflict: site-check"]);
  assert.equal(writes, 0);

  // Unrelated server tool checkbox is not marked invalid.
  const html = renderPage(
    await saveChoiceFilePreviewView(q, {
      name: q.suggestedName,
      selected: conflictingSelection,
    }),
  );
  assert.match(
    html,
    /value="0" checked aria-describedby="save-item-status-0 save-preview-errors" aria-invalid="true"/,
  );
  assert.match(
    html,
    /value="1" checked aria-describedby="save-item-status-1 save-preview-errors" aria-invalid="true"/,
  );
  assert.match(html, /value="2" checked aria-describedby="save-item-status-2"/);
  assert.doesNotMatch(html, /value="2"[^>]*aria-invalid="true"/);
});

test("distinct-origin namesakes stay distinguishable across reversed checks and selection orders", async () => {
  const q = differentOriginNamesakeQuestion();

  const beforeGroups = findSaveReviewPinCollisions(q);
  assert.equal(beforeGroups.length, 1);
  assert.equal(beforeGroups[0].label, "site-check");
  assert.deepEqual(
    beforeGroups[0].entries.map((entry) => ({
      ref: entry.ref,
      repo: entry.repo,
      folder: entry.folder,
      commit: entry.commit,
      initiallyChecked: entry.initiallyChecked,
      currentlySelected: entry.currentlySelected,
    })),
    [
      {
        ref: usedSkillRef,
        repo: "github.com/example/team-a",
        folder: "skills/team-a/site-check",
        commit: COMMIT_A,
        initiallyChecked: true,
        currentlySelected: true,
      },
      {
        ref: unusedSkillRef,
        repo: "github.com/example/team-b",
        folder: "skills/team-b/site-check",
        commit: COMMIT_B,
        initiallyChecked: false,
        currentlySelected: false,
      },
    ],
  );

  const beforePreview = await previewSaveChoiceFile(q);
  const beforeParsed = parseReadyLocalPreview(beforePreview);
  assert.deepEqual(beforePreview.selected, [usedSkillRef, usedToolRef]);
  assert.deepEqual(
    beforeParsed.belt.items.map((item) =>
      item.kind === "skill" ? item.commit : item.server,
    ),
    [COMMIT_A, "docs-server"],
  );

  const afterSelection = [unusedSkillRef, usedToolRef];
  const afterGroups = findSaveReviewPinCollisions(q, afterSelection);
  assert.deepEqual(
    afterGroups[0].entries.map((entry) => ({
      ref: entry.ref,
      initiallyChecked: entry.initiallyChecked,
      currentlySelected: entry.currentlySelected,
    })),
    [
      { ref: usedSkillRef, initiallyChecked: true, currentlySelected: false },
      { ref: unusedSkillRef, initiallyChecked: false, currentlySelected: true },
    ],
  );

  const afterPreview = await previewSaveChoiceFile(q, {
    name: q.suggestedName,
    selected: afterSelection,
  });
  const afterParsed = parseReadyLocalPreview(afterPreview);
  assert.deepEqual(afterPreview.selected, [unusedSkillRef, usedToolRef]);
  assert.deepEqual(
    afterParsed.belt.items.map((item) =>
      item.kind === "skill" ? item.commit : item.server,
    ),
    [COMMIT_B, "docs-server"],
  );

  // Selecting both distinct-origin namesakes succeeds in any order with identical output.
  const orderA = await previewSaveChoiceFile(q, {
    name: q.suggestedName,
    selected: [usedSkillRef, unusedSkillRef, usedToolRef],
  });
  const orderB = await previewSaveChoiceFile(q, {
    name: q.suggestedName,
    selected: [usedToolRef, unusedSkillRef, usedSkillRef],
  });
  const parsedA = parseReadyLocalPreview(orderA);
  const parsedB = parseReadyLocalPreview(orderB);
  assert.deepEqual(orderA.selected, [
    usedSkillRef,
    unusedSkillRef,
    usedToolRef,
  ]);
  assert.deepEqual(orderB.selected, orderA.selected);
  assert.equal(orderA.text, orderB.text);
  assert.deepEqual(parsedA.json, parsedB.json);
  assert.deepEqual(
    parsedA.belt.items.map((item) =>
      item.kind === "skill" ? `${item.repo}:${item.commit}` : item.server,
    ),
    [
      `github.com/example/team-a:${COMMIT_A}`,
      `github.com/example/team-b:${COMMIT_B}`,
      "docs-server",
    ],
  );
});

test("inspecting previews never writes to a library or silently checks an unused item", async () => {
  await withTempLibrary(async (library) => {
    const q = sameFolderNamesakeQuestion();
    const initialChecked = q.items.map((item) => ({
      ref: { kind: item.ref.kind, id: item.ref.id },
      checked: item.checked,
    }));
    assert.deepEqual(initialChecked, [
      { ref: usedSkillRef, checked: true },
      { ref: unusedSkillRef, checked: false },
      { ref: usedToolRef, checked: true },
      { ref: unusedToolRef, checked: false },
    ]);

    assert.deepEqual(await library.list(), { entries: [], unreadable: [] });

    await previewSaveChoiceFile(q);
    await previewSaveChoiceFile(q, {
      name: q.suggestedName,
      selected: [unusedSkillRef, usedToolRef],
    });
    await previewSaveChoiceFileFromValues(
      q,
      formValues([0, 1, 2], q.suggestedName),
    );
    const defaultHtml = renderPage(await saveChoiceFilePreviewView(q));

    assert.deepEqual(await library.list(), { entries: [], unreadable: [] });
    assert.deepEqual(
      q.items.map((item) => ({
        ref: { kind: item.ref.kind, id: item.ref.id },
        checked: item.checked,
      })),
      initialChecked,
    );

    // Unused namesake (index 1) and unused server tool (index 3) remain unchecked.
    assert.match(defaultHtml, /value="0" checked/);
    assert.match(
      defaultHtml,
      /value="1" aria-describedby="save-item-status-1"/,
    );
    assert.doesNotMatch(defaultHtml, /value="1" checked/);
    assert.match(defaultHtml, /value="2" checked/);
    assert.match(
      defaultHtml,
      /value="3" aria-describedby="save-item-status-3"/,
    );
    assert.doesNotMatch(defaultHtml, /value="3" checked/);
  });
});
