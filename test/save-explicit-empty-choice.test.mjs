import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import {
  SAVE_QUESTION_ACTION,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const time = "2026-12-30T10:00:00.000Z";
const usedSkill = {
  kind: "skill",
  name: "site-check",
  repo: "github.com/example/skills",
  path: "skills/site-check",
  commit: "a".repeat(40),
};
const usedTool = {
  kind: "tool",
  server: "site-tools",
  package: "npm:@example/site-tools@1.2.3",
  tools: [
    {
      name: "check_links",
      fingerprint: `sha256:${"1".repeat(64)}`,
    },
  ],
};
const unusedSkill = {
  kind: "skill",
  name: "image-audit",
  repo: "github.com/example/skills",
  path: "skills/image-audit",
  commit: "b".repeat(40),
};
const skillRef = { kind: "skill", id: "skill:site-check" };
const toolRef = { kind: "tool", id: "tool:check-links" };
const unusedRef = { kind: "skill", id: "skill:image-audit" };

function makeQuestion() {
  return buildSaveQuestion({
    candidates: [
      { ref: skillRef, item: usedSkill },
      { ref: toolRef, item: usedTool },
      { ref: unusedRef, item: unusedSkill },
    ],
    events: [
      { type: "load", item: skillRef, cause: "user", time, round: 1 },
      { type: "use", item: skillRef, time, round: 1 },
      { type: "load", item: toolRef, cause: "user", time, round: 1 },
      { type: "use", item: toolRef, time, round: 1 },
      { type: "load", item: unusedRef, cause: "automatic", time, round: 1 },
    ],
    job: "Check site images",
    takenNames: [],
  });
}

test("an explicit empty save stays empty, then an unused item saves exactly", async (t) => {
  const rawRoot = await mkdtemp(join(tmpdir(), "ct-save-empty-choice-"));
  const root = await realpath(rawRoot);
  t.after(async () => rm(root, { recursive: true, force: true }));
  const openLibrary = () =>
    openBeltLibrary({
      root,
      read: (text, origin) =>
        readBelt(text, origin === "saved" ? "local" : "portable"),
      now: () => new Date(time),
    });
  const question = makeQuestion();

  assert.deepEqual(
    question.items.map(({ checked }) => checked),
    [true, true, false],
  );
  const library = openLibrary();
  let putCalls = 0;
  const put = async (text, origin) => {
    putCalls++;
    return library.put(text, origin);
  };

  // Browsers omit an unchecked checkbox field completely from the form body.
  const empty = await submitSaveQuestion(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["image-audit-only"],
    },
    put,
  );
  assert.equal(empty.result.status, "invalid");
  assert.deepEqual(empty.result.problems, [
    "Select at least one item to save.",
  ]);
  assert.match(renderPage(empty.view), /Select at least one item to save\./);
  assert.doesNotMatch(
    renderPage(empty.view),
    /value="0" checked|value="1" checked/,
  );
  assert.equal(putCalls, 0);
  assert.deepEqual((await openLibrary().list()).entries, []);

  const saved = await submitSaveQuestion(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["image-audit-only"],
      selected: ["2"],
    },
    put,
  );
  assert.equal(saved.result.status, "saved");
  assert.equal(putCalls, 1);
  const reopened = await openLibrary().list();
  assert.equal(reopened.unreadable.length, 0);
  assert.equal(reopened.entries.length, 1);
  assert.equal(reopened.entries[0].name, "image-audit-only");
  const parsed = readBelt(reopened.entries[0].text, "local");
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.belt.items, [unusedSkill]);
});

test("empty selections keep the two non-save outcomes distinct and write nothing", async () => {
  const question = makeQuestion();
  let putCalls = 0;
  const put = async () => {
    putCalls++;
    throw new Error("non-save choices must not write");
  };

  for (const [choice, expected, feedback] of [
    ["not-now", "not-saved", "Nothing was saved."],
    [
      "never-in-project",
      "opt-out",
      "I won’t ask to save a belt again in this project.",
    ],
  ]) {
    const submitted = await submitSaveQuestion(
      question,
      {
        action: [SAVE_QUESTION_ACTION],
        choice: [choice],
        name: [question.suggestedName],
      },
      put,
    );
    assert.equal(submitted.result.status, expected);
    assert.equal(submitted.view.announcement, feedback);
    assert.match(
      renderPage(submitted.view),
      new RegExp(feedback.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    );
  }
  assert.equal(putCalls, 0);
});
