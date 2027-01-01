import assert from "node:assert/strict";
import test from "node:test";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { createPiSaveQuestionKeyboard } from "../packages/adapters/pi/src/pi-save-question-keyboard.ts";

const time = "2026-12-30T10:00:00.000Z";
const skill = {
  kind: "skill",
  name: "shared-name",
  repo: "github.com/example/skills",
  path: "skills/shared",
  commit: "a".repeat(40),
};
const tool = {
  kind: "tool",
  server: "shared-name",
  package: "npm:@example/shared-name@1.0.0",
  tools: [{ name: "run", fingerprint: `sha256:${"1".repeat(64)}` }],
};

function question() {
  return buildSaveQuestion({
    candidates: [
      { ref: { kind: "skill", id: "skill:shared" }, item: skill },
      { ref: { kind: "tool", id: "tool:shared" }, item: tool },
      {
        ref: { kind: "skill", id: "skill:duplicate" },
        item: { ...skill, path: "skills/duplicate", commit: "b".repeat(40) },
      },
    ],
    events: [
      {
        type: "use",
        item: { kind: "skill", id: "skill:shared" },
        time,
        round: 1,
      },
    ],
    job: "docs search",
    takenNames: [],
  });
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("stable rows distinguish duplicate labels and same-named skill and tool; key sequence saves toggled selection", async () => {
  const q = question();
  const writes = [];
  const outcomes = [];
  const keyboard = createPiSaveQuestionKeyboard(
    q,
    async (text, origin) => {
      writes.push({ text, origin });
      return { status: "stored", entry: { id: "saved-id" } };
    },
    (outcome) => outcomes.push(outcome),
  );

  const rows = keyboard.view().rows;
  assert.equal(new Set(rows.map((row) => row.id)).size, 3);
  assert.deepEqual(
    rows.map((row) => row.selected),
    [true, false, false],
  );
  assert.notEqual(rows[0].text, rows[2].text);
  assert.match(rows[0].text, /skills\/shared/);
  assert.match(rows[2].text, /skills\/duplicate/);
  assert.notEqual(rows[0].text, rows[1].text);
  assert.notEqual(rows[0].id, rows[1].id);

  // Replace the suggested name, then toggle the tool and save.
  for (const _ of q.suggestedName) keyboard.handleInput("\x7f");
  keyboard.handleInput("custom-belt");
  keyboard.handleInput("\r");
  keyboard.handleInput("\t");
  keyboard.handleInput("\x1b[B");
  keyboard.handleInput(" ");
  keyboard.handleInput("\t");
  keyboard.handleInput("\r");
  await tick();

  assert.equal(writes.length, 1);
  assert.equal(writes[0].origin, "saved");
  assert.match(writes[0].text, /"name": "custom-belt"/);
  assert.deepEqual(outcomes, [
    { type: "result", result: { status: "saved", id: "saved-id" } },
  ]);
});

test("not now and never in project are different answers and do not write", async () => {
  for (const [actionId, actionIndex, expected] of [
    ["not-now", 1, { status: "not-saved" }],
    ["never-in-project", 2, { status: "opt-out" }],
  ]) {
    const outcomes = [];
    let writes = 0;
    const keyboard = createPiSaveQuestionKeyboard(
      question(),
      async () => {
        writes++;
        return { status: "stored", entry: { id: "unexpected" } };
      },
      (outcome) => outcomes.push(outcome),
    );
    keyboard.handleInput("\t");
    keyboard.handleInput("\t");
    for (let i = 0; i < actionIndex; i++) keyboard.handleInput("\x1b[B");
    keyboard.handleInput("\r");
    await tick();
    assert.deepEqual(outcomes, [{ type: "result", result: expected }]);
    assert.equal(writes, 0);
  }
});

test("save uses the edited query after tabbing away without pressing Enter", async () => {
  const q = question();
  const writes = [];
  const keyboard = createPiSaveQuestionKeyboard(
    q,
    async (text) => {
      writes.push(text);
      return { status: "stored", entry: { id: "tab-save-id" } };
    },
    () => {},
  );

  for (const _ of q.suggestedName) keyboard.handleInput("\x7f");
  keyboard.handleInput("edited-name");
  keyboard.handleInput("\t");
  keyboard.handleInput("\t");
  keyboard.handleInput("\r");
  await tick();

  assert.equal(writes.length, 1);
  assert.match(writes[0], /"name": "edited-name"/);
});

test("invalid save redisplays edited name, selected rows and validation error, then corrected retry saves", async () => {
  const outcomes = [];
  let writes = 0;
  const keyboard = createPiSaveQuestionKeyboard(
    question(),
    async (_text, origin) => {
      writes++;
      assert.equal(origin, "saved");
      return { status: "stored", entry: { id: "retry-id" } };
    },
    (outcome) => outcomes.push(outcome),
  );

  for (const _ of question().suggestedName) keyboard.handleInput("\x7f");
  keyboard.handleInput("bad name");
  keyboard.handleInput("\r");
  keyboard.handleInput("\t");
  keyboard.handleInput("\x1b[B");
  keyboard.handleInput(" ");
  keyboard.handleInput("\t");
  keyboard.handleInput("\r");
  await tick();

  assert.equal(writes, 0);
  assert.match(keyboard.view().query, /bad name/);
  assert.deepEqual(
    keyboard.view().rows.map((row) => row.selected),
    [true, true, false],
  );
  assert.match(keyboard.view().notices.join(" "), /Invalid belt name/);

  keyboard.handleInput("\x1b[Z");
  keyboard.handleInput("\x1b[Z");
  for (const _ of "bad name") keyboard.handleInput("\x7f");
  keyboard.handleInput("good-name");
  keyboard.handleInput("\r");
  keyboard.handleInput("\t");
  keyboard.handleInput("\t");
  keyboard.handleInput("\r");
  await tick();
  assert.equal(writes, 1);
  assert.deepEqual(outcomes.at(-1), {
    type: "result",
    result: { status: "saved", id: "retry-id" },
  });
});

test("close cancels without answering or writing", () => {
  const outcomes = [];
  let writes = 0;
  const keyboard = createPiSaveQuestionKeyboard(
    question(),
    async () => {
      writes++;
      return { status: "stored", entry: { id: "unexpected" } };
    },
    (outcome) => outcomes.push(outcome),
  );
  keyboard.handleInput("\x1b");
  assert.deepEqual(outcomes, [{ type: "close" }]);
  assert.equal(writes, 0);
});

test("Escape during a pending save does not emit a cancellation outcome", async () => {
  const outcomes = [];
  let resolvePut;
  const keyboard = createPiSaveQuestionKeyboard(
    question(),
    () =>
      new Promise((resolve) => {
        resolvePut = resolve;
      }),
    (outcome) => outcomes.push(outcome),
  );

  keyboard.handleInput("\t");
  keyboard.handleInput("\t");
  keyboard.handleInput("\r");
  keyboard.handleInput("\x1b");
  assert.deepEqual(outcomes, []);

  resolvePut({ status: "stored", entry: { id: "pending-save-id" } });
  await tick();
  assert.deepEqual(outcomes, [
    { type: "result", result: { status: "saved", id: "pending-save-id" } },
  ]);
});
