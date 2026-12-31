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
const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const COMMIT_C = "c".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;

function createMemoryLibrary() {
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
  const selected = [];
  const checkboxPattern = /<input[^>]*type="checkbox"[^>]*>/g;
  for (const match of html.matchAll(checkboxPattern)) {
    const tag = match[0];
    if (!/\bchecked\b/.test(tag)) continue;
    const valueMatch = tag.match(/value="([^"]*)"/);
    assert.ok(valueMatch, "expected value attribute on checked checkbox");
    selected.push(valueMatch[1]);
  }
  return { name: nameMatch[1], selected };
}

test("recovers from a conflicting skill selection by unchecking one version and saving once", async () => {
  const skillV1 = {
    kind: "skill",
    name: "site-check",
    repo: "github.com/example/skills",
    path: "skills/site-check",
    commit: COMMIT_A,
  };
  const skillV2 = {
    kind: "skill",
    name: "site-check",
    repo: "github.com/example/skills",
    path: "skills/site-check",
    commit: COMMIT_B,
  };
  const unrelatedTool = {
    kind: "tool",
    server: "docs-tools",
    package: "npm:@example/docs-tools@1.0.0",
    tools: [{ name: "search_docs", fingerprint: FP_1 }],
  };

  const question = buildSaveQuestion({
    candidates: [
      { ref: { kind: "skill", id: "skill:site-check-v1" }, item: skillV1 },
      { ref: { kind: "skill", id: "skill:site-check-v2" }, item: skillV2 },
      { ref: { kind: "tool", id: "tool:search_docs" }, item: unrelatedTool },
    ],
    events: [
      {
        type: "load",
        item: { kind: "skill", id: "skill:site-check-v1" },
        cause: "user",
        time: FIXED_TIME,
        round: 1,
      },
      {
        type: "use",
        item: { kind: "skill", id: "skill:site-check-v1" },
        time: FIXED_TIME,
        round: 1,
      },
      {
        type: "load",
        item: { kind: "skill", id: "skill:site-check-v2" },
        cause: "user",
        time: FIXED_TIME,
        round: 1,
      },
      {
        type: "use",
        item: { kind: "skill", id: "skill:site-check-v2" },
        time: FIXED_TIME,
        round: 1,
      },
      {
        type: "load",
        item: { kind: "tool", id: "tool:search_docs" },
        cause: "user",
        time: FIXED_TIME,
        round: 1,
      },
      {
        type: "use",
        item: { kind: "tool", id: "tool:search_docs" },
        time: FIXED_TIME,
        round: 1,
      },
    ],
    job: "Docs check",
    takenNames: [],
  });

  const initialHtml = renderPage(saveQuestionView(question));
  const initialState = readFormState(initialHtml);
  assert.equal(initialState.name, "docs-check");
  assert.deepEqual(initialState.selected, ["0", "1", "2"]);

  const library = createMemoryLibrary();
  const editedName = "docs-check-resolved";

  const conflicting = await submitSaveQuestion(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: [editedName],
      selected: initialState.selected,
    },
    (text, origin) => library.put(text, origin),
  );

  assert.equal(conflicting.result.status, "invalid");
  assert.deepEqual(conflicting.result.problems, ["Conflict: site-check"]);
  assert.equal(library.calls.length, 0);
  assert.equal(library.stored.size, 0);

  const errorHtml = renderPage(conflicting.view);
  assert.match(errorHtml, /role="status"/);
  assert.match(errorHtml, /Conflict: site-check/);
  assert.match(conflicting.view.announcement ?? "", /Conflict: site-check/);

  const errorState = readFormState(errorHtml);
  assert.equal(errorState.name, editedName);
  assert.deepEqual(errorState.selected, ["0", "1", "2"]);

  // Drop only index 0 (v1), keeping index 1 (v2) and unrelated index 2.
  const correctedSelected = errorState.selected.filter((id) => id !== "0");
  assert.deepEqual(correctedSelected, ["1", "2"]);

  const recovered = await submitSaveQuestion(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: [errorState.name],
      selected: correctedSelected,
    },
    (text, origin) => library.put(text, origin),
  );

  assert.equal(recovered.result.status, "saved");
  assert.equal(library.calls.length, 1);
  assert.equal(library.calls[0].origin, "saved");
  assert.equal(library.stored.size, 1);

  const entry = library.stored.get(editedName);
  assert.ok(entry);
  const parsed = readBelt(entry.text, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, editedName);
  assert.equal(parsed.belt.items.length, 2);

  const skills = parsed.belt.items.filter((item) => item.kind === "skill");
  const tools = parsed.belt.items.filter((item) => item.kind === "tool");
  assert.equal(skills.length, 1);
  assert.equal(skills[0].name, "site-check");
  assert.equal(skills[0].path, "skills/site-check");
  assert.equal(skills[0].commit, COMMIT_B);
  assert.equal(tools.length, 1);
  assert.equal(tools[0].server, "docs-tools");
  assert.deepEqual(tools[0].tools, [
    { name: "search_docs", fingerprint: FP_1 },
  ]);
});

test("recovers from a conflicting tool selection by unchecking one version and saving once", async () => {
  const toolV1 = {
    kind: "tool",
    server: "site-tools",
    package: "npm:@example/site-tools@1.0.0",
    tools: [{ name: "check_links", fingerprint: FP_1 }],
  };
  const toolV2 = {
    kind: "tool",
    server: "site-tools",
    package: "npm:@example/site-tools@2.0.0",
    tools: [{ name: "check_links", fingerprint: FP_2 }],
  };
  const unrelatedSkill = {
    kind: "skill",
    name: "link-summary",
    repo: "github.com/example/skills",
    path: "skills/link-summary",
    commit: COMMIT_C,
  };

  const question = buildSaveQuestion({
    candidates: [
      { ref: { kind: "tool", id: "tool:check_links-v1" }, item: toolV1 },
      { ref: { kind: "tool", id: "tool:check_links-v2" }, item: toolV2 },
      {
        ref: { kind: "skill", id: "skill:link-summary" },
        item: unrelatedSkill,
      },
    ],
    events: [
      {
        type: "use",
        item: { kind: "tool", id: "tool:check_links-v1" },
        time: FIXED_TIME,
        round: 1,
      },
      {
        type: "use",
        item: { kind: "tool", id: "tool:check_links-v2" },
        time: FIXED_TIME,
        round: 1,
      },
      {
        type: "use",
        item: { kind: "skill", id: "skill:link-summary" },
        time: FIXED_TIME,
        round: 1,
      },
    ],
    job: "Link audit",
    takenNames: [],
  });

  const initialHtml = renderPage(saveQuestionView(question));
  const initialState = readFormState(initialHtml);
  assert.equal(initialState.name, "link-audit");
  assert.deepEqual(initialState.selected, ["0", "1", "2"]);

  const library = createMemoryLibrary();
  const editedName = "link-audit-v1";

  const conflicting = await submitSaveQuestion(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: [editedName],
      selected: initialState.selected,
    },
    (text, origin) => library.put(text, origin),
  );

  assert.equal(conflicting.result.status, "invalid");
  assert.deepEqual(conflicting.result.problems, [
    "Conflict: site-tools/check_links",
  ]);
  assert.equal(library.calls.length, 0);
  assert.equal(library.stored.size, 0);

  const errorHtml = renderPage(conflicting.view);
  assert.match(errorHtml, /Conflict: site-tools\/check_links/);
  const errorState = readFormState(errorHtml);
  assert.equal(errorState.name, editedName);
  assert.deepEqual(errorState.selected, ["0", "1", "2"]);

  // Drop only index 1 (v2), keeping index 0 (v1) and unrelated index 2.
  const correctedSelected = errorState.selected.filter((id) => id !== "1");
  const recovered = await submitSaveQuestion(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: [errorState.name],
      selected: correctedSelected,
    },
    (text, origin) => library.put(text, origin),
  );

  assert.equal(recovered.result.status, "saved");
  assert.equal(library.calls.length, 1);

  const entry = library.stored.get(editedName);
  assert.ok(entry);
  const parsed = readBelt(entry.text, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, editedName);
  assert.equal(parsed.belt.items.length, 2);

  const tools = parsed.belt.items.filter((item) => item.kind === "tool");
  const skills = parsed.belt.items.filter((item) => item.kind === "skill");
  assert.equal(tools.length, 1);
  assert.equal(tools[0].server, "site-tools");
  assert.equal(tools[0].package, "npm:@example/site-tools@1.0.0");
  assert.deepEqual(tools[0].tools, [
    { name: "check_links", fingerprint: FP_1 },
  ]);
  assert.equal(skills.length, 1);
  assert.equal(skills[0].name, "link-summary");
  assert.equal(skills[0].commit, COMMIT_C);
});

test("dismissing after a selection conflict writes nothing to the library", async () => {
  const skillV1 = {
    kind: "skill",
    name: "site-check",
    repo: "github.com/example/skills",
    path: "skills/site-check",
    commit: COMMIT_A,
  };
  const skillV2 = {
    kind: "skill",
    name: "site-check",
    repo: "github.com/example/skills",
    path: "skills/site-check",
    commit: COMMIT_B,
  };
  const unrelatedTool = {
    kind: "tool",
    server: "docs-tools",
    package: "npm:@example/docs-tools@1.0.0",
    tools: [{ name: "search_docs", fingerprint: FP_1 }],
  };

  const question = buildSaveQuestion({
    candidates: [
      { ref: { kind: "skill", id: "skill:site-check-v1" }, item: skillV1 },
      { ref: { kind: "skill", id: "skill:site-check-v2" }, item: skillV2 },
      { ref: { kind: "tool", id: "tool:search_docs" }, item: unrelatedTool },
    ],
    events: [
      {
        type: "use",
        item: { kind: "skill", id: "skill:site-check-v1" },
        time: FIXED_TIME,
        round: 1,
      },
      {
        type: "use",
        item: { kind: "skill", id: "skill:site-check-v2" },
        time: FIXED_TIME,
        round: 1,
      },
      {
        type: "use",
        item: { kind: "tool", id: "tool:search_docs" },
        time: FIXED_TIME,
        round: 1,
      },
    ],
    job: "Docs check",
    takenNames: [],
  });

  const library = createMemoryLibrary();
  const initialState = readFormState(renderPage(saveQuestionView(question)));
  const conflicting = await submitSaveQuestion(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["discarded-belt"],
      selected: initialState.selected,
    },
    (text, origin) => library.put(text, origin),
  );

  assert.equal(conflicting.result.status, "invalid");
  assert.equal(library.calls.length, 0);

  const errorState = readFormState(renderPage(conflicting.view));
  for (const [choice, expectedStatus] of [
    ["not-now", "not-saved"],
    ["never-in-project", "opt-out"],
  ]) {
    const dismissed = await submitSaveQuestion(
      question,
      {
        action: [SAVE_QUESTION_ACTION],
        choice: [choice],
        name: [errorState.name],
        selected: errorState.selected,
      },
      (text, origin) => library.put(text, origin),
    );
    assert.equal(dismissed.result.status, expectedStatus);
    assert.equal(library.calls.length, 0);
    assert.equal(library.stored.size, 0);
  }
});
