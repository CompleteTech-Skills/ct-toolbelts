import assert from "node:assert/strict";
import test from "node:test";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { saveQuestionAnswer } from "../packages/picker/src/save-belt-screen.ts";
import { submitSaveQuestionWithVersionReview } from "../packages/picker/src/save-review-version-binding.ts";

const TIME = "2026-12-30T10:00:00.000Z";

function skill(id, name, commit, label = name) {
  return {
    ref: { kind: "skill", id },
    item: {
      kind: "skill",
      name: label,
      repo: "github.com/example/skills",
      path: `skills/${name}`,
      commit: commit.repeat(40),
    },
  };
}

function tool(id, fingerprint) {
  return {
    ref: { kind: "tool", id },
    item: {
      kind: "tool",
      server: "ops",
      package: "npm:@example/tools@1.0.0",
      tools: [
        { name: "inspect", fingerprint: `sha256:${fingerprint.repeat(64)}` },
      ],
    },
  };
}

function question(candidates, used = []) {
  return buildSaveQuestion({
    candidates,
    events: used.map((ref) => ({
      type: "use",
      item: ref,
      time: TIME,
      round: 1,
    })),
    job: "review binding",
    takenNames: [],
  });
}

function values(indexes, name = "reviewed-belt", choice = "save") {
  return {
    action: ["save-question-answer"],
    choice: [choice],
    name: [name],
    selected: indexes,
  };
}

test("requires fresh review across reorder and version changes, then saves the fresh choice", async () => {
  const originalSkill = skill("skill:a", "alpha", "a");
  const originalTool = tool("tool:b", "b");
  const unaffected = skill("skill:c", "gamma", "c");
  const unaffectedTwo = skill("skill:d", "delta", "f");
  const shown = question(
    [originalSkill, originalTool, unaffected, unaffectedTwo],
    [originalSkill.ref],
  );
  const replacementSkill = skill("skill:a", "alpha", "d");
  const replacementTool = tool("tool:b", "e");
  const latest = question(
    [unaffectedTwo, replacementTool, replacementSkill, unaffected],
    [unaffected.ref],
  );
  const writes = [];
  const put = async (text, origin) => {
    writes.push({ text, origin });
    return { status: "stored", entry: { id: "belt-1" } };
  };

  const first = await submitSaveQuestionWithVersionReview(
    shown,
    values(["0", "1", "2", "3"]),
    latest,
    put,
  );

  assert.equal(first.status, "review-required");
  assert.equal(writes.length, 0);
  assert.equal(first.rebase.name, "reviewed-belt");
  assert.deepEqual(first.rebase.selected, [unaffectedTwo.ref, unaffected.ref]);
  assert.equal(first.rebase.changed.length, 2);
  assert.equal(first.rebase.reordered, true);
  const html = renderPage(first.view);
  assert.match(html, /reviewed-belt/);
  assert.match(html, /Changed versions needing fresh review \(2\)/);
  assert.match(html, /alpha/);
  assert.match(html, /inspect/);

  const freshAnswer = saveQuestionAnswer(
    latest,
    values(["0", "1", "3"], "reviewed-belt"),
  );
  assert.deepEqual(freshAnswer.selected, [
    unaffectedTwo.ref,
    replacementTool.ref,
    unaffected.ref,
  ]);
  const second = await submitSaveQuestionWithVersionReview(
    latest,
    values(["0", "1", "3"], "reviewed-belt"),
    latest,
    put,
  );
  assert.equal(second.status, "submitted");
  assert.equal(second.submission.result.status, "saved");
  assert.equal(writes.length, 1);
  assert.equal(writes[0].origin, "saved");
  assert.match(writes[0].text, /reviewed-belt/);
  assert.match(writes[0].text, /inspect/);
  assert.doesNotMatch(writes[0].text, new RegExp("a".repeat(40)));
});

test("fresh review omits removed selections and reports changed row metadata", async () => {
  const removed = skill("skill:gone", "gone", "a");
  const renamed = skill("skill:label", "plain", "b", "old label");
  const shown = question([removed, renamed]);
  const metadataChanged = skill("skill:label", "plain", "b", "new label");
  const latest = question([metadataChanged]);
  let writes = 0;

  const result = await submitSaveQuestionWithVersionReview(
    shown,
    values(["0", "1"], "keep-this-name"),
    latest,
    async () => {
      writes++;
      return { status: "stored", entry: { id: "unexpected" } };
    },
  );

  assert.equal(result.status, "review-required");
  assert.equal(writes, 0);
  assert.equal(result.rebase.name, "keep-this-name");
  assert.deepEqual(result.rebase.selected, []);
  assert.equal(result.rebase.removed.length, 1);
  assert.match(renderPage(result.view), /new label/);
});

test("cancellation does not write, even when the candidate snapshot changed", async () => {
  const oldQuestion = question([skill("skill:a", "alpha", "a")]);
  const latest = question([skill("skill:a", "alpha", "b")]);
  let writes = 0;

  const result = await submitSaveQuestionWithVersionReview(
    oldQuestion,
    values(["0"], "cancelled-name", "not-now"),
    latest,
    async () => {
      writes++;
      return { status: "stored", entry: { id: "unexpected" } };
    },
  );

  assert.equal(result.status, "submitted");
  assert.equal(result.submission.result.status, "not-saved");
  assert.equal(writes, 0);
});
