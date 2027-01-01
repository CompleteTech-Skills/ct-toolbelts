import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  SAVE_QUESTION_ACTION,
  saveQuestionAnswer,
  saveQuestionView,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";

const TIME = "2026-12-30T10:00:00.000Z";
const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;

const skillUsed = {
  kind: "skill",
  name: "site-check",
  repo: "github.com/example/skills",
  path: "skills/site-check",
  commit: COMMIT_A,
};

const skillUnused = {
  kind: "skill",
  name: "image-audit",
  repo: "github.com/example/skills",
  path: "skills/image-audit",
  commit: COMMIT_B,
};

const toolLinks = {
  kind: "tool",
  server: "site-tools",
  package: "npm:@example/site-tools@1.2.3",
  tools: [{ name: "check_links", fingerprint: FP_1 }],
};

function makeQuestion() {
  return buildSaveQuestion({
    candidates: [
      { ref: { kind: "skill", id: "skill:site-check" }, item: skillUsed },
      { ref: { kind: "skill", id: "skill:image-audit" }, item: skillUnused },
      { ref: { kind: "tool", id: "tool:check_links" }, item: toolLinks },
    ],
    events: [
      {
        type: "load",
        item: { kind: "skill", id: "skill:site-check" },
        cause: "user",
        time: TIME,
        round: 1,
      },
      {
        type: "use",
        item: { kind: "skill", id: "skill:site-check" },
        time: TIME,
        round: 1,
      },
      {
        type: "load",
        item: { kind: "skill", id: "skill:image-audit" },
        cause: "user",
        time: TIME,
        round: 1,
      },
      {
        type: "load",
        item: { kind: "tool", id: "tool:check_links" },
        cause: "user",
        time: TIME,
        round: 1,
      },
    ],
    job: "Docs search",
    takenNames: [],
  });
}

function createRecordingLibrary() {
  const calls = [];
  const entries = [];
  return {
    calls,
    entries,
    async put(text, origin) {
      calls.push({ text, origin });
      const parsed = readBelt(text, "local");
      if (!parsed.ok) {
        return { status: "invalid", problems: parsed.problems };
      }
      const entry = {
        id: String(entries.length + 1).padStart(64, "0"),
        origin,
        storedAt: TIME,
        name: parsed.belt.name,
        version: parsed.belt.version,
        text,
      };
      entries.push(entry);
      return { status: "stored", entry };
    },
  };
}

test("rendered form keeps used-item defaults and saveQuestionAnswer keeps its mapping behavior", () => {
  const q = makeQuestion();
  const html = renderPage(saveQuestionView(q));
  assert.match(html, /name="name" value="docs-search"/);
  assert.match(html, /name="selected" value="0" checked/);
  assert.doesNotMatch(html, /name="selected" value="1" checked/);
  assert.doesNotMatch(html, /name="selected" value="2" checked/);

  // saveQuestionAnswer must continue dropping unrecognized indexes while keeping valid ones.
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

test("mixed valid and invalid selected indexes reject the save, preserve state, and recover on resubmit", async () => {
  const q = makeQuestion();
  const library = createRecordingLibrary();

  const cases = [
    ["0", "9"],
    ["2", "not-an-index", "9"],
    ["1", "-1"],
    ["0", "01"],
    ["2", ""],
    ["0", "1.5"],
    ["1", " 2 "],
  ];

  for (const selected of cases) {
    const submitted = await submitSaveQuestion(
      q,
      {
        action: [SAVE_QUESTION_ACTION],
        choice: ["save"],
        name: ["my-recovered-belt"],
        selected,
      },
      (text, origin) => library.put(text, origin),
    );
    assert.equal(submitted.result.status, "invalid");
    assert.equal(library.calls.length, 0);
    assert.equal(library.entries.length, 0);

    const problemText = submitted.result.problems.join(" ");
    assert.match(problemText, /nothing was saved/i);
    assert.match(problemText, /invalid|unavailable|could not be matched/i);

    const html = renderPage(submitted.view);
    assert.match(html, /name="name" value="my-recovered-belt"/);
    assert.match(html, /nothing was saved/i);

    // Valid choices from the submitted form remain checked; others stay unchecked.
    for (let i = 0; i < q.items.length; i++) {
      const pattern = new RegExp(`name="selected" value="${i}" checked`);
      if (selected.includes(String(i))) {
        assert.match(html, pattern);
      } else {
        assert.doesNotMatch(html, pattern);
      }
    }
  }

  // Corrected resubmission writes exactly the intended items once.
  const corrected = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["my-recovered-belt"],
      selected: ["1", "2"],
    },
    (text, origin) => library.put(text, origin),
  );
  assert.equal(corrected.result.status, "saved");
  assert.equal(library.calls.length, 1);
  assert.equal(library.calls[0].origin, "saved");
  assert.equal(library.entries.length, 1);
  assert.equal(library.entries[0].name, "my-recovered-belt");

  const parsed = readBelt(library.entries[0].text, "local");
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.belt.items, [skillUnused, toolLinks]);
});

test("only invalid selected indexes reject the save without writing and leave nothing checked", async () => {
  const q = makeQuestion();
  const library = createRecordingLibrary();

  for (const selected of [["9"], ["not-an-index"], ["-1"], ["01"], [""]]) {
    const submitted = await submitSaveQuestion(
      q,
      {
        action: [SAVE_QUESTION_ACTION],
        choice: ["save"],
        name: ["docs-bundle"],
        selected,
      },
      (text, origin) => library.put(text, origin),
    );
    assert.equal(submitted.result.status, "invalid");
    assert.equal(library.calls.length, 0);
    assert.match(submitted.result.problems.join(" "), /nothing was saved/i);

    const html = renderPage(submitted.view);
    assert.match(html, /name="name" value="docs-bundle"/);
    assert.doesNotMatch(html, /type="checkbox"[^>]*checked/);
  }
});

test("explicit empty selection preserves existing message and writes nothing", async () => {
  const q = makeQuestion();
  const library = createRecordingLibrary();

  for (const values of [
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["empty-belt"],
    },
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["empty-belt"],
      selected: [],
    },
  ]) {
    const submitted = await submitSaveQuestion(q, values, (text, origin) =>
      library.put(text, origin),
    );
    assert.equal(submitted.result.status, "invalid");
    assert.deepEqual(submitted.result.problems, [
      "Select at least one item to save.",
    ]);
    assert.equal(library.calls.length, 0);

    const html = renderPage(submitted.view);
    assert.match(html, /name="name" value="empty-belt"/);
    assert.doesNotMatch(html, /type="checkbox"[^>]*checked/);
    assert.match(html, /Select at least one item to save\./);
  }
});

test("multiple names combined with invalid selected indexes reports both problems without writing", async () => {
  const q = makeQuestion();
  const library = createRecordingLibrary();

  const submitted = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["one", "two"],
      selected: ["1", "99"],
    },
    (text, origin) => library.put(text, origin),
  );
  assert.equal(submitted.result.status, "invalid");
  assert.equal(library.calls.length, 0);
  const text = submitted.result.problems.join(" ");
  assert.match(text, /one belt name/i);
  assert.match(text, /nothing was saved/i);

  const html = renderPage(submitted.view);
  assert.match(html, /name="name" value="" maxlength="64" required/);
  assert.match(html, /name="selected" value="1" checked/);
  assert.doesNotMatch(html, /name="selected" value="0" checked/);
});

test("not-now and project opt-out succeed without selected rows and even with malformed indexes", async () => {
  const q = makeQuestion();
  const library = createRecordingLibrary();

  for (const [choice, expected] of [
    ["not-now", "not-saved"],
    ["never-in-project", "opt-out"],
  ]) {
    for (const selected of [undefined, [], ["9", "bad"]]) {
      const submitted = await submitSaveQuestion(
        q,
        {
          action: [SAVE_QUESTION_ACTION],
          choice: [choice],
          name: [q.suggestedName],
          ...(selected === undefined ? {} : { selected }),
        },
        (text, origin) => library.put(text, origin),
      );
      assert.equal(submitted.result.status, expected);
    }
  }
  assert.equal(library.calls.length, 0);
});
