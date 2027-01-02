import test from "node:test";
import assert from "node:assert/strict";
import {
  acceptBeltCorrectionSnapshot,
  beltCorrectionPickerView,
  createBeltCorrectionPicker,
  readBeltCorrectionPickerAction,
} from "../packages/picker/src/belt-correction-picker.ts";

const goodCommit = "0123456789abcdef0123456789abcdef01234567";
const badCommit = "0123456789abcdef";

function belt(items) {
  return [
    "format_version: 1",
    "name: correction-picker",
    'version: "1.0.0"',
    'description: "A belt for picker tests."',
    "items:",
    ...items,
    "",
  ].join("\n");
}

function skill(name, commit = goodCommit) {
  return [
    "  - kind: skill",
    `    name: ${name}`,
    "    repo: github.com/example-org/sample-skills",
    `    path: skills/${name}`,
    `    commit: ${commit}`,
  ];
}

function action(picker, problem) {
  return {
    action: ["belt-correction-picker"],
    snapshotId: [picker.snapshotId],
    problem: [String(problem)],
  };
}

test("follows an error after inserted rows and invalidates old navigation", () => {
  let snapshot = belt([...skill("broken", badCommit)]);
  let picker = createBeltCorrectionPicker(snapshot, "portable", () => snapshot);
  const focused = readBeltCorrectionPickerAction(action(picker, 0), picker);
  assert.equal(focused.status, "shown");
  picker = focused.picker;

  const oldAction = action(picker, "summary");
  snapshot = belt([
    "  # inserted before the existing problem",
    ...skill("new-broken", badCommit),
    ...skill("broken", badCommit),
  ]);
  picker = acceptBeltCorrectionSnapshot(picker);
  assert.deepEqual(
    picker.changes.remaining.map(({ field, line }) => ({ field, line })),
    [{ field: "items[1].commit", line: 16 }],
  );
  assert.equal(picker.selectedProblem, 1);
  assert.equal(
    readBeltCorrectionPickerAction(oldAction, picker).status,
    "stale",
  );
  const view = beltCorrectionPickerView(picker);
  assert.match(JSON.stringify(view), /Line 16/);
  const back = readBeltCorrectionPickerAction(
    action(picker, "summary"),
    picker,
  );
  assert.equal(back.status, "shown");
  assert.equal(back.picker.selectedProblem, null);
});

test("offers separate problems sharing one source line", () => {
  const snapshot = [
    "format_version: 1",
    "name: correction-picker",
    'version: "1.0.0"',
    'description: "A belt for picker tests."',
    "items:",
    "  - { kind: skill, name: bad, repo: invalid, path: ../bad, commit: short }",
    "",
  ].join("\n");
  const picker = createBeltCorrectionPicker(
    snapshot,
    "portable",
    () => snapshot,
  );
  assert.ok(picker.problems.length >= 2);
  assert.equal(new Set(picker.problems.map((problem) => problem.line)).size, 1);
  assert.match(
    JSON.stringify(beltCorrectionPickerView(picker)),
    /Review .*repo/,
  );
  const first = readBeltCorrectionPickerAction(action(picker, 0), picker);
  const second = readBeltCorrectionPickerAction(action(picker, 1), picker);
  assert.equal(first.status, "shown");
  assert.equal(second.status, "shown");
  assert.notEqual(first.picker.selectedProblem, second.picker.selectedProblem);
});

test("does not revive navigation when the editor returns to an older snapshot", () => {
  const older = belt([...skill("broken", badCommit)]);
  let snapshot = older;
  let picker = createBeltCorrectionPicker(older, "portable", () => snapshot);
  const oldAction = action(picker, 0);
  snapshot = belt([...skill("broken")]);
  picker = acceptBeltCorrectionSnapshot(picker);
  snapshot = older;
  picker = acceptBeltCorrectionSnapshot(picker);
  assert.notEqual(picker.snapshotId, oldAction.snapshotId[0]);
  assert.equal(
    readBeltCorrectionPickerAction(oldAction, picker).status,
    "stale",
  );
});

test("reports a selected repair, offers remaining problems, and accepts a valid final snapshot", () => {
  let snapshot = belt([
    ...skill("repair-me", badCommit),
    ...skill("still-broken", badCommit),
  ]);
  let picker = createBeltCorrectionPicker(snapshot, "portable", () => snapshot);
  picker = readBeltCorrectionPickerAction(action(picker, 0), picker).picker;

  snapshot = belt([...skill("repair-me"), ...skill("still-broken", badCommit)]);
  picker = acceptBeltCorrectionSnapshot(picker);
  assert.equal(picker.selectedProblem, null);
  assert.match(picker.announcement, /Repaired items\[0\]\.commit/);
  assert.equal(picker.problems.length, 1);
  assert.match(
    JSON.stringify(beltCorrectionPickerView(picker)),
    /Remaining problems/,
  );

  snapshot = "format_version: [temporarily unreadable";
  picker = acceptBeltCorrectionSnapshot(picker);
  assert.equal(picker.result.ok, false);
  assert.ok(picker.problems.length > 0);
  assert.doesNotThrow(() => beltCorrectionPickerView(picker));

  snapshot = belt([...skill("repair-me"), ...skill("still-broken")]);
  picker = acceptBeltCorrectionSnapshot(picker);
  assert.equal(picker.result.ok, true);
  assert.deepEqual(picker.problems, []);
  assert.match(beltCorrectionPickerView(picker).announcement, /valid/);
});
