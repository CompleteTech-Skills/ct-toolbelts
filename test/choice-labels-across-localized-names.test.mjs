import test from "node:test";
import assert from "node:assert/strict";
import { approvalChoices } from "../packages/picker/src/approval-choices.ts";
import {
  approvalChoiceExamplesView,
  buildApprovalChoiceExamples,
} from "../packages/picker/src/approval-choice-examples.ts";
import {
  APPROVAL_SCOPE_SUBMIT_ACTION,
  approvalScopeFormView,
} from "../packages/picker/src/approval-scope-form.ts";
import {
  approvalChoiceDisambiguationView,
  buildApprovalChoiceDisambiguation,
} from "../packages/picker/src/approval-choice-subject-disambiguation.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

function collectElements(node, predicate, out = []) {
  if (typeof node === "string") return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children) collectElements(child, predicate, out);
  return out;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

function hiddenFields(form) {
  return Object.fromEntries(
    collectElements(
      form,
      (node) => node.tag === "input" && node.attrs.type === "hidden",
    ).map((node) => [node.attrs.name, node.attrs.value]),
  );
}

test("mixed-direction shared names keep choice labels, explanations, and recaps bound to each subject", () => {
  const sharedName = "مراجعة Build ٢.4: (release-17) — דו״ח";
  const targets = [
    {
      reviewId: "review-localized-names",
      scope: "skill",
      subjectId: "skill:build-17.2",
      subjectName: sharedName,
      current: "one-time-plus-updates",
    },
    {
      reviewId: "review-localized-names",
      scope: "organization",
      subjectId: "org:build-17.2",
      subjectName: sharedName,
      current: "never-ask",
    },
  ];

  const disambiguation = buildApprovalChoiceDisambiguation(targets);
  assert.equal(disambiguation.hasSharedDisplayNames, true);
  assert.deepEqual(
    disambiguation.entries.map(({ scope, subjectId }) => ({
      scope,
      subjectId,
    })),
    targets.map(({ scope, subjectId }) => ({ scope, subjectId })),
  );
  const disambiguationView = approvalChoiceDisambiguationView(targets);
  const sections = collectElements(
    { tag: "root", attrs: {}, children: disambiguationView.body },
    (node) =>
      node.tag === "section" && node.attrs["data-subject-id"] !== undefined,
  );
  assert.equal(sections.length, targets.length);

  for (const [index, target] of targets.entries()) {
    const section = sections[index];
    assert.equal(section.attrs["data-scope"], target.scope);
    assert.equal(section.attrs["data-subject-id"], target.subjectId);
    assert.match(textOf(section), new RegExp(target.scope, "i"));
    assert.match(
      textOf(section),
      new RegExp(target.subjectId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    );
    const entry = disambiguation.entries[index];
    const selectedLabel = approvalChoices(target.scope).find(
      (choice) => choice.setting === target.current,
    ).label;
    assert.equal(
      entry.currentNote,
      `Current choice: ${selectedLabel}. This stays independent of other targets and is not changed here.`,
    );
    assert.ok(textOf(section).includes(entry.currentNote));

    const choices = approvalChoices(target.scope);
    assert.equal(choices.length, target.scope === "skill" ? 2 : 3);
    for (const choice of choices) {
      assert.ok(textOf(section).includes(choice.label));
      assert.ok(textOf(section).includes(choice.sentence));
    }

    const examples = buildApprovalChoiceExamples({
      scope: target.scope,
      subjectId: target.subjectId,
      subjectName: target.subjectName,
      approvedVersion: `2.4.17+${target.scope}.1`,
      nextVersion: `2.4.17+${target.scope}.2`,
      ...(target.scope === "skill"
        ? {}
        : {
            itemId: `${target.subjectId}:item-1`,
            siblingItemId: `${target.subjectId}:item-2`,
            siblingItemName: `new item (${target.scope}) #٢`,
          }),
    });
    assert.equal(examples.scope, target.scope);
    assert.equal(examples.subjectId, target.subjectId);
    assert.equal(examples.subjectName, sharedName);
    assert.equal(examples.rows.length, choices.length);
    const examplesHtml = renderNodes([
      approvalChoiceExamplesView({
        scope: target.scope,
        subjectId: target.subjectId,
        subjectName: target.subjectName,
        approvedVersion: `2.4.17+${target.scope}.1`,
        nextVersion: `2.4.17+${target.scope}.2`,
        ...(target.scope === "skill"
          ? {}
          : {
              itemId: `${target.subjectId}:item-1`,
              siblingItemId: `${target.subjectId}:item-2`,
              siblingItemName: `new item (${target.scope}) #٢`,
            }),
      }),
    ]);
    assert.ok(examplesHtml.includes(sharedName));
    assert.ok(examplesHtml.includes(`for this ${target.scope}`));
    assert.ok(examplesHtml.includes(`2.4.17+${target.scope}.1`));
    assert.ok(examplesHtml.includes(`2.4.17+${target.scope}.2`));
    assert.equal(examplesHtml.includes("Never ask"), target.scope !== "skill");

    const form = approvalScopeFormView(target, {
      formId: `localized-${index}`,
    });
    const submitForm = collectElements(
      { tag: "root", attrs: {}, children: form.body },
      (node) =>
        node.tag === "form" &&
        hiddenFields(node).action === APPROVAL_SCOPE_SUBMIT_ACTION,
    )[0];
    assert.deepEqual(hiddenFields(submitForm), {
      action: APPROVAL_SCOPE_SUBMIT_ACTION,
      reviewId: target.reviewId,
      scope: target.scope,
      subjectId: target.subjectId,
    });
    const radios = collectElements(
      { tag: "root", attrs: {}, children: form.body },
      (node) => node.tag === "input" && node.attrs.type === "radio",
    );
    assert.equal(radios.length, choices.length);
    const selected = radios.filter((radio) => radio.attrs.checked === true);
    assert.deepEqual(
      selected.map((radio) => radio.attrs.value),
      target.current === "never-ask" ? [] : [target.current],
    );
    for (const [choiceIndex, choice] of choices.entries()) {
      const radio = radios[choiceIndex];
      assert.equal(radio.attrs.value, choice.setting);
      const label = collectElements(
        { tag: "root", attrs: {}, children: form.body },
        (node) => node.tag === "label" && node.attrs.for === radio.attrs.id,
      )[0];
      const explanation = collectElements(
        { tag: "root", attrs: {}, children: form.body },
        (node) => node.attrs.id === radio.attrs["aria-describedby"],
      )[0];
      assert.equal(textOf(label), choice.label);
      assert.equal(textOf(explanation), choice.sentence);
    }
    assert.ok(renderPage(form).includes(target.subjectId));
    assert.ok(renderPage(form).includes(`Approval for this ${target.scope}`));
  }

  const switched = [...targets].reverse();
  const switchedEntries = buildApprovalChoiceDisambiguation(switched).entries;
  assert.deepEqual(
    switchedEntries.map(({ scope, subjectId, currentLabel }) => ({
      scope,
      subjectId,
      currentLabel,
    })),
    switched.map(({ scope, subjectId, current }) => ({
      scope,
      subjectId,
      currentLabel: approvalChoices(scope).find(
        (choice) => choice.setting === current,
      ).label,
    })),
  );
});
