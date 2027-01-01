import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import {
  SAVE_QUESTION_ACTION,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const time = "2026-12-30T10:00:00.000Z";
const candidates = [
  {
    ref: { kind: "skill", id: "skill:one" },
    item: {
      kind: "skill",
      name: "one",
      repo: "github.com/example/skills",
      path: "skills/one",
      commit: "a".repeat(40),
    },
  },
  {
    ref: { kind: "skill", id: "skill:two" },
    item: {
      kind: "skill",
      name: "two",
      repo: "github.com/example/skills",
      path: "skills/two",
      commit: "b".repeat(40),
    },
  },
  {
    ref: { kind: "tool", id: "tool:docs" },
    item: {
      kind: "tool",
      server: "docs-tools",
      package: "npm:@example/docs-tools@1.0.0",
      tools: [{ name: "search_docs", fingerprint: `sha256:${"1".repeat(64)}` }],
    },
  },
];

function question() {
  return buildSaveQuestion({
    candidates,
    events: [
      {
        type: "use",
        item: { kind: "skill", id: "skill:one" },
        time,
        round: 1,
      },
    ],
    job: "Docs search",
    takenNames: [],
  });
}

function submittedForm(name = "first-draft", selected = ["1", "2"]) {
  return {
    action: [SAVE_QUESTION_ACTION],
    choice: ["save"],
    name: [name],
    selected,
  };
}

function checkedIndexes(html) {
  return [...html.matchAll(/name="selected" value="(\d+)" checked/g)].map(
    (match) => match[1],
  );
}

for (const failure of ["conflict", "validation", "rejected write"]) {
  test(`failed ${failure} redisplays the submitted form snapshot and retry saves it`, async () => {
    const q = question();
    const values = submittedForm();
    let beginWrite;
    const started = new Promise((resolve) => {
      beginWrite = resolve;
    });
    let finishWrite;
    const pendingWrite = new Promise((resolve) => {
      finishWrite = resolve;
    });
    let firstText;
    let savedText;
    let writes = 0;
    const put = async (text) => {
      writes++;
      if (writes === 1) {
        firstText = text;
        beginWrite();
        await pendingWrite;
        if (failure === "conflict") return { status: "exists" };
        if (failure === "validation") {
          return { status: "invalid", problems: ["Draft rejected."] };
        }
        throw new Error("write failed");
      }
      savedText = text;
      return {
        status: "stored",
        entry: {
          id: "c".repeat(64),
          origin: "saved",
          storedAt: time,
          name: "first-draft",
          version: "1.0.0",
          text,
        },
      };
    };

    const pending = submitSaveQuestion(q, values, put);
    await started;
    values.name[0] = "changed-draft";
    values.choice[0] = "not-now";
    values.selected.splice(0, values.selected.length, "0");
    finishWrite();
    const failed = await pending;

    const html = renderPage(failed.view);
    assert.match(firstText, /"name": "first-draft"/);
    assert.match(html, /name="name" value="first-draft"/);
    assert.deepEqual(checkedIndexes(html), ["1", "2"]);
    assert.match(html, /Used in this session/);
    assert.match(html, /Unused in this session/);
    assert.match(
      html,
      failure === "conflict"
        ? /already taken/
        : failure === "validation"
          ? /Draft rejected\./
          : /writing to the library failed/,
    );

    const retry = submittedForm("first-draft", checkedIndexes(html));
    const saved = await submitSaveQuestion(q, retry, put);
    assert.equal(saved.result.status, "saved");
    assert.equal(writes, 2);
    const parsed = readBelt(savedText, "local");
    assert.equal(parsed.ok, true);
    assert.equal(parsed.belt.name, "first-draft");
    assert.deepEqual(
      parsed.belt.items.map((item) =>
        item.kind === "skill" ? item.path : item.server,
      ),
      ["skills/two", "docs-tools"],
    );
  });
}

test("an explicitly empty selection remains empty after a failed write", async () => {
  const failed = await submitSaveQuestion(
    question(),
    submittedForm("empty-draft", []),
    async () => ({ status: "exists" }),
  );
  const html = renderPage(failed.view);
  assert.deepEqual(checkedIndexes(html), []);
  assert.match(html, /value="empty-draft"/);
  assert.match(html, /Select at least one item to save\./);
});

test("a retry keeps checkbox indexes bound to the submitted rows after a reorder", async () => {
  const q = question();
  let release;
  const pendingWrite = new Promise((resolve) => (release = resolve));
  let started;
  const waiting = new Promise((resolve) => (started = resolve));
  const pending = submitSaveQuestion(
    q,
    submittedForm("first-draft", ["0"]),
    async () => {
      started();
      await pendingWrite;
      return { status: "exists" };
    },
  );
  await waiting;
  q.items = [q.items[1], q.items[2], q.items[0]];
  release();
  const failed = await pending;
  const html = renderPage(failed.view);
  assert.deepEqual(checkedIndexes(html), ["0"]);
  assert.match(html, /one/);
  assert.doesNotMatch(html, /value="0" checked[^>]*>two/);
});

test("non-saving choices do not write", async () => {
  let writes = 0;
  for (const choice of ["not-now", "never-in-project"]) {
    const values = submittedForm();
    values.choice[0] = choice;
    const result = await submitSaveQuestion(question(), values, async () => {
      writes++;
      throw new Error("unexpected write");
    });
    assert.notEqual(result.result.status, "invalid");
  }
  assert.equal(writes, 0);
});
