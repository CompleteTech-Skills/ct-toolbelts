import assert from "node:assert/strict";
import test from "node:test";
import { approvalChoiceRecapSection } from "../packages/picker/src/approval-choice-recap.ts";
import {
  approvalTargetKey,
  buildApprovalChoiceDisambiguation,
} from "../packages/picker/src/approval-choice-subject-disambiguation.ts";
import { approvalChoiceRecapWithTargetLabels } from "../packages/picker/src/choice-recap-target-labels.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function target(scope, subjectId, subjectName) {
  return {
    reviewId: "review-1",
    scope,
    subjectId,
    subjectName,
    current: null,
  };
}

function recap(target, setting) {
  return {
    targetKey: approvalTargetKey(target),
    scope: target.scope,
    scopeLabel: target.scope[0].toUpperCase() + target.scope.slice(1),
    subjectName: target.subjectName,
    subjectId: target.subjectId,
    setting,
  };
}

test("matches identical skill names in distinct folders by stable target key after reorder", () => {
  const first = target("skill", "skills/one/SKILL.md", "Review");
  const second = target("skill", "skills/two/SKILL.md", "Review");
  const comparison = buildApprovalChoiceDisambiguation([first, second]);
  const rows = [
    recap(first, "one-time"),
    recap(second, "one-time-plus-updates"),
  ];
  const before = renderNodes([
    approvalChoiceRecapWithTargetLabels(comparison, rows),
  ]);

  const reordered = buildApprovalChoiceDisambiguation([second, first]);
  const after = renderNodes([
    approvalChoiceRecapWithTargetLabels(reordered, [...rows].reverse()),
  ]);

  for (const html of [before, after]) {
    assert.match(html, /Skill: Review \(skills\/one\/SKILL\.md\)/);
    assert.match(html, /Skill: Review \(skills\/two\/SKILL\.md\)/);
    assert.match(html, /One time\./);
    assert.match(html, /Updates to this skill load with a warning/);
  }
  assert.match(after, /skills\/two\/SKILL\.md[\s\S]*One time plus updates/);
  assert.match(after, /skills\/one\/SKILL\.md[\s\S]*One time\./);
});

test("separates a provider and organization that share a label", () => {
  const provider = target("provider", "provider:acme", "Acme");
  const organization = target("organization", "org:acme", "Acme");
  const comparison = buildApprovalChoiceDisambiguation([
    provider,
    organization,
  ]);
  const html = renderNodes([
    approvalChoiceRecapWithTargetLabels(comparison, [
      recap(provider, "never-ask"),
      recap(organization, "one-time"),
    ]),
  ]);

  assert.match(html, /Provider: Acme \(provider:acme\)/);
  assert.match(html, /Organization: Acme \(org:acme\)/);
  assert.match(html, /downloads and loads new items/);
});

test("marks removed targets and unavailable skill choices without moving answers", () => {
  const stillHere = target("skill", "skills/current/SKILL.md", "Same");
  const removed = target("skill", "skills/removed/SKILL.md", "Same");
  const comparison = buildApprovalChoiceDisambiguation([stillHere]);
  const html = renderNodes([
    approvalChoiceRecapWithTargetLabels(comparison, [
      recap(removed, "never-ask"),
      recap(stillHere, null),
    ]),
  ]);

  assert.match(html, /skills\/removed\/SKILL\.md/);
  assert.match(html, /target is no longer available/);
  assert.match(html, /Never ask is unavailable for an individual skill/);
  assert.match(html, /skills\/current\/SKILL\.md/);
  assert.match(html, /No choice yet\. This entry is unanswered\./);
  assert.doesNotMatch(html, /skills\/current\/SKILL\.md[\s\S]{0,80}Never ask/);
});

test("preserves the existing recap rendering and download explanation", () => {
  const belt = target("belt", "belt:launch", "Launch");
  const comparison = buildApprovalChoiceDisambiguation([belt]);
  const rows = [recap(belt, "never-ask")];
  const composed = renderNodes([
    approvalChoiceRecapWithTargetLabels(comparison, rows),
  ]);
  const existing = renderNodes([approvalChoiceRecapSection(rows)]);

  assert.match(composed, /downloads and loads new items from this belt/);
  assert.match(composed, /Belt: Launch \(belt:launch\)/);
  assert.match(existing, /downloads and loads new items from this belt/);
});
