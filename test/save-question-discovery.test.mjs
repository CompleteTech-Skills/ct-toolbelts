import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  SAVE_QUESTION_ACTION,
  saveQuestionView,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";

const TIME = "2026-12-30T14:00:00.000Z";
const USED_SKILL_COMMIT = "1".repeat(40);
const UNUSED_SKILL_COMMIT = "2".repeat(40);
const USED_TOOL_FP = `sha256:${"a".repeat(64)}`;
const UNUSED_TOOL_FP = `sha256:${"b".repeat(64)}`;
const SHARED_SERVER = "docs-tools";
const SHARED_PACKAGE = "npm:@example-org/docs-tools@1.2.3";

const USED_SKILL = {
  kind: "skill",
  name: "release-check",
  repo: "github.com/example-org/sample-skills",
  path: "skills/release-check",
  commit: USED_SKILL_COMMIT,
};

const UNUSED_SKILL = {
  kind: "skill",
  name: "site-audit",
  repo: "github.com/example-org/sample-skills",
  path: "skills/site-audit",
  commit: UNUSED_SKILL_COMMIT,
};

const SHARED_TOOL_USED = {
  kind: "tool",
  server: SHARED_SERVER,
  package: SHARED_PACKAGE,
  tools: [{ name: "search_docs", fingerprint: USED_TOOL_FP }],
};

const SHARED_TOOL_UNUSED = {
  kind: "tool",
  server: SHARED_SERVER,
  package: SHARED_PACKAGE,
  tools: [{ name: "check_links", fingerprint: UNUSED_TOOL_FP }],
};

function readForLibrary(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

function makeLibrary(root) {
  return openBeltLibrary({
    root,
    read: readForLibrary,
    now: () => new Date(TIME),
  });
}

async function createTempLibraryRoot(t) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "save-question-discovery-")),
  );
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "library");
}

function makeQuestion() {
  return buildSaveQuestion({
    candidates: [
      { ref: { kind: "skill", id: "skill:release-check" }, item: USED_SKILL },
      { ref: { kind: "skill", id: "skill:site-audit" }, item: UNUSED_SKILL },
      {
        ref: { kind: "tool", id: "tool:docs-tools/search_docs" },
        item: SHARED_TOOL_USED,
      },
      {
        ref: { kind: "tool", id: "tool:docs-tools/check_links" },
        item: SHARED_TOOL_UNUSED,
      },
    ],
    events: [
      {
        type: "load",
        item: { kind: "skill", id: "skill:release-check" },
        cause: "user",
        time: TIME,
        round: 1,
      },
      {
        type: "use",
        item: { kind: "skill", id: "skill:release-check" },
        time: TIME,
        round: 1,
      },
      {
        type: "load",
        item: { kind: "skill", id: "skill:site-audit" },
        cause: "automatic",
        time: TIME,
        round: 1,
      },
      {
        type: "load",
        item: { kind: "tool", id: "tool:docs-tools/search_docs" },
        cause: "user",
        time: TIME,
        round: 1,
      },
      {
        type: "use",
        item: { kind: "tool", id: "tool:docs-tools/search_docs" },
        time: TIME,
        round: 1,
      },
      {
        type: "load",
        item: { kind: "tool", id: "tool:docs-tools/check_links" },
        cause: "automatic",
        time: TIME,
        round: 1,
      },
    ],
    job: "Release workflow",
    takenNames: [],
  });
}

function assertDefaultCheckboxes(html, suggestedName) {
  assert.match(html, new RegExp(`name="name" value="${suggestedName}"`));
  assert.match(html, /name="selected" value="0" checked\b/);
  assert.match(html, /name="selected" value="1"(?! checked)/);
  assert.match(html, /name="selected" value="2" checked\b/);
  assert.match(html, /name="selected" value="3"(?! checked)/);
  assert.ok(html.includes("docs-tools/search_docs"));
  assert.ok(html.includes("docs-tools/check_links"));
  assert.ok(html.includes("Save"));
  assert.ok(html.includes("Not now"));
  assert.ok(html.includes("Don’t ask in this project"));
}

test("explicit save from picker appears in personal belt search with exact selected members", async (t) => {
  const libraryRoot = await createTempLibraryRoot(t);
  const library = makeLibrary(libraryRoot);
  const question = makeQuestion();
  const chosenName = "chosen-site-belt";

  // Rendering the form alone shows used items checked and unused unchecked, saving nothing.
  const html = renderPage(saveQuestionView(question));
  assertDefaultCheckboxes(html, question.suggestedName);
  assert.deepEqual(await library.list(), { entries: [], unreadable: [] });

  // Deliberately deselect used skill (0), select unused skill (1),
  // keep used tool (2) on the shared server, and leave unused tool (3) unchecked.
  const submission = await submitSaveQuestion(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: [chosenName],
      selected: ["1", "2"],
    },
    (text, origin) => library.put(text, origin),
  );
  assert.equal(submission.result.status, "saved");

  // Reopen the library with a fresh handle and read the personal search snapshot.
  const reopened = makeLibrary(libraryRoot);
  const snapshot = await readLibrarySearchSnapshot(reopened);
  assert.deepEqual(snapshot.unreadable, []);
  assert.equal(snapshot.candidates.length, 1);
  assert.equal(snapshot.candidates[0].source, "saved");
  assert.equal(snapshot.candidates[0].entry.id, submission.result.id);
  assert.equal(snapshot.candidates[0].entry.name, chosenName);
  assert.deepEqual(snapshot.candidates[0].entry.sources.value, ["saved"]);

  // Searching by the chosen name finds the saved belt; the replaced suggested name does not.
  const found = await searchBelts({
    needs: ["chosen site belt"],
    local: async () => snapshot.candidates,
    publicBelts: async () => [],
  });
  assert.equal(found.next, "offer-belt");
  assert.equal(found.matches.length, 1);
  assert.equal(found.matches[0].covers, true);
  assert.equal(found.matches[0].candidate.source, "saved");
  assert.equal(found.matches[0].candidate.entry.name, chosenName);
  assert.equal(found.matches[0].candidate.entry.id, submission.result.id);

  const missedSuggested = await searchBelts({
    needs: ["release workflow"],
    local: async () => snapshot.candidates,
    publicBelts: async () => [],
  });
  assert.equal(missedSuggested.next, "single-items");
  assert.deepEqual(missedSuggested.matches, []);

  // Resolve the matched entry and inspect the actual stored belt members.
  const resolved = await reopened.get(found.matches[0].candidate.entry.id);
  assert.ok(resolved);
  assert.equal(resolved.name, chosenName);
  assert.equal(resolved.origin, "saved");
  const parsed = readBelt(resolved.text, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, chosenName);
  assert.deepEqual(parsed.belt.items, [
    {
      kind: "skill",
      name: "site-audit",
      repo: "github.com/example-org/sample-skills",
      path: "skills/site-audit",
      commit: UNUSED_SKILL_COMMIT,
    },
    {
      kind: "tool",
      server: SHARED_SERVER,
      package: SHARED_PACKAGE,
      tools: [{ name: "search_docs", fingerprint: USED_TOOL_FP }],
    },
  ]);
});

test("Not now stores no belt and yields no searchable candidate in a fresh library", async (t) => {
  const libraryRoot = await createTempLibraryRoot(t);
  const library = makeLibrary(libraryRoot);
  const question = makeQuestion();
  const html = renderPage(saveQuestionView(question));
  assertDefaultCheckboxes(html, question.suggestedName);

  const submission = await submitSaveQuestion(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["not-now"],
      name: ["chosen-site-belt"],
      selected: ["1", "2"],
    },
    (text, origin) => library.put(text, origin),
  );
  assert.equal(submission.result.status, "not-saved");

  const reopened = makeLibrary(libraryRoot);
  assert.deepEqual(await reopened.list(), { entries: [], unreadable: [] });
  const snapshot = await readLibrarySearchSnapshot(reopened);
  assert.deepEqual(snapshot.candidates, []);
  assert.deepEqual(snapshot.unreadable, []);

  for (const query of ["chosen site belt", "release workflow"]) {
    const result = await searchBelts({
      needs: [query],
      local: async () => snapshot.candidates,
      publicBelts: async () => [],
    });
    assert.equal(result.next, "single-items");
    assert.deepEqual(result.matches, []);
  }
});

test("project opt-out stores no belt and yields no searchable candidate in a fresh library", async (t) => {
  const libraryRoot = await createTempLibraryRoot(t);
  const library = makeLibrary(libraryRoot);
  const question = makeQuestion();
  const html = renderPage(saveQuestionView(question));
  assertDefaultCheckboxes(html, question.suggestedName);

  const submission = await submitSaveQuestion(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["never-in-project"],
      name: ["chosen-site-belt"],
      selected: ["1", "2"],
    },
    (text, origin) => library.put(text, origin),
  );
  assert.equal(submission.result.status, "opt-out");

  const reopened = makeLibrary(libraryRoot);
  assert.deepEqual(await reopened.list(), { entries: [], unreadable: [] });
  const snapshot = await readLibrarySearchSnapshot(reopened);
  assert.deepEqual(snapshot.candidates, []);
  assert.deepEqual(snapshot.unreadable, []);

  for (const query of ["chosen site belt", "release workflow"]) {
    const result = await searchBelts({
      needs: [query],
      local: async () => snapshot.candidates,
      publicBelts: async () => [],
    });
    assert.equal(result.next, "single-items");
    assert.deepEqual(result.matches, []);
  }
});
