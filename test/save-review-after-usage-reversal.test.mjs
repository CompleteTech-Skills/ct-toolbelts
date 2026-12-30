import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  SAVE_QUESTION_ACTION,
  saveQuestionView,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";

const skill = {
  kind: "skill",
  name: "docs-helper",
  repo: "github.com/example/docs-skills",
  path: "skills/docs-helper",
  commit: "a".repeat(40),
};
const tool = {
  kind: "tool",
  server: "docs-server",
  package: "npm:@example/docs-server@1.2.3",
  tools: [
    {
      name: "search_docs",
      fingerprint: `sha256:${"1".repeat(64)}`,
    },
  ],
};
const extraSkill = {
  kind: "skill",
  name: "release-notes",
  repo: "github.com/example/docs-skills",
  path: "skills/release-notes",
  commit: "b".repeat(40),
};
const skillCandidate = {
  ref: { kind: "skill", id: "docs-helper" },
  item: skill,
};
const toolCandidate = {
  ref: { kind: "tool", id: "docs-server/search_docs" },
  item: tool,
};
const extraSkillCandidate = {
  ref: { kind: "skill", id: "release-notes" },
  item: extraSkill,
};
const candidates = [skillCandidate, toolCandidate, extraSkillCandidate];
const fixedTime = Date.parse("2026-12-30T10:00:00.000Z");

function eventFiles() {
  const base = nodeEventFiles();
  if (process.platform !== "win32") return base;
  return {
    ...base,
    async mkdir(dir) {
      await mkdir(dir, { recursive: true });
    },
  };
}

function clock() {
  let tick = 0;
  return () => new Date(fixedTime + tick++ * 1000);
}

async function temporaryRoot(t) {
  const root = await realpath(
    await mkdtemp(path.join(tmpdir(), "ct-save-review-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function makeLibrary(root, now) {
  return openBeltLibrary({
    root: path.join(root, "library"),
    read: readBelt,
    now,
  });
}

test("save review defaults follow each session after skill then tool usage reverses", async (t) => {
  const root = await temporaryRoot(t);
  const now = clock();
  const library = makeLibrary(root, now);
  const files = eventFiles();

  const firstSession = await openSessionEvents({
    root: path.join(root, "first-events"),
    sessionId: "skill-only-session",
    files,
    now,
  });
  await firstSession.record({
    type: "load",
    item: skillCandidate.ref,
    cause: "user",
  });
  await firstSession.record({ type: "use", item: skillCandidate.ref });

  const firstQuestion = buildSaveQuestion({
    candidates,
    events: firstSession.list(),
    job: "Docs lookup",
    takenNames: [],
  });
  assert.deepEqual(
    firstQuestion.items.map((item) => item.checked),
    [true, false, false],
  );
  const firstHtml = renderPage(saveQuestionView(firstQuestion));
  assert.match(firstHtml, /name="selected" value="0" checked/);
  assert.match(firstHtml, /name="selected" value="1"(?! checked)/);
  assert.match(firstHtml, /name="selected" value="2"(?! checked)/);

  const deferred = await submitSaveQuestion(
    firstQuestion,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["not-now"],
      name: [firstQuestion.suggestedName],
      selected: ["0"],
    },
    library.put,
  );
  assert.equal(deferred.result.status, "not-saved");
  const emptyLibrary = await library.list();
  assert.deepEqual(emptyLibrary.entries, []);
  assert.deepEqual(emptyLibrary.unreadable, []);

  const secondSession = await openSessionEvents({
    root: path.join(root, "second-events"),
    sessionId: "tool-only-session",
    files,
    now,
  });
  await secondSession.record({
    type: "load",
    item: toolCandidate.ref,
    cause: "user",
  });
  await secondSession.record({ type: "use", item: toolCandidate.ref });

  const secondCandidates = [toolCandidate, extraSkillCandidate, skillCandidate];
  const secondQuestion = buildSaveQuestion({
    candidates: secondCandidates,
    events: secondSession.list(),
    job: "Docs lookup",
    takenNames: [],
  });
  assert.deepEqual(
    secondQuestion.items.map(({ ref, checked }) => ({ ref, checked })),
    [
      { ref: toolCandidate.ref, checked: true },
      { ref: extraSkillCandidate.ref, checked: false },
      { ref: skillCandidate.ref, checked: false },
    ],
  );
  const secondHtml = renderPage(saveQuestionView(secondQuestion));
  assert.match(secondHtml, /name="selected" value="0" checked/);
  assert.match(secondHtml, /name="selected" value="1"(?! checked)/);
  assert.match(secondHtml, /name="selected" value="2"(?! checked)/);

  // Manually add the unused skill while leaving the previously used skill unchecked.
  const saved = await submitSaveQuestion(
    secondQuestion,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["docs-tool-notes"],
      selected: ["0", "1"],
    },
    library.put,
  );
  assert.equal(saved.result.status, "saved");
  const reopened = makeLibrary(root, now);
  const listing = await reopened.list();
  assert.equal(listing.entries.length, 1);
  assert.equal(listing.entries[0].name, "docs-tool-notes");
  assert.equal(listing.entries[0].version, "1.0.0");
  const stored = await reopened.get(saved.result.id);
  assert.ok(stored);
  const parsed = readBelt(stored.text, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.version, "1.0.0");
  assert.deepEqual(parsed.belt.items, [tool, extraSkill]);
  assert.equal(
    parsed.belt.items.some((item) => item.path === skill.path),
    false,
  );
});
