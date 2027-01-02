import assert from "node:assert/strict";
import test from "node:test";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { SAVE_QUESTION_ACTION } from "../packages/picker/src/save-belt-screen.ts";
import {
  RESTORE_USED_CHOICE,
  submitSaveQuestionWithRestoreUsed,
} from "../packages/picker/src/save-question-restore-used.ts";
import {
  saveQuestionRestoreUsedPinReviewView,
  submitSaveQuestionRestoreUsedPinReview,
} from "../packages/picker/src/restore-used-pin-review.ts";

const TIME = "2026-12-30T10:00:00.000Z";

function skill(refId, path, commit) {
  return {
    ref: { kind: "skill", id: refId },
    item: {
      kind: "skill",
      name: "check",
      repo: "github.com/example/skills",
      path,
      commit: commit.repeat(40),
    },
  };
}

function tool(refId, server, fingerprint) {
  return {
    ref: { kind: "tool", id: refId },
    item: {
      kind: "tool",
      server,
      package: `npm:@example/${server}@1.0.0`,
      tools: [
        { name: "inspect", fingerprint: `sha256:${fingerprint.repeat(64)}` },
      ],
    },
  };
}

function question(candidates, used, job = "review") {
  return buildSaveQuestion({
    candidates,
    events: used.map((ref) => ({
      type: "use",
      item: ref,
      time: TIME,
      round: 1,
    })),
    job,
    takenNames: [],
  });
}

function values(choice, selected, name = "my-draft") {
  return {
    action: [SAVE_QUESTION_ACTION],
    choice: [choice],
    selected: selected.map(String),
    name: [name],
  };
}

test("composes restore with exact repeated-label revision review", async () => {
  const used = skill("used", "skills/used", "a");
  const unusedNamesake = skill("unused", "skills/unused", "b");
  const serverOne = tool("one", "server-one", "1");
  const serverTwo = tool("two", "server-two", "2");
  const q = question(
    [used, unusedNamesake, serverOne, serverTwo],
    [used.ref, serverOne.ref],
  );
  const customQuestion = { ...q, suggestedName: "suggested-name" };
  let writes = 0;
  const put = async () => {
    writes++;
    throw new Error("restore review must not save");
  };

  const html = renderPage(
    saveQuestionRestoreUsedPinReviewView(customQuestion, {
      name: "my-draft-name",
      selected: [unusedNamesake.ref, serverTwo.ref],
    }),
  );
  assert.match(html, /Restore used items/);
  assert.match(html, /my-draft-name/);
  assert.match(html, /skills\/used/);
  assert.match(html, /skills\/unused/);
  assert.match(html, new RegExp(used.item.commit));
  assert.match(html, new RegExp(unusedNamesake.item.commit));
  assert.match(html, /server-one/);
  assert.match(html, /server-two/);
  assert.match(html, new RegExp(serverTwo.item.tools[0].fingerprint));
  assert.match(html, new RegExp(serverOne.item.tools[0].fingerprint));
  assert.match(html, new RegExp(serverTwo.item.tools[0].fingerprint));
  assert.match(html, /Would re-check:/);
  assert.match(html, /Would uncheck:/);
  assert.match(html, /Checked \(used in this session\)/);
  assert.match(html, /Unchecked \(unused in this session\)/);

  const restored = await submitSaveQuestionRestoreUsedPinReview(
    customQuestion,
    values(RESTORE_USED_CHOICE, [1, 3], "my-draft-name"),
    put,
  );
  assert.equal(restored.action, "restored");
  assert.equal(writes, 0);
  const restoredHtml = renderPage(restored.view);
  assert.match(restoredHtml, /name="name" value="my-draft-name"/);
  assert.match(restoredHtml, /value="0" checked/);
  assert.match(restoredHtml, /value="1" aria-describedby/);
});

test("a newer question replaces the open comparison when restore is submitted", async () => {
  const oldQuestion = question(
    [skill("old", "skills/old", "a")],
    [{ kind: "skill", id: "old" }],
    "old question",
  );
  const openView = saveQuestionRestoreUsedPinReviewView(oldQuestion, {
    name: "kept-draft",
  });
  assert.match(renderPage(openView), /skills\/old/);

  const latest = question(
    [
      skill("latest-used", "skills/latest-used", "c"),
      skill("latest-unused", "skills/latest-unused", "d"),
    ],
    [{ kind: "skill", id: "latest-used" }],
    "new question",
  );
  let writes = 0;
  const result = await submitSaveQuestionRestoreUsedPinReview(
    latest,
    values(RESTORE_USED_CHOICE, [1], "kept-draft"),
    async () => {
      writes++;
      throw new Error("restore must not save");
    },
  );

  assert.equal(result.action, "restored");
  assert.equal(writes, 0);
  const html = renderPage(result.view);
  assert.match(html, /skills\/latest-used/);
  assert.match(html, new RegExp(latest.items[0].item.commit));
  assert.doesNotMatch(html, /skills\/old/);
  assert.match(html, /name="name" value="kept-draft"/);
});

test("restore, cancel, and back never call the supplied save callback", async () => {
  const item = skill("used", "skills/used", "a");
  const q = question([item], [item.ref]);
  let writes = 0;
  const put = async () => {
    writes++;
    throw new Error("non-save action called save callback");
  };

  const restore = await submitSaveQuestionWithRestoreUsed(
    q,
    values(RESTORE_USED_CHOICE, []),
    put,
  );
  assert.equal(restore.action, "restored");

  const cancel = await submitSaveQuestionRestoreUsedPinReview(
    q,
    values("not-now", [0]),
    put,
  );
  assert.equal(cancel.result?.status, "not-saved");

  const back = await submitSaveQuestionRestoreUsedPinReview(
    q,
    { action: ["back"], choice: ["back"], selected: ["0"], name: ["my-draft"] },
    put,
  );
  assert.equal(back.result?.status, "not-saved");
  assert.equal(writes, 0);
});
