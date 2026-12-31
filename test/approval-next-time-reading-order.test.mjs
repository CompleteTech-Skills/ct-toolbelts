import test from "node:test";
import assert from "node:assert/strict";
import {
  approvalChoiceFields,
  approvalChoices,
} from "../packages/picker/src/approval-choices.ts";
import {
  actionForm,
  el,
  renderNodes,
} from "../packages/picker/src/picker-view.ts";

const scopes = ["skill", "belt", "provider", "source", "organization"];
const subjectName = "Shared subject";

function collect(node, predicate, result = []) {
  if (typeof node === "string") return result;
  if (predicate(node)) result.push(node);
  for (const child of node.children) collect(child, predicate, result);
  return result;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

function makeForms(currentByScope = {}) {
  return scopes.map((scope) => {
    const formId = `reading-${scope}`;
    return {
      formId,
      scope,
      node: actionForm(
        "read-approval-choice",
        { subject: subjectName, scope },
        approvalChoiceFields(scope, currentByScope[scope] ?? null, {
          idPrefix: formId,
          subjectName,
        }),
      ),
    };
  });
}

function readForm(form) {
  const fieldset = collect(form.node, (node) => node.tag === "fieldset")[0];
  assert.ok(fieldset, `${form.formId} has a fieldset`);
  const legendNode = collect(fieldset, (node) => node.tag === "legend")[0];
  assert.ok(legendNode, `${form.formId} has a legend`);
  const legend = textOf(legendNode);
  const radios = collect(
    fieldset,
    (node) => node.tag === "input" && node.attrs.type === "radio",
  ).map((radio) => {
    const id = radio.attrs.id;
    const label = collect(
      fieldset,
      (node) => node.tag === "label" && node.attrs.for === id,
    )[0];
    const describedBy = radio.attrs["aria-describedby"];
    const description = collect(
      fieldset,
      (node) => node.attrs.id === describedBy,
    )[0];
    assert.ok(label, `${id} has a matching label`);
    assert.ok(description, `${id} has a matching description`);
    return {
      setting: radio.attrs.value,
      checked: radio.attrs.checked === true,
      accessibleText: `${textOf(label)}. ${textOf(description)}`,
    };
  });
  return {
    legend,
    readingOrder: [
      legend,
      ...radios.flatMap((radio) => [radio.accessibleText]),
    ],
    radios,
  };
}

function signaturesByForm(forms) {
  return new Map(forms.map((form) => [form.formId, readForm(form)]));
}

function assertCopyMatchesChoices(form) {
  const read = readForm(form);
  assert.equal(read.legend, `Approval for this ${form.scope}: ${subjectName}`);
  assert.deepEqual(
    read.radios.map(({ setting }) => setting),
    approvalChoices(form.scope).map(({ setting }) => setting),
  );
  for (const [index, choice] of approvalChoices(form.scope).entries()) {
    assert.equal(
      read.radios[index].accessibleText,
      `${choice.label}. ${choice.sentence}`,
      `${form.scope} ${choice.setting} label and next-time sentence stay together`,
    );
  }
}

test("independent approval forms expose each choice in label, legend, description reading order", () => {
  const forms = makeForms();
  const initialMarkup = renderNodes(forms.map(({ node }) => node));
  assert.match(
    initialMarkup,
    /aria-describedby="approval-reading-skill-skill-one-time-note"/,
  );

  for (const form of forms) {
    assertCopyMatchesChoices(form);
    const { radios } = readForm(form);
    assert.equal(radios[0].checked, true, `${form.scope} starts at One time`);
    assert.equal(
      radios.some((radio) => radio.setting === "never-ask" && radio.checked),
      false,
      `${form.scope} never preselects Never ask`,
    );
  }

  const reordered = [forms[3], forms[1], forms[4], forms[0], forms[2]];
  const initialByForm = signaturesByForm(forms);
  const reorderedByForm = signaturesByForm(reordered);
  for (const form of forms) {
    assert.deepEqual(
      reorderedByForm.get(form.formId),
      initialByForm.get(form.formId),
    );
  }
});

test("updated markup keeps each next-time sentence with its option and Never ask download details available", () => {
  const updatedSelections = {
    skill: "one-time-plus-updates",
    belt: "never-ask",
    provider: "one-time",
    source: "never-ask",
    organization: "one-time-plus-updates",
  };
  const forms = makeForms(updatedSelections);
  const updatedMarkup = renderNodes(forms.map(({ node }) => node));
  const updatedByForm = signaturesByForm(forms);

  assert.match(updatedMarkup, /downloads and loads new items from this belt/);
  assert.match(updatedMarkup, /downloads and loads new items from this source/);
  for (const form of forms) {
    assertCopyMatchesChoices(form);
    const radios = updatedByForm.get(form.formId).radios;
    const expectedSelection = updatedSelections[form.scope];
    assert.deepEqual(
      radios.filter((radio) => radio.checked).map((radio) => radio.setting),
      expectedSelection === "never-ask" ? [] : [expectedSelection],
      `${form.scope} reflects its updated selection without preselecting Never ask`,
    );
    for (const radio of radios.filter(
      (entry) => entry.setting === "never-ask",
    )) {
      assert.equal(radio.checked, false);
      assert.match(radio.accessibleText, /downloads and loads new items/i);
    }
  }

  const reordered = [forms[4], forms[2], forms[0], forms[3], forms[1]];
  const reorderedMarkup = renderNodes(reordered.map(({ node }) => node));
  assert.match(reorderedMarkup, /Approval for this belt: Shared subject/);
  const reorderedByForm = signaturesByForm(reordered);
  for (const form of forms) {
    assert.deepEqual(
      reorderedByForm.get(form.formId),
      updatedByForm.get(form.formId),
    );
  }
});
