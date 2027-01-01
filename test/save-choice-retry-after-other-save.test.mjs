import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { createRoundSaveDialog } from "../packages/picker/src/round-save-dialog.ts";
import {
  NAME_TAKEN_MESSAGE,
  SAVE_QUESTION_ACTION,
} from "../packages/picker/src/save-belt-screen.ts";

const NOW = new Date("2026-12-30T12:00:00.000Z");
const TIME = NOW.toISOString();
const SERVER_URL = "https://example.com/docs-mcp";

const docsCheck = {
  kind: "skill",
  name: "docs-check",
  repo: "github.com/example/docs-skills",
  path: "skills/docs-check",
  commit: "1".repeat(40),
};
const searchDocs = {
  kind: "tool",
  server: "docs-tools",
  url: SERVER_URL,
  tools: [{ name: "search_docs", fingerprint: `sha256:${"2".repeat(64)}` }],
};
const listPages = {
  kind: "tool",
  server: "docs-tools",
  url: SERVER_URL,
  tools: [{ name: "list_pages", fingerprint: `sha256:${"3".repeat(64)}` }],
};

const releaseCheck = {
  kind: "skill",
  name: "release-check",
  repo: "github.com/example/release-skills",
  path: "skills/release-check",
  commit: "4".repeat(40),
};
const apiAudit = {
  kind: "skill",
  name: "api-audit",
  repo: "github.com/example/release-skills",
  path: "skills/api-audit",
  commit: "5".repeat(40),
};
const readPage = {
  kind: "tool",
  server: "docs-tools",
  url: SERVER_URL,
  tools: [{ name: "read_page", fingerprint: `sha256:${"6".repeat(64)}` }],
};
const exportIndex = {
  kind: "tool",
  server: "docs-tools",
  url: SERVER_URL,
  tools: [{ name: "export_index", fingerprint: `sha256:${"7".repeat(64)}` }],
};

async function createTempLibrary(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "ct-save-retry-after-other-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const open = () =>
    openBeltLibrary({
      root,
      read: (text) => readBelt(text, "local"),
      now: () => new Date(NOW),
    });
  return { open };
}

function firstSaveQuestion() {
  return buildSaveQuestion({
    candidates: [
      { ref: { kind: "skill", id: "skill:docs-check" }, item: docsCheck },
      { ref: { kind: "tool", id: "tool:search-docs" }, item: searchDocs },
      { ref: { kind: "tool", id: "tool:list-pages" }, item: listPages },
    ],
    events: [
      {
        type: "use",
        item: { kind: "skill", id: "skill:docs-check" },
        time: TIME,
        round: 1,
      },
      {
        type: "use",
        item: { kind: "tool", id: "tool:search-docs" },
        time: TIME,
        round: 1,
      },
      {
        type: "load",
        item: { kind: "tool", id: "tool:list-pages" },
        cause: "user",
        time: TIME,
        round: 1,
      },
    ],
    job: "Check docs",
    takenNames: [],
  });
}

function secondSaveQuestion() {
  return buildSaveQuestion({
    candidates: [
      { ref: { kind: "skill", id: "skill:release-check" }, item: releaseCheck },
      { ref: { kind: "skill", id: "skill:api-audit" }, item: apiAudit },
      { ref: { kind: "tool", id: "tool:read-page" }, item: readPage },
      { ref: { kind: "tool", id: "tool:export-index" }, item: exportIndex },
    ],
    events: [
      {
        type: "use",
        item: { kind: "skill", id: "skill:release-check" },
        time: TIME,
        round: 1,
      },
      {
        type: "use",
        item: { kind: "skill", id: "skill:api-audit" },
        time: TIME,
        round: 1,
      },
      {
        type: "use",
        item: { kind: "tool", id: "tool:read-page" },
        time: TIME,
        round: 1,
      },
      {
        type: "load",
        item: { kind: "tool", id: "tool:export-index" },
        cause: "user",
        time: TIME,
        round: 1,
      },
    ],
    job: "Check docs",
    takenNames: [],
  });
}

function controls(nodes) {
  return nodes.flatMap((node) => {
    if (typeof node === "string") return [];
    if (node.tag === "input" || node.tag === "button") return [node];
    return controls(node.children);
  });
}

function formValues(view, choice, nameOverride, selectedOverride) {
  const fields = controls(view.body);
  const named = (field) => fields.filter(({ attrs }) => attrs.name === field);
  const [action] = named("action");
  assert.equal(action.attrs.value, SAVE_QUESTION_ACTION);
  const [nameInput] = named("name");
  const boxes = named("selected");
  const button = named("choice").find(({ attrs }) => attrs.value === choice);
  assert.ok(button, `Missing submit button for ${choice}`);
  assert.equal(button.tag, "button");
  assert.equal(button.attrs.type, "submit");
  return {
    action: [action.attrs.value],
    choice: [button.attrs.value],
    name: [nameOverride ?? nameInput.attrs.value],
    selected:
      selectedOverride ??
      boxes
        .filter(({ attrs }) => attrs.checked)
        .map(({ attrs }) => attrs.value),
  };
}

function checkedValues(view) {
  return controls(view.body)
    .filter(({ attrs }) => attrs.name === "selected" && attrs.checked)
    .map(({ attrs }) => attrs.value);
}

function fieldValue(view, name) {
  const input = controls(view.body).find(({ attrs }) => attrs.name === name);
  assert.ok(input, `Missing input for ${name}`);
  return input.attrs.value;
}

async function runWinningSave(library, question) {
  let putCalls = 0;
  let prompts = 0;
  const dialog = createRoundSaveDialog({
    library: {
      put(text, origin) {
        putCalls++;
        assert.equal(origin, "saved");
        return library.put(text, origin);
      },
    },
    prompt(view, displayedQuestion) {
      prompts++;
      assert.equal(displayedQuestion, question);
      assert.equal(fieldValue(view, "name"), "check-docs");
      assert.deepEqual(checkedValues(view), ["0", "1"]);
      return formValues(view, "save");
    },
  });
  const answer = await dialog.present(
    question,
    question.items.map(({ ref }) => ref),
  );
  await dialog.onAnswer(question, answer);
  assert.equal(prompts, 1);
  assert.equal(putCalls, 1);
  assert.deepEqual(answer, {
    choice: "save",
    name: "check-docs",
    selected: [question.items[0].ref, question.items[1].ref],
  });
}

function expectedWinnerItems() {
  return [docsCheck, searchDocs];
}

function assertWinnerRecord(entry) {
  assert.equal(entry.origin, "saved");
  assert.equal(entry.name, "check-docs");
  assert.equal(entry.version, "1.0.0");
  const parsed = readBelt(entry.text, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, "check-docs");
  assert.equal(parsed.belt.version, "1.0.0");
  assert.deepEqual(parsed.belt.items, expectedWinnerItems());
}

test("carries manually changed selection into retry with a different name after another save wins", async (t) => {
  const temp = await createTempLibrary(t);
  const firstLibrary = temp.open();
  const secondLibrary = temp.open();
  const firstQuestion = firstSaveQuestion();
  const secondQuestion = secondSaveQuestion();

  assert.equal(firstQuestion.suggestedName, "check-docs");
  assert.equal(secondQuestion.suggestedName, "check-docs");
  assert.deepEqual(
    firstQuestion.items.map(({ checked }) => checked),
    [true, true, false],
  );
  assert.deepEqual(
    secondQuestion.items.map(({ checked }) => checked),
    [true, true, true, false],
  );

  let secondPutCalls = 0;
  const seenHtml = [];
  const secondDialog = createRoundSaveDialog({
    library: {
      put(text, origin) {
        secondPutCalls++;
        assert.equal(origin, "saved");
        return secondLibrary.put(text, origin);
      },
    },
    async prompt(view, displayedQuestion) {
      assert.equal(displayedQuestion, secondQuestion);
      const html = renderPage(view);
      seenHtml.push(html);

      if (seenHtml.length === 1) {
        assert.equal(fieldValue(view, "name"), "check-docs");
        assert.deepEqual(checkedValues(view), ["0", "1", "2"]);
        // Exclude used skill release-check (0) and include unused tool export_index (3).
        const manualSelection = ["1", "2", "3"];
        const submission = formValues(view, "save", undefined, manualSelection);
        // The competing save wins the suggested name before this submission writes.
        await runWinningSave(firstLibrary, firstQuestion);
        return submission;
      }

      assert.match(html, new RegExp(NAME_TAKEN_MESSAGE));
      assert.equal(fieldValue(view, "name"), "check-docs");
      assert.deepEqual(checkedValues(view), ["1", "2", "3"]);
      assert.match(html, /Used in this session/);
      assert.match(html, /Unused in this session/);
      // Carry the preserved selection straight from the retry form under a new name.
      return formValues(view, "save", "release-audit-picked");
    },
  });

  const secondAnswer = await secondDialog.present(
    secondQuestion,
    secondQuestion.items.map(({ ref }) => ref),
  );
  await secondDialog.onAnswer(secondQuestion, secondAnswer);

  assert.equal(seenHtml.length, 2);
  assert.equal(secondPutCalls, 2);
  assert.deepEqual(secondAnswer, {
    choice: "save",
    name: "release-audit-picked",
    selected: [
      secondQuestion.items[1].ref,
      secondQuestion.items[2].ref,
      secondQuestion.items[3].ref,
    ],
  });

  // Reopen a fresh handle against the same temporary library and inspect both records.
  const reopened = temp.open();
  const listed = await reopened.list();
  assert.deepEqual(listed.unreadable, []);
  assert.equal(listed.entries.length, 2);

  const winner = listed.entries.find((entry) => entry.name === "check-docs");
  const retried = listed.entries.find(
    (entry) => entry.name === "release-audit-picked",
  );
  assert.ok(winner);
  assert.ok(retried);

  assertWinnerRecord(winner);
  assert.equal(retried.origin, "saved");
  assert.equal(retried.version, "1.0.0");
  const parsedRetry = readBelt(retried.text, "local");
  assert.equal(parsedRetry.ok, true);
  assert.equal(parsedRetry.belt.name, "release-audit-picked");
  assert.equal(parsedRetry.belt.version, "1.0.0");
  assert.deepEqual(parsedRetry.belt.items, [
    apiAudit,
    {
      kind: "tool",
      server: "docs-tools",
      url: SERVER_URL,
      tools: [readPage.tools[0], exportIndex.tools[0]],
    },
  ]);
});

for (const followUp of [
  {
    name: "cancellation",
    expectedChoice: "not-now",
    respond: () => undefined,
  },
  {
    name: "project opt-out",
    expectedChoice: "never-in-project",
    respond: (view) => formValues(view, "never-in-project"),
  },
]) {
  test(`${followUp.name} after name collision leaves the winning record unchanged`, async (t) => {
    const temp = await createTempLibrary(t);
    const firstLibrary = temp.open();
    const secondLibrary = temp.open();
    const firstQuestion = firstSaveQuestion();
    const secondQuestion = secondSaveQuestion();

    let secondPutCalls = 0;
    let prompts = 0;
    let winnerBeforeText;
    const secondDialog = createRoundSaveDialog({
      library: {
        put(text, origin) {
          secondPutCalls++;
          assert.equal(origin, "saved");
          return secondLibrary.put(text, origin);
        },
      },
      async prompt(view, displayedQuestion) {
        prompts++;
        assert.equal(displayedQuestion, secondQuestion);
        if (prompts === 1) {
          const submission = formValues(view, "save", undefined, [
            "1",
            "2",
            "3",
          ]);
          await runWinningSave(firstLibrary, firstQuestion);
          const before = await temp.open().list();
          assert.equal(before.entries.length, 1);
          winnerBeforeText = before.entries[0].text;
          return submission;
        }
        assert.match(renderPage(view), new RegExp(NAME_TAKEN_MESSAGE));
        assert.equal(fieldValue(view, "name"), "check-docs");
        assert.deepEqual(checkedValues(view), ["1", "2", "3"]);
        return followUp.respond(view);
      },
    });

    const answer = await secondDialog.present(
      secondQuestion,
      secondQuestion.items.map(({ ref }) => ref),
    );
    assert.deepEqual(answer, { choice: followUp.expectedChoice });
    await secondDialog.onAnswer(secondQuestion, answer);

    assert.equal(prompts, 2);
    assert.equal(secondPutCalls, 1);

    const reopened = temp.open();
    const listed = await reopened.list();
    assert.deepEqual(listed.unreadable, []);
    assert.equal(listed.entries.length, 1);
    assert.equal(listed.entries[0].text, winnerBeforeText);
    assertWinnerRecord(listed.entries[0]);
  });
}
