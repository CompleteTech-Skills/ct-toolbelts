import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import {
  SAVE_QUESTION_ACTION,
  saveQuestionAnswer,
  saveQuestionView,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const time = "2026-12-30T10:00:00.000Z";
const itemA = {
  kind: "skill",
  name: "same-label",
  repo: "github.com/example/skills",
  path: "skills/one",
  commit: "a".repeat(40),
};
const itemB = { ...itemA, path: "skills/two", commit: "b".repeat(40) };
const itemC = {
  kind: "tool",
  server: "docs-tools",
  package: "npm:@example/docs-tools@1.0.0",
  tools: [{ name: "search_docs", fingerprint: `sha256:${"1".repeat(64)}` }],
};

function question() {
  return buildSaveQuestion({
    candidates: [
      { ref: { kind: "skill", id: "skill:one" }, item: itemA },
      { ref: { kind: "skill", id: "skill:two" }, item: itemB },
      { ref: { kind: "tool", id: "tool:docs" }, item: itemC },
    ],
    events: [
      {
        type: "load",
        item: { kind: "skill", id: "skill:one" },
        cause: "user",
        time,
        round: 1,
      },
      {
        type: "use",
        item: { kind: "skill", id: "skill:one" },
        time,
        round: 1,
      },
      {
        type: "load",
        item: { kind: "skill", id: "skill:two" },
        cause: "automatic",
        time,
        round: 1,
      },
      {
        type: "load",
        item: { kind: "tool", id: "tool:docs" },
        cause: "user",
        time,
        round: 1,
      },
    ],
    job: "Docs search",
    takenNames: [],
  });
}

test("renders distinct labelled candidates and submits the changed selection through core", async () => {
  const q = question();
  const html = renderPage(saveQuestionView(q));
  const candidateLabels =
    html.match(/<label><input[^>]*name="selected"[^>]*>same-label/g) ?? [];
  assert.equal(candidateLabels.length, 2);
  assert.match(html, /name="selected" value="0" checked/);
  assert.match(html, /name="selected" value="1"/);
  assert.match(html, /name="selected" value="2"/);
  assert.match(html, /name="name" value="docs-search"/);
  assert.match(html, /Save/);
  assert.match(html, /Not now/);
  assert.match(html, /Don’t ask in this project/);

  let writes = 0;
  let savedText = "";
  const submitted = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["docs-bundle"],
      selected: ["1", "2"],
    },
    async (text, origin) => {
      writes++;
      assert.equal(origin, "saved");
      savedText = text;
      const parsed = readBelt(text, "local");
      assert.equal(parsed.ok, true);
      return {
        status: "stored",
        entry: {
          id: "c".repeat(64),
          origin,
          storedAt: time,
          name: parsed.belt.name,
          version: parsed.belt.version,
          text,
        },
      };
    },
  );
  const result = submitted.result;
  assert.equal(result.status, "saved");
  assert.equal(writes, 1);
  const belt = readBelt(savedText, "local");
  assert.equal(belt.ok, true);
  assert.deepEqual(
    belt.belt.items.map((item) => item.kind),
    ["skill", "tool"],
  );
  assert.equal(belt.belt.items[0].path, "skills/two");
});

test("the two non-save choices remain distinct and never call put", async () => {
  const q = question();
  let writes = 0;
  const put = async () => {
    writes++;
    throw new Error("non-save choices must not write");
  };
  for (const [choice, expected] of [
    ["not-now", "not-saved"],
    ["never-in-project", "opt-out"],
  ]) {
    const submitted = await submitSaveQuestion(
      q,
      {
        action: [SAVE_QUESTION_ACTION],
        choice: [choice],
        name: [q.suggestedName],
        selected: ["0"],
      },
      put,
    );
    assert.equal(submitted.result.status, expected);
  }
  assert.equal(writes, 0);
});

test("non-save buttons bypass required name validation", () => {
  const html = renderPage(saveQuestionView(question(), { name: "" }));
  assert.match(html, /name="name" value="" maxlength="64" required/);
  assert.match(
    html,
    /type="submit" name="choice" value="not-now" formnovalidate/,
  );
  assert.match(
    html,
    /type="submit" name="choice" value="never-in-project" formnovalidate/,
  );
});

test("validation and name conflicts keep submitted name and selection visible", async () => {
  const q = question();
  const invalid = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["invalid name"],
      selected: ["1", "2"],
    },
    async () => {
      throw new Error("invalid name must not write");
    },
  );
  assert.equal(invalid.result.status, "invalid");
  const invalidHtml = renderPage(invalid.view);
  assert.match(invalidHtml, /value="invalid name"/);
  assert.match(invalidHtml, /value="1" checked/);
  assert.match(invalidHtml, /value="2" checked/);
  assert.match(invalidHtml, /Invalid belt name\./);

  const conflict = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["docs-bundle"],
      selected: ["1", "2"],
    },
    async () => ({ status: "exists" }),
  );
  assert.equal(conflict.result.status, "name-taken");
  const conflictHtml = renderPage(conflict.view);
  assert.match(conflictHtml, /value="docs-bundle"/);
  assert.match(conflictHtml, /value="1" checked/);
  assert.match(conflictHtml, /value="2" checked/);
  assert.match(conflictHtml, /already taken/);
});

test("core belt validation problems show their fix for 51 selected items", async () => {
  const candidates = Array.from({ length: 51 }, (_, index) => {
    const id = String(index + 1).padStart(2, "0");
    return {
      ref: { kind: "skill", id: `skill:${id}` },
      item: {
        ...itemA,
        name: `skill-${id}`,
        path: `skills/${id}`,
        commit: (index + 1).toString(16).padStart(40, "0"),
      },
    };
  });
  const q = buildSaveQuestion({
    candidates,
    events: candidates.map(({ ref }) => ({
      type: "use",
      item: ref,
      time,
      round: 1,
    })),
    job: "large session",
    takenNames: [],
  });

  const submitted = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["large-session"],
      selected: candidates.map((_, index) => String(index)),
    },
    async (text) => {
      const parsed = readBelt(text, "local");
      assert.equal(parsed.ok, false);
      return { status: "invalid", problems: parsed.problems };
    },
  );

  assert.equal(submitted.result.status, "invalid");
  const html = renderPage(submitted.view);
  assert.match(html, /Use between 1 and 50 entries\./);
  assert.doesNotMatch(html, /\[object Object\]/);
  assert.equal((html.match(/type="checkbox"[^>]*checked/g) ?? []).length, 51);
});

test("invalid selections map only displayed candidate indexes", () => {
  const q = question();
  assert.deepEqual(
    saveQuestionAnswer(q, {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["docs-bundle"],
      selected: ["2", "not-an-index", "9"],
    }),
    {
      choice: "save",
      name: "docs-bundle",
      selected: [q.items[2].ref],
    },
  );
});
