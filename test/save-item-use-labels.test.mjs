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

const FIXED_TIME = "2026-12-30T10:00:00.000Z";

const usedSkill = {
  kind: "skill",
  name: "shared-helper",
  repo: "github.com/example/skills",
  path: "skills/shared-used",
  commit: "a".repeat(40),
};

const unusedSkill = {
  kind: "skill",
  name: "shared-helper",
  repo: "github.com/example/skills",
  path: "skills/shared-unused",
  commit: "b".repeat(40),
};

const unusedTool = {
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

function makeQuestion() {
  return buildSaveQuestion({
    candidates: [
      { ref: { kind: "skill", id: "skill:used" }, item: usedSkill },
      { ref: { kind: "skill", id: "skill:unused" }, item: unusedSkill },
      { ref: { kind: "tool", id: "tool:docs" }, item: unusedTool },
    ],
    events: [
      {
        type: "load",
        item: { kind: "skill", id: "skill:used" },
        cause: "user",
        time: FIXED_TIME,
        round: 1,
      },
      {
        type: "use",
        item: { kind: "skill", id: "skill:used" },
        time: FIXED_TIME,
        round: 1,
      },
      {
        type: "load",
        item: { kind: "skill", id: "skill:unused" },
        cause: "automatic",
        time: FIXED_TIME,
        round: 1,
      },
      {
        type: "load",
        item: { kind: "tool", id: "tool:docs" },
        cause: "user",
        time: FIXED_TIME,
        round: 1,
      },
    ],
    job: "Docs check",
    takenNames: [],
  });
}

function createRecordingWriter(behavior = "store") {
  const calls = [];
  async function put(text, origin) {
    calls.push({ text, origin });
    if (behavior === "exists") {
      return { status: "exists" };
    }
    const parsed = readBelt(text, "local");
    if (!parsed.ok) {
      return { status: "invalid", problems: parsed.problems };
    }
    return {
      status: "stored",
      entry: {
        id: "c".repeat(64),
        origin,
        storedAt: FIXED_TIME,
        name: parsed.belt.name,
        version: parsed.belt.version,
        text,
      },
    };
  }
  return { calls, put };
}

function parseCheckboxControls(html) {
  const controls = [];
  const labelPattern =
    /<label>(<input\b[^>]*type="checkbox"[^>]*>)([\s\S]*?)<\/label>/g;
  for (const match of html.matchAll(labelPattern)) {
    const input = match[1];
    const labelText = match[2].replace(/<[^>]+>/g, "").trim();
    const valueMatch = input.match(/\bvalue="([^"]+)"/);
    const describedByMatch = input.match(/\baria-describedby="([^"]+)"/);
    assert.ok(valueMatch, `Expected checkbox value attribute in ${input}`);
    assert.ok(
      describedByMatch,
      `Expected aria-describedby attribute on checkbox ${input}`,
    );
    const describedById = describedByMatch[1];
    const escapedId = describedById.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const descMatch = html.match(new RegExp(`id="${escapedId}"[^>]*>([^<]+)<`));
    assert.ok(
      descMatch,
      `Expected element with id="${describedById}" describing checkbox ${valueMatch[1]}`,
    );
    controls.push({
      value: valueMatch[1],
      checked: /\bchecked\b/.test(input),
      labelText,
      describedById,
      description: descMatch[1].trim(),
    });
  }
  return controls;
}

test("initial view links each checkbox to its original used or unused status", () => {
  const q = makeQuestion();
  const html = renderPage(saveQuestionView(q));
  const controls = parseCheckboxControls(html);

  assert.equal(controls.length, 3);
  assert.deepEqual(
    controls.map((c) => c.value),
    ["0", "1", "2"],
  );

  // Distinct accessible labels even when candidate labels match.
  assert.equal(
    controls[0].labelText,
    "shared-helper — github.com/example/skills/skills/shared-used (skill: skill:used)",
  );
  assert.equal(
    controls[1].labelText,
    "shared-helper — github.com/example/skills/skills/shared-unused (skill: skill:unused)",
  );
  assert.equal(
    controls[2].labelText,
    "docs-server/search_docs (tool: tool:docs)",
  );

  // Each checkbox points to its own unique description element.
  assert.equal(new Set(controls.map((c) => c.describedById)).size, 3);

  // Initial checked state and original session-use status match question defaults.
  assert.equal(controls[0].checked, true);
  assert.match(controls[0].description, /\bused\b/i);
  assert.doesNotMatch(controls[0].description, /\bunused\b/i);

  assert.equal(controls[1].checked, false);
  assert.match(controls[1].description, /\bunused\b/i);

  assert.equal(controls[2].checked, false);
  assert.match(controls[2].description, /\bunused\b/i);
});

test("original used and unused labels stay tied to prepared defaults when selection is edited", () => {
  const q = makeQuestion();
  // Deselect the originally used item (0), deliberately select both unused items (1, 2).
  const html = renderPage(
    saveQuestionView(q, {
      name: "edited-bundle",
      selected: [q.items[1].ref, q.items[2].ref],
    }),
  );
  const controls = parseCheckboxControls(html);

  assert.equal(controls.length, 3);
  assert.equal(controls[0].checked, false);
  assert.match(controls[0].description, /\bused\b/i);
  assert.doesNotMatch(controls[0].description, /\bunused\b/i);

  assert.equal(controls[1].checked, true);
  assert.match(controls[1].description, /\bunused\b/i);

  assert.equal(controls[2].checked, true);
  assert.match(controls[2].description, /\bunused\b/i);
});

test("validation problems and name conflicts keep manual edits and original history labels intact", async () => {
  const q = makeQuestion();
  const writerInvalid = createRecordingWriter();

  const invalid = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["bad name"],
      selected: ["1"],
    },
    writerInvalid.put,
  );
  assert.equal(invalid.result.status, "invalid");
  assert.equal(writerInvalid.calls.length, 0);

  const invalidHtml = renderPage(invalid.view);
  assert.match(invalidHtml, /value="bad name"/);
  const invalidControls = parseCheckboxControls(invalidHtml);
  assert.equal(invalidControls[0].checked, false);
  assert.match(invalidControls[0].description, /\bused\b/i);
  assert.doesNotMatch(invalidControls[0].description, /\bunused\b/i);
  assert.equal(invalidControls[1].checked, true);
  assert.match(invalidControls[1].description, /\bunused\b/i);
  assert.equal(invalidControls[2].checked, false);
  assert.match(invalidControls[2].description, /\bunused\b/i);

  const empty = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["empty-bundle"],
      selected: [],
    },
    writerInvalid.put,
  );
  assert.equal(empty.result.status, "invalid");
  assert.equal(writerInvalid.calls.length, 0);

  const emptyControls = parseCheckboxControls(renderPage(empty.view));
  assert.equal(emptyControls[0].checked, false);
  assert.match(emptyControls[0].description, /\bused\b/i);
  assert.doesNotMatch(emptyControls[0].description, /\bunused\b/i);
  assert.equal(emptyControls[1].checked, false);
  assert.match(emptyControls[1].description, /\bunused\b/i);
  assert.equal(emptyControls[2].checked, false);
  assert.match(emptyControls[2].description, /\bunused\b/i);

  const writerConflict = createRecordingWriter("exists");
  const conflict = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["taken-bundle"],
      selected: ["1", "2"],
    },
    writerConflict.put,
  );
  assert.equal(conflict.result.status, "name-taken");
  assert.equal(writerConflict.calls.length, 1);

  const conflictHtml = renderPage(conflict.view);
  assert.match(conflictHtml, /value="taken-bundle"/);
  const conflictControls = parseCheckboxControls(conflictHtml);
  assert.equal(conflictControls[0].checked, false);
  assert.match(conflictControls[0].description, /\bused\b/i);
  assert.doesNotMatch(conflictControls[0].description, /\bunused\b/i);
  assert.equal(conflictControls[1].checked, true);
  assert.match(conflictControls[1].description, /\bunused\b/i);
  assert.equal(conflictControls[2].checked, true);
  assert.match(conflictControls[2].description, /\bunused\b/i);
});

test("saving follows only the edited selection for identically labelled items", async () => {
  const q = makeQuestion();
  const writer = createRecordingWriter();

  // Select the unused identically labelled skill (index 1) and leave the used one (index 0) unchecked.
  const submitted = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["chosen-unused"],
      selected: ["1"],
    },
    writer.put,
  );

  assert.equal(submitted.result.status, "saved");
  assert.equal(writer.calls.length, 1);
  assert.equal(writer.calls[0].origin, "saved");

  const parsed = readBelt(writer.calls[0].text, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, "chosen-unused");
  assert.equal(parsed.belt.items.length, 1);
  assert.deepEqual(parsed.belt.items[0], unusedSkill);
});

test("non-save choices never call the writer even when unused items are selected", async () => {
  const q = makeQuestion();
  const writer = createRecordingWriter();

  for (const [choice, expected] of [
    ["not-now", "not-saved"],
    ["never-in-project", "opt-out"],
  ]) {
    const submitted = await submitSaveQuestion(
      q,
      {
        action: [SAVE_QUESTION_ACTION],
        choice: [choice],
        name: ["should-not-save"],
        selected: ["1", "2"],
      },
      writer.put,
    );
    assert.equal(submitted.result.status, expected);
  }
  assert.equal(writer.calls.length, 0);
});
