import assert from "node:assert/strict";
import test from "node:test";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { createSaveQuestionDoubleSubmitController } from "../packages/picker/src/save-question-double-submit.ts";
import { SAVE_QUESTION_ACTION } from "../packages/picker/src/save-belt-screen.ts";

const skill = {
  kind: "skill",
  name: "site-check",
  repo: "github.com/example/skills",
  path: "skills/site-check",
  commit: "a".repeat(40),
};
const tool = {
  kind: "tool",
  server: "site-tools",
  package: "npm:@example/site-tools@1.2.3",
  tools: [{ name: "check_links", fingerprint: `sha256:${"1".repeat(64)}` }],
};

function question() {
  return buildSaveQuestion({
    candidates: [
      { ref: { kind: "skill", id: "skill-1" }, item: skill },
      { ref: { kind: "tool", id: "tool-1" }, item: tool },
    ],
    events: [{ type: "use", item: { kind: "skill", id: "skill-1" }, round: 1 }],
    job: "Site Check",
    takenNames: [],
  });
}

function values(name, selected, choice = "save") {
  return {
    action: [SAVE_QUESTION_ACTION],
    choice: [choice],
    name: [name],
    selected,
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function stored(id = "saved:site-check") {
  return {
    status: "stored",
    entry: {
      id,
      name: "site-check",
      origin: "saved",
      storedAt: "2026-12-30T12:00:00.000Z",
      version: "1.0.0",
      text: "{}",
    },
  };
}

test("locks the submitted name and references through delayed success", async () => {
  const write = deferred();
  const calls = [];
  const controller = createSaveQuestionDoubleSubmitController(
    question(),
    async (text) => {
      calls.push(JSON.parse(text));
      return write.promise;
    },
  );

  const first = controller.submit(values("site-check", ["0"]));
  assert.equal(first.accepted, true);
  assert.match(renderNodes(first.view.body), /Saving this belt\. Please wait/);
  assert.match(renderNodes(first.view.body), /disabled/);
  const duplicate = controller.submit(
    values("other-name", ["1"], "never-in-project"),
  );
  assert.equal(duplicate.accepted, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "site-check");
  assert.deepEqual(
    calls[0].items.map((item) => item.name ?? item.server),
    ["site-check"],
  );

  write.resolve(stored());
  assert.equal((await first.completion).result.status, "saved");
  assert.equal((await duplicate.completion).result.status, "saved");
  assert.equal(calls.length, 1);
});

test("allows correction after a name collision", async () => {
  let calls = 0;
  const controller = createSaveQuestionDoubleSubmitController(
    question(),
    async () => {
      calls++;
      return calls === 1
        ? { status: "exists", entry: {} }
        : stored("saved:corrected");
    },
  );
  const collision = controller.submit(values("taken-name", ["1"]));
  assert.equal((await collision.completion).result.status, "name-taken");
  assert.equal(calls, 1);
  const corrected = controller.submit(values("corrected-name", ["0"]));
  assert.equal((await corrected.completion).result.status, "saved");
  assert.equal(calls, 2);
});

test("restores the editable draft after write rejection", async () => {
  let calls = 0;
  const controller = createSaveQuestionDoubleSubmitController(
    question(),
    async () => {
      calls++;
      if (calls === 1) throw new Error("offline");
      return stored("saved:retry");
    },
  );
  const failed = controller.submit(values("retry-name", ["1"]));
  const failure = await failed.completion;
  assert.equal(failure.result.status, "invalid");
  const markup = renderNodes(failure.view.body);
  assert.match(markup, /value="retry-name"/);
  assert.match(markup, /name="selected" value="1" checked/);
  assert.match(markup, /Please try again/);
  const retried = controller.submit(values("retry-name", ["1"]));
  assert.equal((await retried.completion).result.status, "saved");
  assert.equal(calls, 2);
});

test("keeps independent dialog controllers independent", async () => {
  const firstWrite = deferred();
  const secondWrite = deferred();
  let firstCalls = 0;
  let secondCalls = 0;
  const first = createSaveQuestionDoubleSubmitController(
    question(),
    async () => {
      firstCalls++;
      return firstWrite.promise;
    },
  );
  const second = createSaveQuestionDoubleSubmitController(
    question(),
    async () => {
      secondCalls++;
      return secondWrite.promise;
    },
  );

  const firstAttempt = first.submit(values("first", ["0"]));
  const secondAttempt = second.submit(values("second", ["1"]));
  assert.equal(
    first.submit(values("ignored", ["1"], "never-in-project")).accepted,
    false,
  );
  assert.equal(
    second.submit(values("ignored", ["0"], "never-in-project")).accepted,
    false,
  );
  assert.equal(firstCalls, 1);
  assert.equal(secondCalls, 1);
  firstWrite.resolve(stored("saved:first"));
  secondWrite.resolve(stored("saved:second"));
  assert.equal((await firstAttempt.completion).result.status, "saved");
  assert.equal((await secondAttempt.completion).result.status, "saved");
});

test("does not lock the dialog after malformed submissions", async () => {
  let calls = 0;
  const controller = createSaveQuestionDoubleSubmitController(
    question(),
    async () => {
      calls++;
      return stored();
    },
  );
  const malformed = [
    { action: [SAVE_QUESTION_ACTION], name: ["site-check"], selected: ["0"] },
    { ...values("site-check", ["0"]), choice: ["later"] },
    { ...values("site-check", ["0"]), action: ["other-action"] },
  ];
  for (const submission of malformed) {
    const attempt = controller.submit(submission);
    assert.equal(attempt.accepted, true);
    assert.equal((await attempt.completion).result.status, "not-saved");
  }
  assert.equal(calls, 0);

  const valid = controller.submit(values("site-check", ["0"]));
  assert.equal(valid.accepted, true);
  assert.equal((await valid.completion).result.status, "saved");
  assert.equal(calls, 1);
});
