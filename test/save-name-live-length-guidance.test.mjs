import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  NAME_TAKEN_MESSAGE,
  SAVE_QUESTION_ACTION,
  saveQuestionView,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";

const TIME = "2026-12-30T10:00:00.000Z";
const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;

const skillOne = {
  kind: "skill",
  name: "site-check",
  repo: "github.com/example/skills",
  path: "skills/site-check",
  commit: COMMIT_A,
};

const skillTwo = {
  kind: "skill",
  name: "unused-helper",
  repo: "github.com/example/skills",
  path: "skills/unused-helper",
  commit: COMMIT_B,
};

const toolOne = {
  kind: "tool",
  server: "docs-tools",
  package: "npm:@example/docs-tools@1.0.0",
  tools: [{ name: "search_docs", fingerprint: FP_1 }],
};

function makeQuestion({ job = "Docs search", takenNames = [] } = {}) {
  return buildSaveQuestion({
    candidates: [
      { ref: { kind: "skill", id: "skill:one" }, item: skillOne },
      { ref: { kind: "skill", id: "skill:two" }, item: skillTwo },
      { ref: { kind: "tool", id: "tool:docs" }, item: toolOne },
    ],
    events: [
      {
        type: "load",
        item: { kind: "skill", id: "skill:one" },
        cause: "user",
        time: TIME,
        round: 1,
      },
      {
        type: "use",
        item: { kind: "skill", id: "skill:one" },
        time: TIME,
        round: 1,
      },
      {
        type: "load",
        item: { kind: "skill", id: "skill:two" },
        cause: "user",
        time: TIME,
        round: 1,
      },
      {
        type: "load",
        item: { kind: "tool", id: "tool:docs" },
        cause: "user",
        time: TIME,
        round: 1,
      },
    ],
    job,
    takenNames,
  });
}

function createMemoryLibrary(existingNames = []) {
  const taken = new Set(existingNames.map((n) => n.toLowerCase()));
  const writes = [];
  return {
    writes,
    async put(text, origin) {
      const parsed = readBelt(text, "local");
      if (!parsed.ok) {
        return { status: "invalid", problems: parsed.problems };
      }
      const key = parsed.belt.name.toLowerCase();
      if (taken.has(key)) {
        return { status: "exists" };
      }
      taken.add(key);
      writes.push({ text, origin, belt: parsed.belt });
      return {
        status: "stored",
        entry: {
          id: "c".repeat(64),
          origin,
          storedAt: TIME,
          name: parsed.belt.name,
          version: parsed.belt.version,
          text,
        },
      };
    },
  };
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function assertNameMessageAssociatedAndAnnouncedOnce(view, expectedPattern) {
  assert.deepEqual(accessibilityProblems(view), []);
  const html = renderPage(view);

  const describedByMatch = html.match(
    /<input[^>]*name="name"[^>]*aria-describedby="([^"]+)"[^>]*>/,
  );
  assert.ok(
    describedByMatch,
    "name input must reference the message via aria-describedby",
  );
  assert.match(
    describedByMatch[0],
    /aria-invalid="true"/,
    "name input must be marked aria-invalid when showing a name error",
  );

  const errorId = describedByMatch[1];
  const errorElMatch = html.match(
    new RegExp(`<p id="${escapeRegExp(errorId)}"[^>]*>([\\s\\S]*?)</p>`),
  );
  assert.ok(
    errorElMatch,
    `rendered page must include the referenced error element #${errorId}`,
  );
  const errorText = errorElMatch[1];
  assert.match(errorText, expectedPattern);

  assert.equal(typeof view.announcement, "string");
  assert.match(view.announcement, expectedPattern);
  assert.equal(view.announcement, errorText);

  const announcementMatch = html.match(
    /<div id="announcement"[^>]*>([\s\S]*?)<\/div>/,
  );
  assert.ok(announcementMatch);
  assert.equal(announcementMatch[1], view.announcement);
}

test("exact 64-character ASCII belt name is accepted and saved cleanly", async () => {
  const q = makeQuestion();
  const library = createMemoryLibrary();
  const exactName = "a".repeat(64);

  const submitted = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: [exactName],
      selected: ["0", "2"],
    },
    (text, origin) => library.put(text, origin),
  );

  assert.equal(submitted.result.status, "saved");
  assert.equal(library.writes.length, 1);
  assert.equal(library.writes[0].belt.name, exactName);
  assert.equal(library.writes[0].belt.items.length, 2);

  const html = renderPage(submitted.view);
  assert.doesNotMatch(html, /aria-invalid="true"/);
  assert.doesNotMatch(html, /name="name"[^>]*aria-describedby=/);
  assert.equal(submitted.view.announcement, "Belt saved.");
});

test("overlong all-ASCII name reports excessive length distinctly and preserves form state", async () => {
  const q = makeQuestion();
  const library = createMemoryLibrary();
  const tooLong = "a".repeat(65);

  const liveView = saveQuestionView(q, {
    name: tooLong,
    selected: [q.items[1].ref, q.items[2].ref],
  });
  assertNameMessageAssociatedAndAnnouncedOnce(
    liveView,
    /Invalid belt name\. Belt names must be 64 characters or fewer \(you entered 65\)\./,
  );
  assert.doesNotMatch(liveView.announcement, /must start with/i);
  assert.doesNotMatch(liveView.announcement, /Use only ASCII/i);
  const liveHtml = renderPage(liveView);
  assert.match(liveHtml, new RegExp(`value="${tooLong}"`));
  assert.doesNotMatch(liveHtml, /name="selected" value="0" checked/);
  assert.match(liveHtml, /name="selected" value="1" checked/);
  assert.match(liveHtml, /name="selected" value="2" checked/);

  const submitted = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: [tooLong],
      selected: ["1", "2"],
    },
    (text, origin) => library.put(text, origin),
  );

  assert.equal(submitted.result.status, "invalid");
  assert.equal(library.writes.length, 0);
  assertNameMessageAssociatedAndAnnouncedOnce(
    submitted.view,
    /Invalid belt name\. Belt names must be 64 characters or fewer \(you entered 65\)\./,
  );
  assert.doesNotMatch(submitted.view.announcement, /must start with/i);
  assert.doesNotMatch(submitted.view.announcement, /Use only ASCII/i);

  const html = renderPage(submitted.view);
  assert.match(
    html,
    new RegExp(`name="name" value="${tooLong}" maxlength="64" required`),
  );
  assert.doesNotMatch(html, /name="selected" value="0" checked/);
  assert.match(html, /name="selected" value="1" checked/);
  assert.match(html, /name="selected" value="2" checked/);
});

test("invalid short names distinguish invalid first character from unsupported characters", async () => {
  const q = makeQuestion();
  const library = createMemoryLibrary();

  const badStart = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["-bad-start"],
      selected: ["1"],
    },
    (text, origin) => library.put(text, origin),
  );
  assert.equal(badStart.result.status, "invalid");
  assert.equal(library.writes.length, 0);
  assertNameMessageAssociatedAndAnnouncedOnce(
    badStart.view,
    /Invalid belt name\. Belt names must start with an ASCII letter or digit/,
  );
  assert.doesNotMatch(badStart.view.announcement, /64 characters or fewer/i);
  assert.doesNotMatch(badStart.view.announcement, /Use only ASCII/i);
  const badStartHtml = renderPage(badStart.view);
  assert.match(badStartHtml, /value="-bad-start"/);
  assert.match(badStartHtml, /name="selected" value="1" checked/);
  assert.doesNotMatch(badStartHtml, /name="selected" value="0" checked/);

  const badChars = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["bad name"],
      selected: ["2"],
    },
    (text, origin) => library.put(text, origin),
  );
  assert.equal(badChars.result.status, "invalid");
  assert.equal(library.writes.length, 0);
  assertNameMessageAssociatedAndAnnouncedOnce(
    badChars.view,
    /Invalid belt name\. Use only ASCII letters, digits, dots \(\.\), underscores \(_\), or hyphens \(-\)\./,
  );
  assert.doesNotMatch(badChars.view.announcement, /64 characters or fewer/i);
  assert.doesNotMatch(badChars.view.announcement, /must start with/i);
  const badCharsHtml = renderPage(badChars.view);
  assert.match(badCharsHtml, /value="bad name"/);
  assert.match(badCharsHtml, /name="selected" value="2" checked/);
  assert.doesNotMatch(badCharsHtml, /name="selected" value="0" checked/);
});

test("correction to a valid taken name keeps state, then retry saves only selected references", async () => {
  const q = makeQuestion();
  const library = createMemoryLibrary(["taken-belt"]);

  const tooLong = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["x".repeat(66)],
      selected: ["1", "2"],
    },
    (text, origin) => library.put(text, origin),
  );
  assert.equal(tooLong.result.status, "invalid");
  assert.equal(library.writes.length, 0);

  const taken = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["taken-belt"],
      selected: ["1", "2"],
    },
    (text, origin) => library.put(text, origin),
  );
  assert.equal(taken.result.status, "name-taken");
  assert.equal(library.writes.length, 0);
  assertNameMessageAssociatedAndAnnouncedOnce(
    taken.view,
    new RegExp(escapeRegExp(NAME_TAKEN_MESSAGE)),
  );
  const takenHtml = renderPage(taken.view);
  assert.match(takenHtml, /value="taken-belt"/);
  assert.doesNotMatch(takenHtml, /name="selected" value="0" checked/);
  assert.match(takenHtml, /name="selected" value="1" checked/);
  assert.match(takenHtml, /name="selected" value="2" checked/);

  const saved = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["fresh-belt"],
      selected: ["1", "2"],
    },
    (text, origin) => library.put(text, origin),
  );
  assert.equal(saved.result.status, "saved");
  assert.equal(library.writes.length, 1);
  assert.equal(library.writes[0].belt.name, "fresh-belt");
  assert.deepEqual(
    library.writes[0].belt.items.map((item) => item.kind),
    ["skill", "tool"],
  );
  assert.equal(library.writes[0].belt.items[0].name, "unused-helper");
  assert.equal(library.writes[0].belt.items[1].server, "docs-tools");
});

test("Not now never writes even with an overlong belt name", async () => {
  const q = makeQuestion();
  let writes = 0;

  const submitted = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["not-now"],
      name: ["a".repeat(80)],
      selected: ["0", "1", "2"],
    },
    async () => {
      writes++;
      throw new Error("Not now must never write");
    },
  );

  assert.equal(submitted.result.status, "not-saved");
  assert.equal(writes, 0);
});

test("automatic name generation remains unchanged and renders without errors", () => {
  const q = makeQuestion({
    job: "Docs search workflow for a very long project task name",
    takenNames: ["docs-search-workflow-for-a-very-long-pro"],
  });

  assert.ok(q.suggestedName.length <= 40);
  assert.match(q.suggestedName, /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,39}$/);
  assert.notEqual(q.suggestedName, "docs-search-workflow-for-a-very-long-pro");

  const view = saveQuestionView(q);
  assert.deepEqual(accessibilityProblems(view), []);
  assert.equal(view.announcement, null);
  const html = renderPage(view);
  assert.match(
    html,
    new RegExp(
      `name="name" value="${escapeRegExp(q.suggestedName)}" maxlength="64" required`,
    ),
  );
  assert.doesNotMatch(html, /aria-invalid="true"/);
});
