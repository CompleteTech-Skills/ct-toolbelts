import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { SAVE_QUESTION_ACTION } from "../packages/picker/src/save-belt-screen.ts";
import {
  PREVIEW_USED_CHOICE,
  RESTORE_USED_CHOICE,
  submitSaveQuestionWithRestoreUsed,
} from "../packages/picker/src/save-question-restore-used.ts";

const TIME = "2026-12-30T10:00:00.000Z";
const SERVER_URL = "https://example.com/docs-mcp";
const skill = {
  kind: "skill",
  name: "docs-review",
  repo: "github.com/example/skills",
  path: "skills/docs-review",
  commit: "a".repeat(40),
};
const usedTool = {
  kind: "tool",
  server: "docs-tools",
  url: SERVER_URL,
  tools: [{ name: "search_docs", fingerprint: `sha256:${"1".repeat(64)}` }],
};
const unusedTool = {
  kind: "tool",
  server: "docs-tools",
  url: SERVER_URL,
  tools: [{ name: "read_section", fingerprint: `sha256:${"2".repeat(64)}` }],
};

function question() {
  const candidates = [
    { ref: { kind: "skill", id: "skill:docs-review" }, item: skill },
    { ref: { kind: "tool", id: "tool:search-docs" }, item: usedTool },
    { ref: { kind: "tool", id: "tool:read-section" }, item: unusedTool },
  ];
  return buildSaveQuestion({
    candidates,
    events: candidates.slice(0, 2).map(({ ref }) => ({
      type: "use",
      item: ref,
      time: TIME,
      round: 1,
    })),
    job: "Docs review",
    takenNames: [],
  });
}

function values(choice, name, selected) {
  return {
    action: [SAVE_QUESTION_ACTION],
    choice: [choice],
    name: [name],
    selected: selected.map(String),
  };
}

function fakeLibrary() {
  let writes = 0;
  let storedText;
  return {
    async put(text, origin) {
      writes++;
      assert.equal(origin, "saved");
      const parsed = readBelt(text, "local");
      assert.equal(parsed.ok, true);
      if (parsed.belt.name === "taken-belt") return { status: "exists" };
      storedText = text;
      return {
        status: "stored",
        entry: {
          id: "saved-docs-review",
          origin,
          storedAt: TIME,
          name: parsed.belt.name,
          version: parsed.belt.version,
          text,
        },
      };
    },
    get writes() {
      return writes;
    },
    get storedText() {
      return storedText;
    },
  };
}

test("name collision keeps a mixed selection editable through preview and restore", async () => {
  const q = question();
  const originalRefs = q.items
    .filter((item) => item.checked)
    .map((item) => item.ref);
  assert.deepEqual(originalRefs, [q.items[0].ref, q.items[1].ref]);
  const library = fakeLibrary();

  const collision = await submitSaveQuestionWithRestoreUsed(
    q,
    values("save", "taken-belt", [0, 2]),
    library.put,
  );
  assert.equal(collision.result?.status, "name-taken");
  assert.equal(library.writes, 1);
  assert.match(renderPage(collision.view), /already taken/);
  assert.match(renderPage(collision.view), /name="selected" value="0" checked/);
  assert.match(renderPage(collision.view), /name="selected" value="2" checked/);

  const preview = await submitSaveQuestionWithRestoreUsed(
    q,
    values(PREVIEW_USED_CHOICE, "taken-belt", [0, 2]),
    library.put,
  );
  assert.equal(preview.action, "previewed");
  assert.equal(preview.result, null);
  assert.equal(library.writes, 1);
  assert.deepEqual(preview.summary.currentSelectedRefs, [
    q.items[0].ref,
    q.items[2].ref,
  ]);
  assert.match(
    renderPage(preview.view),
    /Preview updated\. Nothing was saved\./,
  );

  const restored = await submitSaveQuestionWithRestoreUsed(
    q,
    values(RESTORE_USED_CHOICE, "taken-belt", [0, 2]),
    library.put,
  );
  assert.equal(restored.action, "restored");
  assert.equal(restored.result, null);
  assert.equal(library.writes, 1);
  assert.deepEqual(restored.summary.currentSelectedRefs, originalRefs);
  assert.match(renderPage(restored.view), /name="selected" value="0" checked/);
  assert.match(renderPage(restored.view), /name="selected" value="1" checked/);
  assert.doesNotMatch(
    renderPage(restored.view),
    /name="selected" value="2" checked/,
  );

  const saved = await submitSaveQuestionWithRestoreUsed(
    q,
    values("save", "available-belt", [0, 1]),
    library.put,
  );
  assert.equal(saved.result?.status, "saved");
  assert.equal(library.writes, 2);
  const parsed = readBelt(library.storedText, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, "available-belt");
  assert.deepEqual(parsed.belt.items, [
    skill,
    {
      kind: "tool",
      server: "docs-tools",
      url: SERVER_URL,
      tools: [usedTool.tools[0]],
    },
  ]);
});

test("not now after a name collision does not retry the write", async () => {
  const q = question();
  const library = fakeLibrary();
  const collision = await submitSaveQuestionWithRestoreUsed(
    q,
    values("save", "taken-belt", [0, 1]),
    library.put,
  );
  assert.equal(collision.result?.status, "name-taken");
  assert.equal(library.writes, 1);

  const declined = await submitSaveQuestionWithRestoreUsed(
    q,
    values("not-now", "taken-belt", [0, 1]),
    library.put,
  );
  assert.equal(declined.result?.status, "not-saved");
  assert.equal(library.writes, 1);
});
