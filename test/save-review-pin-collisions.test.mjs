import assert from "node:assert/strict";
import test from "node:test";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  saveQuestionAnswer,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";
import {
  findSaveReviewPinCollisions,
  saveReviewPinCollisionsSection,
  saveReviewPinCollisionsView,
} from "../packages/picker/src/save-review-pin-collisions.ts";

const TIME = "2026-12-30T10:00:00.000Z";
const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;

function values(selected, name = "docs-check", choice = "save") {
  return {
    action: ["save-question-answer"],
    choice: [choice],
    name: [name],
    selected: selected.map((index) => String(index)),
  };
}

test("returns no section for unambiguous or identical-pin questions", () => {
  const unique = buildSaveQuestion({
    candidates: [
      {
        ref: { kind: "skill", id: "skill-a" },
        item: {
          kind: "skill",
          name: "alpha",
          repo: "github.com/example/skills",
          path: "skills/alpha",
          commit: COMMIT_A,
        },
      },
      {
        ref: { kind: "tool", id: "tool-b" },
        item: {
          kind: "tool",
          server: "example-tools",
          package: "npm:@example/tools@1.0.0",
          tools: [{ name: "inspect", fingerprint: FP_1 }],
        },
      },
    ],
    events: [
      {
        type: "use",
        item: { kind: "skill", id: "skill-a" },
        time: TIME,
        round: 1,
      },
    ],
    job: "docs check",
    takenNames: [],
  });

  assert.deepEqual(findSaveReviewPinCollisions(unique), []);
  assert.equal(saveReviewPinCollisionsSection(unique), null);
  const view = saveReviewPinCollisionsView(unique);
  assert.equal(view.body.length, 1);
  assert.doesNotMatch(renderPage(view), /Ambiguous save candidates/);

  const duplicateSamePin = buildSaveQuestion({
    candidates: [
      {
        ref: { kind: "skill", id: "skill-1" },
        item: {
          kind: "skill",
          name: "alpha",
          repo: "github.com/example/skills",
          path: "skills/alpha",
          commit: COMMIT_A,
        },
      },
      {
        ref: { kind: "skill", id: "skill-2" },
        item: {
          kind: "skill",
          name: "alpha",
          repo: "github.com/example/skills",
          path: "skills/alpha",
          commit: COMMIT_A,
        },
      },
    ],
    events: [],
    job: "docs check",
    takenNames: [],
  });

  assert.deepEqual(findSaveReviewPinCollisions(duplicateSamePin), []);
  assert.equal(saveReviewPinCollisionsSection(duplicateSamePin), null);
});

test("groups same-name skills across folders with exact pins and references", () => {
  const refOne = { kind: "skill", id: "skill:team-a" };
  const refTwo = { kind: "skill", id: "skill:team-b" };
  const q = buildSaveQuestion({
    candidates: [
      {
        ref: refOne,
        item: {
          kind: "skill",
          name: "review-docs",
          repo: "github.com/example/skills",
          path: "skills/team-a/review-docs",
          commit: COMMIT_A,
        },
      },
      {
        ref: refTwo,
        item: {
          kind: "skill",
          name: "review-docs",
          repo: "github.com/example/other",
          path: "skills/team-b/review-docs",
          commit: COMMIT_B,
        },
      },
    ],
    events: [{ type: "use", item: refOne, time: TIME, round: 1 }],
    job: "docs review",
    takenNames: [],
  });

  const groups = findSaveReviewPinCollisions(q);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].label, "review-docs");
  assert.deepEqual(
    groups[0].entries.map((entry) => ({
      ref: entry.ref,
      repo: entry.repo,
      folder: entry.folder,
      commit: entry.commit,
      initiallyChecked: entry.initiallyChecked,
      currentlySelected: entry.currentlySelected,
    })),
    [
      {
        ref: refOne,
        repo: "github.com/example/skills",
        folder: "skills/team-a/review-docs",
        commit: COMMIT_A,
        initiallyChecked: true,
        currentlySelected: true,
      },
      {
        ref: refTwo,
        repo: "github.com/example/other",
        folder: "skills/team-b/review-docs",
        commit: COMMIT_B,
        initiallyChecked: false,
        currentlySelected: false,
      },
    ],
  );

  const html = renderPage(saveReviewPinCollisionsView(q));
  assert.match(html, /Ambiguous save candidates/);
  assert.match(
    html,
    /review-docs — github\.com\/example\/skills<small> \(skill: skill:team-a\)<\/small>/,
  );
  assert.match(
    html,
    /review-docs — github\.com\/example\/other<small> \(skill: skill:team-b\)<\/small>/,
  );
  assert.match(html, /github\.com\/example\/skills/);
  assert.match(html, /skills\/team-a\/review-docs/);
  assert.match(html, /github\.com\/example\/other/);
  assert.match(html, /skills\/team-b\/review-docs/);
  assert.ok(html.includes(COMMIT_A));
  assert.ok(html.includes(COMMIT_B));
});

test("distinguishes two revisions of one skill folder", () => {
  const oldRef = { kind: "skill", id: "skill:rev-1" };
  const newRef = { kind: "skill", id: "skill:rev-2" };
  const q = buildSaveQuestion({
    candidates: [
      {
        ref: oldRef,
        item: {
          kind: "skill",
          name: "site-check",
          repo: "github.com/example/skills",
          path: "skills/site-check",
          commit: COMMIT_A,
        },
      },
      {
        ref: newRef,
        item: {
          kind: "skill",
          name: "site-check",
          repo: "github.com/example/skills",
          path: "skills/site-check",
          commit: COMMIT_B,
        },
      },
    ],
    events: [{ type: "use", item: oldRef, time: TIME, round: 1 }],
    job: "site check",
    takenNames: [],
  });

  const html = renderPage(saveReviewPinCollisionsView(q));
  assert.match(html, /site-check<small> \(skill: skill:rev-1\)<\/small>/);
  assert.match(html, /site-check<small> \(skill: skill:rev-2\)<\/small>/);
  assert.ok(html.includes(COMMIT_A));
  assert.ok(html.includes(COMMIT_B));
  assert.match(html, /Checked \(used in this session\)/);
  assert.match(html, /Unchecked \(unused in this session\)/);
  // Existing save form keeps unused item unchecked.
  assert.match(html, /value="0" checked/);
  assert.match(html, /value="1" aria-describedby/);
});

test("groups repeated tool names by server and exact fingerprint", () => {
  const toolOne = { kind: "tool", id: "tool:v1" };
  const toolTwo = { kind: "tool", id: "tool:v2" };
  const q = buildSaveQuestion({
    candidates: [
      {
        ref: toolOne,
        item: {
          kind: "tool",
          server: "site-tools",
          package: "npm:@example/site-tools@1.0.0",
          tools: [{ name: "check_links", fingerprint: FP_1 }],
        },
      },
      {
        ref: toolTwo,
        item: {
          kind: "tool",
          server: "site-tools",
          package: "npm:@example/site-tools@1.1.0",
          tools: [{ name: "check_links", fingerprint: FP_2 }],
        },
      },
    ],
    events: [{ type: "use", item: toolTwo, time: TIME, round: 1 }],
    job: "link check",
    takenNames: [],
  });

  const groups = findSaveReviewPinCollisions(q);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].label, "site-tools/check_links");
  assert.equal(groups[0].entries[0].server, "site-tools");
  assert.deepEqual(groups[0].entries[0].tools, [
    { name: "check_links", fingerprint: FP_1 },
  ]);
  assert.deepEqual(groups[0].entries[1].tools, [
    { name: "check_links", fingerprint: FP_2 },
  ]);

  const html = renderPage(saveReviewPinCollisionsView(q));
  assert.match(
    html,
    /site-tools\/check_links — npm:@example\/site-tools@1\.0\.0<small> \(tool: tool:v1\)<\/small><\/label>/,
  );
  assert.match(
    html,
    /site-tools\/check_links — npm:@example\/site-tools@1\.1\.0<small> \(tool: tool:v2\)<\/small><\/label>/,
  );
  assert.ok(html.includes(FP_1));
  assert.ok(html.includes(FP_2));
});

test("distinguishes original used checkmark from changed selection after a validation error", async () => {
  const usedRef = { kind: "skill", id: "same-id" };
  const unusedRef = { kind: "skill", id: "other-id" };
  const q = buildSaveQuestion({
    candidates: [
      {
        ref: usedRef,
        item: {
          kind: "skill",
          name: "docs-check",
          repo: "github.com/example/skills",
          path: "skills/docs-check",
          commit: COMMIT_A,
        },
      },
      {
        ref: unusedRef,
        item: {
          kind: "skill",
          name: "docs-check",
          repo: "github.com/example/skills",
          path: "skills/docs-check",
          commit: COMMIT_B,
        },
      },
    ],
    events: [{ type: "use", item: usedRef, time: TIME, round: 1 }],
    job: "docs check",
    takenNames: [],
  });

  // Validation error via the existing save flow does not write anything.
  let writes = 0;
  const submitted = await submitSaveQuestion(
    q,
    values([1], "bad name!"),
    async () => {
      writes++;
      return { status: "stored", entry: { id: "saved-1" } };
    },
  );
  assert.equal(submitted.result.status, "invalid");
  assert.equal(writes, 0);

  const edited = saveQuestionAnswer(q, values([1], "bad name!"));
  const view = saveReviewPinCollisionsView(q, {
    name: "bad name!",
    selected: edited.selected,
    message: "Invalid belt name.",
  });
  const html = renderPage(view);
  assert.match(html, /Invalid belt name\./);
  assert.match(html, /name="name" value="bad name!"/);
  assert.match(html, /name="action" value="save-question-answer"/);
  assert.match(html, /name="choice" value="save"/);
  assert.match(html, /name="choice" value="not-now"/);
  assert.match(html, /name="choice" value="never-in-project"/);

  const [group] = findSaveReviewPinCollisions(q, edited.selected);
  assert.deepEqual(
    group.entries.map((entry) => ({
      ref: entry.ref,
      initiallyChecked: entry.initiallyChecked,
      currentlySelected: entry.currentlySelected,
    })),
    [
      { ref: usedRef, initiallyChecked: true, currentlySelected: false },
      { ref: unusedRef, initiallyChecked: false, currentlySelected: true },
    ],
  );
  assert.match(html, /Checked \(used in this session\).*?Not selected/s);
  assert.match(html, /Unchecked \(unused in this session\).*?Selected/s);

  // Choosing not-now never writes even when an ambiguous candidate is selected.
  const declined = await submitSaveQuestion(
    q,
    values([1], "docs-check", "not-now"),
    async () => {
      writes++;
      return { status: "stored", entry: { id: "saved-2" } };
    },
  );
  assert.equal(declined.result.status, "not-saved");
  assert.equal(writes, 0);
});

test("preserves typed candidate references when a skill and tool share an id", () => {
  const skillRef = { kind: "skill", id: "shared-id" };
  const toolRef = { kind: "tool", id: "shared-id" };
  const q = {
    suggestedName: "mixed-belt",
    items: [
      {
        ref: skillRef,
        label: "checker",
        checked: true,
        item: {
          kind: "skill",
          name: "checker",
          repo: "github.com/example/skills",
          path: "skills/checker",
          commit: COMMIT_A,
        },
      },
      {
        ref: toolRef,
        label: "checker",
        checked: false,
        item: {
          kind: "tool",
          server: "example-tools",
          package: "npm:@example/tools@1.0.0",
          tools: [{ name: "checker", fingerprint: FP_1 }],
        },
      },
    ],
    choices: ["save", "not-now", "never-in-project"],
  };

  const [group] = findSaveReviewPinCollisions(q, [toolRef]);
  assert.deepEqual(
    group.entries.map((entry) => ({
      ref: entry.ref,
      kind: entry.kind,
      initiallyChecked: entry.initiallyChecked,
      currentlySelected: entry.currentlySelected,
    })),
    [
      {
        ref: skillRef,
        kind: "skill",
        initiallyChecked: true,
        currentlySelected: false,
      },
      {
        ref: toolRef,
        kind: "tool",
        initiallyChecked: false,
        currentlySelected: true,
      },
    ],
  );
});
