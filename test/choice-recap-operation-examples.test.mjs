import assert from "node:assert/strict";
import test from "node:test";
import {
  CHOICE_RECAP_OPERATION_ACTION,
  choiceRecapOperationExamplesView,
  choiceRecapOperationRowKey,
  readChoiceRecapOperationAction,
} from "../packages/picker/src/choice-recap-operation-examples.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function entry(scope, subjectId, operation, draft) {
  return {
    reviewId: "review-current",
    scope,
    subjectId,
    subjectName: "Review",
    operation,
    draft,
    target: { approvedVersion: "2.0.0", nextVersion: "2.1.0" },
  };
}

function rowKey(view, optionIndex = 0) {
  const form = view.body[1];
  return form.children.find((node) => node.tag === "select").children[
    optionIndex
  ].attrs.value;
}

function values(key) {
  return {
    action: [CHOICE_RECAP_OPERATION_ACTION],
    row: [key],
  };
}

test("switching between a single skill and belt keeps each same-named draft with its examples", () => {
  const skill = entry(
    "skill",
    "skills/review/SKILL.md",
    "load",
    "one-time-plus-updates",
  );
  const belt = entry("belt", "belt:review", "download", "never-ask");
  const entries = [skill, belt];
  const first = choiceRecapOperationExamplesView(
    entries,
    choiceRecapOperationRowKey(skill),
  );
  const skillKey = rowKey(first);
  const beltKey = choiceRecapOperationRowKey(belt);
  const beltResult = readChoiceRecapOperationAction(values(beltKey), entries);
  assert.equal(beltResult.ok, true);
  const beltView = choiceRecapOperationExamplesView(
    entries,
    beltResult.selection.key,
  );
  const beltHtml = renderNodes(beltView.body);
  assert.match(beltHtml, /belt — download: Review \(belt:review\)/);
  assert.match(beltHtml, /Never ask/);
  assert.match(beltHtml, /downloading new items from this belt/);

  const skillResult = readChoiceRecapOperationAction(values(skillKey), entries);
  assert.equal(skillResult.ok, true);
  const skillHtml = renderNodes(
    choiceRecapOperationExamplesView(entries, skillResult.selection.key).body,
  );
  assert.match(skillHtml, /skill — load: Review \(skills\/review\/SKILL\.md\)/);
  assert.match(skillHtml, /One time plus updates/);
  assert.match(skillHtml, /A single skill has no new member/);
  assert.doesNotMatch(skillHtml, /Never ask is unavailable/);
  assert.equal(
    (skillHtml.match(/<strong>One time(?: plus updates)?<\/strong>/g) ?? [])
      .length,
    2,
  );
});

test("reopening with a changed draft rejects the old row and shows the new draft", () => {
  const original = entry("belt", "belt:review", "load", "one-time");
  const oldKey = choiceRecapOperationRowKey(original);
  const changed = { ...original, draft: "never-ask" };
  const result = readChoiceRecapOperationAction(values(oldKey), [changed]);
  assert.equal(result.ok, false);
  assert.match(result.message, /changed or was removed/);

  const currentKey = choiceRecapOperationRowKey(changed);
  const html = renderNodes(
    choiceRecapOperationExamplesView([changed], currentKey).body,
  );
  assert.match(html, /Never ask/);
  assert.match(
    choiceRecapOperationExamplesView([changed], currentKey).announcement,
    /Showing load example for Review; current draft is never-ask/,
  );
});

test("removing the inspected row does not redirect to another row with the same display name", () => {
  const inspected = entry("provider", "provider:one", "download", "one-time");
  const remaining = entry("provider", "provider:two", "download", "one-time");
  const staleKey = choiceRecapOperationRowKey(inspected);
  const result = readChoiceRecapOperationAction(values(staleKey), [remaining]);
  assert.equal(result.ok, false);
  assert.match(result.message, /changed or was removed/);
  assert.throws(
    () => choiceRecapOperationExamplesView([remaining], staleKey),
    /stale or unavailable/,
  );
});

test("unanswered draft stays unanswered and Never ask is not selected by default", () => {
  const unanswered = entry("organization", "org:review", "load", null);
  const key = choiceRecapOperationRowKey(unanswered);
  const html = renderNodes(
    choiceRecapOperationExamplesView([unanswered], key).body,
  );
  assert.match(html, /No choice yet/);
  assert.match(html, /Unset, so One time is used by default/);
  assert.doesNotMatch(html, /Current setting: Never ask/);
  assert.match(html, /Never ask is not selected by default/);
});
