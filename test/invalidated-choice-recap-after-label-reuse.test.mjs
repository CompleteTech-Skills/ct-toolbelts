import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  approvalTargetKey,
  buildApprovalChoiceDisambiguation,
} from "../packages/picker/src/approval-choice-subject-disambiguation.ts";
import { approvalScopeFormView } from "../packages/picker/src/approval-scope-form.ts";
import {
  compareInvalidatedChoiceRecaps,
  invalidatedChoicesRecapSection,
} from "../packages/picker/src/choice-recap-invalidated-selections.ts";
import { approvalChoiceRecapWithTargetLabels } from "../packages/picker/src/choice-recap-target-labels.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

// Only the scope distinguishes these questions. All settings are unsaved drafts.
const provider = Object.freeze({
  reviewId: "review-1",
  scope: "provider",
  subjectId: "north",
  subjectName: "Atlas",
  current: null,
  setting: "never-ask",
});
const skill = Object.freeze({
  ...provider,
  scope: "skill",
  setting: "one-time-plus-updates",
});
const replacement = Object.freeze({
  ...provider,
  subjectId: "south",
  setting: null,
});
const original = Object.freeze([provider, skill]);
const reopened = Object.freeze([skill, replacement]);

const downloads =
  "Tool Belts does not ask again, and it also downloads and loads new items from this provider.";
const skillUpdates =
  "Updates to this skill load with a warning, without asking again.";

function elements(node, tag) {
  if (typeof node === "string") return [];
  return [
    ...(node.tag === tag ? [node] : []),
    ...node.children.flatMap((child) => elements(child, tag)),
  ];
}

function textOf(node) {
  return typeof node === "string" ? node : node.children.map(textOf).join("");
}

function sectionLabel(section) {
  const id = section.attrs["aria-labelledby"];
  assert.ok(id);
  const heading = section.children.find((child) => child.attrs?.id === id);
  assert.ok(heading, `Missing local heading for ${id}`);
  return textOf(heading);
}

function assertDraft(items, target, previous, current) {
  assert.equal(items.length, 1);
  const [item] = items;
  assert.equal(item.matchKey, approvalTargetKey(target));
  assert.equal(item.previousSetting, previous);
  assert.equal(item.currentSetting, current);
  assert.equal(item.neverAskPreselected, false);
}

function checkReadOnly(section) {
  const html = renderNodes([section]);
  assert.doesNotMatch(html, /<(?:form|input|button|select|a)\b|\schecked\b/);
  assert.deepEqual(
    accessibilityProblems({
      title: "Review",
      body: [section],
      announcement: null,
    }),
    [],
  );
}

function recapRows(questions, items) {
  const labels = buildApprovalChoiceDisambiguation(questions);
  assert.equal(labels.hasSharedDisplayNames, true);
  assert.equal(labels.readOnly, true);
  assert.equal(labels.savesPreferences, false);
  assert.equal(labels.changesPermissions, false);
  assert.equal(labels.neverAskPreselected, false);
  const rows = items.map((item) => ({
    ...item,
    targetKey: item.matchKey,
    setting: item.displayedSetting,
  }));
  const recap = approvalChoiceRecapWithTargetLabels(labels, rows);
  checkReadOnly(recap);
  assert.equal(sectionLabel(recap), "Review proposed choices");
  return elements(recap, "li").map((row) => [
    textOf(elements(row, "strong")[0]),
    textOf(elements(row, "p")[0]),
  ]);
}

function reviewGroups(comparison) {
  assert.equal(comparison.readOnly, true);
  assert.equal(comparison.persistsChoices, false);
  assert.equal(comparison.changesPermissions, false);
  assert.equal(comparison.neverAskPreselected, false);
  const recap = invalidatedChoicesRecapSection(comparison);
  checkReadOnly(recap);
  assert.equal(sectionLabel(recap), "Approval choices in the reopened review");
  return Object.fromEntries(
    recap.children
      .filter((child) => child.tag === "section")
      .map((group) => [sectionLabel(group), textOf(group)]),
  );
}

test("a replacement provider gets no draft while the reordered skill keeps its own", () => {
  const changes = compareInvalidatedChoiceRecaps(original, reopened);
  const { removed, newlyUnanswered, unchanged, unavailable } = changes;
  assertDraft(removed, provider, "never-ask", null);
  assertDraft(unchanged, skill, skill.setting, skill.setting);
  assertDraft(newlyUnanswered, replacement, null, null);
  assert.deepEqual(unavailable, []);
  assert.equal(changes.needsReconsiderationCount, 1);

  // Keep the original draft order while the questions change underneath it.
  const drafts = [...removed, ...unchanged];
  const retained = [
    "Skill: Atlas (north)",
    `One time plus updates. ${skillUpdates}`,
  ];
  assert.deepEqual(recapRows(original, drafts), [
    ["Provider: Atlas (north)", `Never ask. ${downloads}`],
    retained,
  ]);
  assert.deepEqual(recapRows(reopened, [...drafts, ...newlyUnanswered]), [
    [
      "Provider: Atlas (north; target is no longer available)",
      `Never ask. ${downloads}`,
    ],
    retained,
    ["Provider: Atlas (south)", "No choice yet. This entry is unanswered."],
  ]);

  const groups = reviewGroups(changes);
  assert.match(
    groups["Removed choices"],
    /Provider: Atlas \(north\).*does not carry over/,
  );
  assert.match(
    groups["Newly unanswered choices"],
    /Provider: Atlas \(south\).*No choice yet/,
  );
  assert.ok(
    groups["Newly unanswered choices"].includes(
      `If you choose Never ask: ${downloads}`,
    ),
  );
  assert.match(
    groups["Unchanged proposals"],
    /Skill: Atlas \(north\).*One time plus updates/,
  );
  assert.doesNotMatch(groups["Unchanged proposals"], /downloads|Never ask/);
});

test("a new review ID requires confirmation and a stale skill draft needs correction", () => {
  const newReview = { ...provider, reviewId: "review-2" };
  const staleSkill = { ...skill, setting: "never-ask" };
  const questions = [staleSkill, newReview];
  const snapshot = structuredClone(questions);
  const changes = compareInvalidatedChoiceRecaps(original, questions);
  const { removed, newlyUnanswered, unavailable } = changes;
  assert.deepEqual(changes.unchanged, []);
  assert.equal(changes.needsReconsiderationCount, 2);
  assertDraft(removed, provider, "never-ask", null);
  assertDraft(newlyUnanswered, newReview, null, "never-ask");
  assertDraft(unavailable, skill, skill.setting, "never-ask");
  assert.equal(unavailable[0].neverAskAvailable, false);
  assert.equal(unavailable[0].downloadNote, null);

  const groups = reviewGroups(changes);
  assert.match(groups["Removed choices"], /No answer is needed/);
  assert.match(
    groups["Removed choices"],
    /Provider: Atlas \(north\), review ID review-1/,
  );
  assert.doesNotMatch(groups["Removed choices"], /review-2/);
  assert.match(
    groups["Newly unanswered choices"],
    /Provider: Atlas \(north\), review ID review-2.*Confirm this proposal/,
  );
  assert.doesNotMatch(groups["Newly unanswered choices"], /review-1/);
  assert.match(
    groups["Unavailable choices"],
    /Skill: Atlas \(north\).*Never ask is unavailable/,
  );
  assert.doesNotMatch(groups["Unavailable choices"], /downloads/);
  assert.deepEqual(
    recapRows(questions, [...removed, ...newlyUnanswered, ...unavailable]),
    [
      [
        "Provider: Atlas (north; target is no longer available)",
        `Never ask. ${downloads}`,
      ],
      ["Provider: Atlas (north)", `Never ask. ${downloads}`],
      [
        "Skill: Atlas (north)",
        "Never ask is unavailable for an individual skill. Review this entry before continuing.",
      ],
    ],
  );
  assert.deepEqual(questions, snapshot);
});

function labelledChoices(target) {
  const form = approvalScopeFormView(target, {
    formId: "draft",
    selected: target.setting ?? undefined,
  });
  assert.deepEqual(accessibilityProblems(form), []);
  const [fields] = form.body.flatMap((node) => elements(node, "fieldset"));
  assert.equal(
    textOf(elements(fields, "legend")[0]),
    `Approval for this ${target.scope}: ${target.subjectName} (${target.subjectId})`,
  );
  const labels = elements(fields, "label");
  const notes = elements(fields, "p");
  return elements(fields, "input").map(({ attrs }) => {
    assert.equal(attrs.type, "radio");
    assert.ok(attrs.id && attrs["aria-describedby"]);
    const label = labels.find((node) => node.attrs.for === attrs.id);
    const note = notes.find(
      (node) => node.attrs.id === attrs["aria-describedby"],
    );
    assert.ok(label && note, `Missing label or explanation for ${attrs.value}`);
    if (attrs.value === "never-ask") assert.equal(attrs.checked, undefined);
    return [attrs.value, textOf(label), textOf(note)];
  });
}

test("labels explain both skill choices and the provider's new item downloads", () => {
  assert.deepEqual(labelledChoices(skill), [
    ["one-time", "One time", "Tool Belts asks again when this skill changes."],
    ["one-time-plus-updates", "One time plus updates", skillUpdates],
  ]);
  for (const target of [provider, replacement]) {
    assert.deepEqual(labelledChoices(target), [
      [
        "one-time",
        "One time",
        "Tool Belts asks again when this provider or anything in it changes.",
      ],
      [
        "one-time-plus-updates",
        "One time plus updates",
        "Updates to what you approve now load with a warning, and Tool Belts asks before anything new.",
      ],
      ["never-ask", "Never ask", downloads],
    ]);
  }
});
