import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";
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

const usedSkill = {
  kind: "skill",
  name: "changelog-writer",
  repo: "github.com/example/release-skills",
  path: "skills/changelog-writer",
  commit: "a".repeat(40),
};

const unusedSkill = {
  kind: "skill",
  name: "notes-formatter",
  repo: "github.com/example/release-skills",
  path: "skills/notes-formatter",
  commit: "b".repeat(40),
};

const lateTool = {
  kind: "tool",
  server: "release-tools",
  package: "npm:@example/release-tools@1.2.3",
  tools: [
    {
      name: "check_version",
      fingerprint: `sha256:${"1".repeat(64)}`,
    },
  ],
};

const usedSkillCandidate = {
  ref: { kind: "skill", id: "changelog-writer" },
  item: usedSkill,
};

const unusedSkillCandidate = {
  ref: { kind: "skill", id: "notes-formatter" },
  item: unusedSkill,
};

const lateToolCandidate = {
  ref: { kind: "tool", id: "release-tools/check_version" },
  item: lateTool,
};

const candidates = [
  usedSkillCandidate,
  unusedSkillCandidate,
  lateToolCandidate,
];

const fixedStart = Date.parse("2026-12-30T10:00:00.000Z");

function makeClock() {
  let step = 0;
  return () => new Date(fixedStart + step++ * 1000);
}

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

function memoryFile() {
  let content;
  return {
    async read() {
      return content;
    },
    async replace(text) {
      content = text;
    },
  };
}

async function temporaryRoot(t) {
  const root = await realpath(
    await mkdtemp(path.join(tmpdir(), "ct-save-late-use-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function openIsolatedLibrary(root, now) {
  return openBeltLibrary({
    root: path.join(root, "library"),
    read: readBelt,
    now,
  });
}

function assertCheckboxState(html, index, checked) {
  const pattern = new RegExp(
    `name="selected" value="${index}"${checked ? " checked" : "(?! checked)"}`,
  );
  assert.match(html, pattern);
}

test("late first use between eligible rounds is checked by default and overridden by form selection", async (t) => {
  const root = await temporaryRoot(t);
  const now = makeClock();
  const library = openIsolatedLibrary(root, now);
  let putCalls = 0;
  const put = async (text, origin) => {
    putCalls += 1;
    return library.put(text, origin);
  };

  const session = await openSessionEvents({
    root: path.join(root, "events"),
    sessionId: "late-use-session",
    files: eventFiles(),
    now,
  });

  // Round 1: load a mixed set of skills and a tool, use only the first skill.
  await session.record({
    type: "load",
    item: usedSkillCandidate.ref,
    cause: "user",
  });
  await session.record({
    type: "load",
    item: unusedSkillCandidate.ref,
    cause: "user",
  });
  await session.record({
    type: "load",
    item: lateToolCandidate.ref,
    cause: "user",
  });
  const firstSkillUse = await session.record({
    type: "use",
    item: usedSkillCandidate.ref,
  });
  assert.equal(firstSkillUse?.round, 1);
  await session.record({ type: "round-end" });

  // Round 2 completes so the session becomes eligible for a save prompt.
  await session.record({ type: "round-end" });
  const memory = openSaveMemory(memoryFile());
  const eligible = await memory.shouldAsk({
    project: path.join(root, "project"),
    events: session.list(),
    beltItems: [],
  });
  assert.equal(eligible.ask, true);
  assert.equal(eligible.reason, "ask");

  // Between eligible rounds (round 3, before round-end), the tool is used for the first time.
  const lateToolUse = await session.record({
    type: "use",
    item: lateToolCandidate.ref,
  });
  assert.equal(lateToolUse?.round, 3);
  const duplicateToolUse = await session.record({
    type: "use",
    item: lateToolCandidate.ref,
  });
  assert.equal(duplicateToolUse, null);

  // Build one real save question from the mixed session events.
  const question = buildSaveQuestion({
    candidates,
    events: session.list(),
    job: "Release check",
    takenNames: [],
  });

  assert.deepEqual(
    question.items.map(({ ref, checked }) => ({ ref, checked })),
    [
      { ref: usedSkillCandidate.ref, checked: true },
      { ref: unusedSkillCandidate.ref, checked: false },
      { ref: lateToolCandidate.ref, checked: true },
    ],
  );
  assert.deepEqual(question.choices, ["save", "not-now", "never-in-project"]);

  const html = renderPage(saveQuestionView(question));
  assertCheckboxState(html, 0, true);
  assertCheckboxState(html, 1, false);
  assertCheckboxState(html, 2, true);
  assert.equal(putCalls, 0);

  // Exercise not-now with the same usage defaults and confirm zero writes.
  const deferred = await submitSaveQuestion(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["not-now"],
      name: [question.suggestedName],
      selected: ["0", "2"],
    },
    put,
  );
  assert.equal(deferred.result.status, "not-saved");
  assert.equal(putCalls, 0);
  const afterNotNow = await library.list();
  assert.deepEqual(afterNotNow.entries, []);
  assert.deepEqual(afterNotNow.unreadable, []);

  // Save with the used skill explicitly deselected and the unused skill explicitly selected.
  const beltName = "release-check-custom";
  const saved = await submitSaveQuestion(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: [beltName],
      selected: ["1", "2"],
    },
    put,
  );
  assert.equal(saved.result.status, "saved");
  assert.equal(putCalls, 1);

  const reopened = openIsolatedLibrary(root, now);
  const listing = await reopened.list();
  assert.equal(listing.entries.length, 1);
  assert.equal(listing.entries[0].name, beltName);
  assert.equal(listing.entries[0].version, "1.0.0");

  const stored = await reopened.get(saved.result.id);
  assert.ok(stored);
  assert.equal(stored.origin, "saved");

  const parsed = readBelt(stored.text, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, beltName);
  assert.equal(parsed.belt.version, "1.0.0");
  assert.deepEqual(parsed.belt.items, [unusedSkill, lateTool]);
  assert.equal(
    parsed.belt.items.some(
      (item) => item.kind === "skill" && item.name === usedSkill.name,
    ),
    false,
  );
});
