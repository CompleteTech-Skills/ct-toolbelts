import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  SAVE_QUESTION_ACTION,
  saveQuestionView,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";

const FIXED_TIME = "2026-12-30T12:00:00.000Z";
const COMMIT_SKILL = "c".repeat(40);
const FP_V1 = `sha256:${"1".repeat(64)}`;
const FP_V2 = `sha256:${"2".repeat(64)}`;
const PKG_V1 = "npm:@example/docs-tools@1.2.0";
const PKG_V2 = "npm:@example/docs-tools@2.0.0";

function createRecordingLibrary() {
  const calls = [];
  const stored = new Map();
  return {
    calls,
    stored,
    async put(text, origin) {
      calls.push({ text, origin });
      const parsed = readBelt(text, "local");
      if (!parsed.ok) {
        return { status: "invalid", problems: parsed.problems };
      }
      const existing = stored.get(parsed.belt.name);
      if (existing) {
        return { status: "exists", entry: existing };
      }
      const entry = {
        id: "d".repeat(64),
        origin,
        storedAt: FIXED_TIME,
        name: parsed.belt.name,
        version: parsed.belt.version,
        text,
      };
      stored.set(entry.name, entry);
      return { status: "stored", entry };
    },
  };
}

function readFormState(html) {
  const nameMatch = html.match(/<input[^>]*name="name"[^>]*value="([^"]*)"/);
  assert.ok(nameMatch, "expected name input in rendered form");
  const checkboxes = [];
  const checkboxPattern = /<input[^>]*type="checkbox"[^>]*>/g;
  for (const match of html.matchAll(checkboxPattern)) {
    const tag = match[0];
    const valueMatch = tag.match(/value="([^"]*)"/);
    assert.ok(valueMatch, "expected value attribute on checkbox");
    checkboxes.push({
      value: valueMatch[1],
      checked: /\bchecked\b/.test(tag),
    });
  }
  const selected = checkboxes.filter((box) => box.checked).map((b) => b.value);
  return { name: nameMatch[1], checkboxes, selected };
}

function buildConflictQuestion({ useV2 = true } = {}) {
  const toolV1 = {
    kind: "tool",
    server: "docs-tools",
    package: PKG_V1,
    tools: [{ name: "search_docs", fingerprint: FP_V1 }],
  };
  const toolV2 = {
    kind: "tool",
    server: "docs-tools",
    package: PKG_V2,
    tools: [{ name: "fetch_doc", fingerprint: FP_V2 }],
  };
  const unrelatedSkill = {
    kind: "skill",
    name: "release-notes",
    repo: "github.com/example/skills",
    path: "skills/release-notes",
    commit: COMMIT_SKILL,
  };

  const events = [
    {
      type: "load",
      item: { kind: "tool", id: "tool:docs-tools/search_docs" },
      cause: "user",
      time: FIXED_TIME,
      round: 1,
    },
    {
      type: "use",
      item: { kind: "tool", id: "tool:docs-tools/search_docs" },
      time: FIXED_TIME,
      round: 1,
    },
    {
      type: "load",
      item: { kind: "tool", id: "tool:docs-tools/fetch_doc" },
      cause: "user",
      time: FIXED_TIME,
      round: 1,
    },
    ...(useV2
      ? [
          {
            type: "use",
            item: { kind: "tool", id: "tool:docs-tools/fetch_doc" },
            time: FIXED_TIME,
            round: 1,
          },
        ]
      : []),
    {
      type: "load",
      item: { kind: "skill", id: "skill:release-notes" },
      cause: "user",
      time: FIXED_TIME,
      round: 1,
    },
    {
      type: "use",
      item: { kind: "skill", id: "skill:release-notes" },
      time: FIXED_TIME,
      round: 1,
    },
  ];

  return buildSaveQuestion({
    candidates: [
      {
        ref: { kind: "tool", id: "tool:docs-tools/search_docs" },
        item: toolV1,
      },
      {
        ref: { kind: "tool", id: "tool:docs-tools/fetch_doc" },
        item: toolV2,
      },
      {
        ref: { kind: "skill", id: "skill:release-notes" },
        item: unrelatedSkill,
      },
    ],
    events,
    job: "Docs research",
    takenNames: [],
  });
}

test("blocks conflicting server package versions and saves first version after repair", async () => {
  const question = buildConflictQuestion();
  const initialHtml = renderPage(saveQuestionView(question));
  assert.match(initialHtml, /docs-tools\/search_docs/);
  assert.match(initialHtml, /docs-tools\/fetch_doc/);
  assert.match(initialHtml, /release-notes/);

  const initialState = readFormState(initialHtml);
  assert.equal(initialState.name, "docs-research");
  assert.deepEqual(initialState.selected, ["0", "1", "2"]);

  const library = createRecordingLibrary();
  const beltName = "docs-research-v1";

  const conflicting = await submitSaveQuestion(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: [beltName],
      selected: initialState.selected,
    },
    (text, origin) => library.put(text, origin),
  );

  assert.equal(conflicting.result.status, "invalid");
  assert.deepEqual(conflicting.result.problems, [
    "Conflict: docs-tools/fetch_doc",
  ]);
  assert.equal(library.calls.length, 0);
  assert.equal(library.stored.size, 0);

  const errorHtml = renderPage(conflicting.view);
  assert.match(errorHtml, /role="status"/);
  assert.match(errorHtml, /Conflict: docs-tools\/fetch_doc/);
  assert.match(
    conflicting.view.announcement ?? "",
    /Conflict: docs-tools\/fetch_doc/,
  );

  const errorState = readFormState(errorHtml);
  assert.equal(errorState.name, beltName);
  assert.deepEqual(errorState.selected, ["0", "1", "2"]);

  const repairedSelected = errorState.selected.filter((value) => value !== "1");
  assert.deepEqual(repairedSelected, ["0", "2"]);

  const saved = await submitSaveQuestion(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: [errorState.name],
      selected: repairedSelected,
    },
    (text, origin) => library.put(text, origin),
  );

  assert.equal(saved.result.status, "saved");
  assert.equal(library.calls.length, 1);
  assert.equal(library.calls[0].origin, "saved");
  assert.equal(library.stored.size, 1);

  const entry = library.stored.get(beltName);
  assert.ok(entry);
  const parsed = readBelt(entry.text, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, beltName);
  assert.equal(parsed.belt.items.length, 2);

  const tools = parsed.belt.items.filter((item) => item.kind === "tool");
  const skills = parsed.belt.items.filter((item) => item.kind === "skill");
  assert.equal(tools.length, 1);
  assert.equal(tools[0].server, "docs-tools");
  assert.equal(tools[0].package, PKG_V1);
  assert.equal(tools[0].url, undefined);
  assert.deepEqual(tools[0].tools, [
    { name: "search_docs", fingerprint: FP_V1 },
  ]);

  assert.equal(skills.length, 1);
  assert.equal(skills[0].name, "release-notes");
  assert.equal(skills[0].repo, "github.com/example/skills");
  assert.equal(skills[0].path, "skills/release-notes");
  assert.equal(skills[0].commit, COMMIT_SKILL);
});

test("blocks conflicting server package versions and saves opposite version after repair", async () => {
  const question = buildConflictQuestion();
  const initialState = readFormState(renderPage(saveQuestionView(question)));
  assert.deepEqual(initialState.selected, ["0", "1", "2"]);

  const library = createRecordingLibrary();
  const beltName = "docs-research-v2";

  const conflicting = await submitSaveQuestion(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: [beltName],
      selected: initialState.selected,
    },
    (text, origin) => library.put(text, origin),
  );

  assert.equal(conflicting.result.status, "invalid");
  assert.deepEqual(conflicting.result.problems, [
    "Conflict: docs-tools/fetch_doc",
  ]);
  assert.equal(library.calls.length, 0);
  assert.equal(library.stored.size, 0);

  const errorState = readFormState(renderPage(conflicting.view));
  assert.equal(errorState.name, beltName);
  assert.deepEqual(errorState.selected, ["0", "1", "2"]);

  const repairedSelected = errorState.selected.filter((value) => value !== "0");
  assert.deepEqual(repairedSelected, ["1", "2"]);

  const saved = await submitSaveQuestion(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: [errorState.name],
      selected: repairedSelected,
    },
    (text, origin) => library.put(text, origin),
  );

  assert.equal(saved.result.status, "saved");
  assert.equal(library.calls.length, 1);
  assert.equal(library.calls[0].origin, "saved");
  assert.equal(library.stored.size, 1);

  const entry = library.stored.get(beltName);
  assert.ok(entry);
  const parsed = readBelt(entry.text, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, beltName);
  assert.equal(parsed.belt.items.length, 2);

  const tools = parsed.belt.items.filter((item) => item.kind === "tool");
  const skills = parsed.belt.items.filter((item) => item.kind === "skill");
  assert.equal(tools.length, 1);
  assert.equal(tools[0].server, "docs-tools");
  assert.equal(tools[0].package, PKG_V2);
  assert.equal(tools[0].url, undefined);
  assert.deepEqual(tools[0].tools, [{ name: "fetch_doc", fingerprint: FP_V2 }]);

  assert.equal(skills.length, 1);
  assert.equal(skills[0].name, "release-notes");
  assert.equal(skills[0].repo, "github.com/example/skills");
  assert.equal(skills[0].path, "skills/release-notes");
  assert.equal(skills[0].commit, COMMIT_SKILL);
});

test("cancelling after a server version conflict writes nothing to the library", async () => {
  const question = buildConflictQuestion();
  const initialState = readFormState(renderPage(saveQuestionView(question)));
  const library = createRecordingLibrary();

  const conflicting = await submitSaveQuestion(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["docs-research-cancelled"],
      selected: initialState.selected,
    },
    (text, origin) => library.put(text, origin),
  );

  assert.equal(conflicting.result.status, "invalid");
  assert.equal(library.calls.length, 0);
  assert.equal(library.stored.size, 0);

  const errorHtml = renderPage(conflicting.view);
  assert.match(
    errorHtml,
    /type="submit" name="choice" value="not-now" formnovalidate/,
  );
  assert.match(
    errorHtml,
    /type="submit" name="choice" value="never-in-project" formnovalidate/,
  );
  const errorState = readFormState(errorHtml);

  for (const [choice, expectedStatus] of [
    ["not-now", "not-saved"],
    ["never-in-project", "opt-out"],
  ]) {
    const cancelled = await submitSaveQuestion(
      question,
      {
        action: [SAVE_QUESTION_ACTION],
        choice: [choice],
        name: [errorState.name],
        selected: errorState.selected,
      },
      (text, origin) => library.put(text, origin),
    );
    assert.equal(cancelled.result.status, expectedStatus);
    assert.equal(library.calls.length, 0);
    assert.equal(library.stored.size, 0);
  }
});

test("loaded-only conflicting server tool starts unchecked and does not block saving used items", async () => {
  const question = buildConflictQuestion({ useV2: false });
  const initialHtml = renderPage(saveQuestionView(question));
  const initialState = readFormState(initialHtml);
  assert.deepEqual(initialState.checkboxes, [
    { value: "0", checked: true },
    { value: "1", checked: false },
    { value: "2", checked: true },
  ]);

  const library = createRecordingLibrary();
  const saved = await submitSaveQuestion(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["docs-research-used-only"],
      selected: initialState.selected,
    },
    (text, origin) => library.put(text, origin),
  );

  assert.equal(saved.result.status, "saved");
  assert.equal(library.calls.length, 1);

  const entry = library.stored.get("docs-research-used-only");
  assert.ok(entry);
  const parsed = readBelt(entry.text, "local");
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.belt.items, [
    {
      kind: "tool",
      server: "docs-tools",
      package: PKG_V1,
      tools: [{ name: "search_docs", fingerprint: FP_V1 }],
    },
    {
      kind: "skill",
      name: "release-notes",
      repo: "github.com/example/skills",
      path: "skills/release-notes",
      commit: COMMIT_SKILL,
    },
  ]);
});
