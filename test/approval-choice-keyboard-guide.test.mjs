import assert from "node:assert/strict";
import test from "node:test";
import { approvalChoices } from "../packages/picker/src/approval-choices.ts";
import { createPiApprovalChoiceKeyboardGuide } from "../packages/adapters/pi/src/approval-choice-keyboard-guide.ts";

test("scope changes rebuild exact choices and navigation does not select", () => {
  const outcomes = [];
  const guide = createPiApprovalChoiceKeyboardGuide("belt", (outcome) =>
    outcomes.push(outcome),
  );

  assert.deepEqual(
    guide.view().rows.map((row) => row.text),
    approvalChoices("belt").map((choice) => choice.label),
  );
  assert.equal(
    guide.view().rows.some((row) => row.selected),
    false,
  );
  assert.match(guide.view().rows[0].detail, /asks again/);
  guide.handleInput("\t");
  guide.handleInput("\x1b[B");
  assert.equal(
    guide.view().rows[1].detail,
    approvalChoices("belt")[1].sentence,
  );
  assert.deepEqual(outcomes, []);

  guide.handleInput("\t");
  guide.handleInput("\x1b[B");
  guide.handleInput("\r");
  assert.equal(guide.view().title, "Approval choices for skill");
  assert.deepEqual(
    guide.view().rows.map((row) => row.text),
    approvalChoices("skill").map((choice) => choice.label),
  );
  assert.equal(guide.view().rows.length, 2);
  assert.equal(
    guide.view().rows.some((row) => row.text === "Never ask"),
    false,
  );
  assert.deepEqual(outcomes, []);
});

test("scope navigation cycles through provider, source, and organization", () => {
  const guide = createPiApprovalChoiceKeyboardGuide("belt", () => {});
  guide.handleInput("\t");
  guide.handleInput("\t");
  guide.handleInput("\x1b[B");
  guide.handleInput("\r");
  assert.match(guide.view().title, /skill/);
  guide.handleInput("\r");
  assert.match(guide.view().title, /provider/);
  for (const scope of ["provider", "source", "organization"]) {
    assert.deepEqual(
      guide.view().rows.map((row) => row.text),
      approvalChoices(scope).map((choice) => choice.label),
    );
    assert.equal(
      guide.view().rows.some((row) => row.selected),
      false,
    );
    assert.match(
      guide.view().rows.at(-1).detail,
      /downloads and loads new items/,
    );
    if (scope !== "organization") guide.handleInput("\r");
  }
});

test("explicit choose returns only a readApprovalChoice validated preference", () => {
  const outcomes = [];
  const guide = createPiApprovalChoiceKeyboardGuide("provider", (outcome) =>
    outcomes.push(outcome),
  );
  guide.handleInput("\t");
  guide.handleInput("\x1b[B");
  guide.handleInput("\x1b[B");
  guide.handleInput("\t");
  guide.handleInput("\r");
  assert.deepEqual(outcomes, [
    { type: "preference", scope: "provider", setting: "never-ask" },
  ]);
});

test("backing out returns no preference", () => {
  const outcomes = [];
  const guide = createPiApprovalChoiceKeyboardGuide("belt", (outcome) =>
    outcomes.push(outcome),
  );
  guide.handleInput("\x1b");
  assert.deepEqual(outcomes, [{ type: "close" }]);
});
