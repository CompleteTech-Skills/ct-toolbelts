import assert from "node:assert/strict";
import test from "node:test";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { saveQuestionAnswer } from "../packages/picker/src/save-belt-screen.ts";
import { saveChoiceReviewDifferencesView } from "../packages/picker/src/save-choice-review-differences.ts";
import { submitSaveQuestion } from "../packages/picker/src/save-belt-screen.ts";

const TIME = "2026-12-30T10:00:00.000Z";
const usedSkill = { kind: "skill", id: "same-id" };
const unusedTool = { kind: "tool", id: "same-id" };
const unusedSkill = { kind: "skill", id: "skill:unused" };

function question() {
  return buildSaveQuestion({
    candidates: [
      {
        ref: usedSkill,
        item: {
          kind: "skill",
          name: "used-helper",
          repo: "github.com/example/skills",
          path: "skills/used-helper",
          commit: "a".repeat(40),
        },
      },
      {
        ref: unusedTool,
        item: {
          kind: "tool",
          server: "example-tools",
          package: "npm:@example/tools@1.0.0",
          tools: [{ name: "inspect", fingerprint: `sha256:${"1".repeat(64)}` }],
        },
      },
      {
        ref: unusedSkill,
        item: {
          kind: "skill",
          name: "unused-helper",
          repo: "github.com/example/skills",
          path: "skills/unused-helper",
          commit: "b".repeat(40),
        },
      },
    ],
    events: [{ type: "use", item: usedSkill, time: TIME, round: 1 }],
    job: "docs review",
    takenNames: [],
  });
}

function values(selected, name = "docs-review", choice = "save") {
  return {
    action: ["save-question-answer"],
    choice: [choice],
    name: [name],
    selected: selected.map((index) => String(index)),
  };
}

test("reviews both selection directions, preserves typed identity, and can revert", () => {
  const q = question();
  // The selected tool shares its id with the used skill but remains distinct.
  const edited = saveQuestionAnswer(q, values([1, 2]));
  assert.deepEqual(edited.selected, [unusedTool, unusedSkill]);
  const html = renderPage(
    saveChoiceReviewDifferencesView(q, {
      name: "my-corrected-name",
      selected: edited.selected,
      message: "That belt name is already taken.",
    }),
  );
  assert.match(html, /name="name" value="my-corrected-name"/);
  assert.match(html, /name="action" value="save-question-answer"/);
  assert.match(html, /name="choice" value="save"/);
  assert.match(html, /name="choice" value="not-now"/);
  assert.match(html, /name="choice" value="never-in-project"/);
  assert.match(html, /Used items left out \(1\)/);
  assert.match(html, /used-helper<small> \(skill: same-id\)<\/small>/);
  assert.match(html, /Unused items included \(2\)/);
  assert.match(
    html,
    /example-tools\/inspect<small> \(tool: same-id\)<\/small>/,
  );
  assert.match(html, /unused-helper<small> \(skill: skill:unused\)<\/small>/);

  const reverted = saveQuestionAnswer(q, values([0]));
  const revertedHtml = renderPage(
    saveChoiceReviewDifferencesView(q, { selected: reverted.selected }),
  );
  assert.doesNotMatch(revertedHtml, /Selection review summary/);
});

test("shows an empty selection after an edit and descriptions follow parsed choices", () => {
  const q = question();
  const answer = saveQuestionAnswer(q, values([]));
  const html = renderPage(
    saveChoiceReviewDifferencesView(q, { selected: answer.selected }),
  );
  assert.match(html, /No items selected \(0 of 3\)\./);
  assert.match(html, /Used items left out \(1\)/);
  assert.doesNotMatch(html, /Unused items included/);

  const corrected = saveQuestionAnswer(q, values([0, 1]));
  const correctedHtml = renderPage(
    saveChoiceReviewDifferencesView(q, { selected: corrected.selected }),
  );
  assert.match(correctedHtml, /1 skill and 1 tool across 1 server\./);
  assert.match(correctedHtml, /Unused items included \(1\)/);
  assert.match(correctedHtml, /2 of 3 items selected\./);
  assert.match(correctedHtml, /value="0" checked/);
  assert.match(correctedHtml, /value="1" checked/);
  assert.match(correctedHtml, /value="2" aria-describedby/);
});

test("rendering is read-only and corrected name with not now never persists", async () => {
  const q = question();
  let writes = 0;
  const view = saveChoiceReviewDifferencesView(q, {
    name: "corrected-name",
    selected: [unusedTool],
    message: "Select at least one item to save.",
  });
  renderPage(view);
  assert.equal(writes, 0);

  const submitted = await submitSaveQuestion(
    q,
    values([1], "corrected-name", "not-now"),
    async () => {
      writes++;
      return { status: "exists" };
    },
  );
  assert.equal(submitted.result.status, "not-saved");
  assert.equal(writes, 0);
  assert.match(renderPage(submitted.view), /Nothing was saved\./);
});
