import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  approvalChoiceFields,
  approvalChoices,
} from "../packages/picker/src/approval-choices.ts";
import {
  APPROVAL_SCOPE_CANCEL_ACTION,
  APPROVAL_SCOPE_SUBMIT_ACTION,
  approvalScopeFormView,
  submitApprovalScopeForm,
} from "../packages/picker/src/approval-scope-form.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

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

function readHiddenFields(form) {
  const values = {};
  for (const input of collectElements(
    form,
    (n) => n.tag === "input" && n.attrs.type === "hidden",
  )) {
    const name = input.attrs.name;
    if (typeof name !== "string") continue;
    values[name] = [...(values[name] ?? []), String(input.attrs.value ?? "")];
  }
  return values;
}

function extractFormSignature(view) {
  const root = { tag: "root", attrs: {}, children: view.body };
  const submitForm = collectElements(root, (n) => n.tag === "form").find(
    (form) =>
      readHiddenFields(form).action?.[0] === APPROVAL_SCOPE_SUBMIT_ACTION,
  );
  assert.ok(submitForm, "submit form must exist");

  const fieldset = collectElements(submitForm, (n) => n.tag === "fieldset")[0];
  assert.ok(fieldset, "fieldset must exist");

  const legend = textOf(
    collectElements(fieldset, (n) => n.tag === "legend")[0],
  );
  const radios = collectElements(
    fieldset,
    (n) => n.tag === "input" && n.attrs.type === "radio",
  ).map((radio) => {
    const id = String(radio.attrs.id);
    const describedBy = String(radio.attrs["aria-describedby"]);
    const label = collectElements(
      fieldset,
      (n) => n.tag === "label" && n.attrs.for === id,
    )[0];
    const description = collectElements(
      fieldset,
      (n) => n.attrs.id === describedBy,
    )[0];
    return {
      id,
      name: radio.attrs.name,
      value: radio.attrs.value,
      checked: radio.attrs.checked === true,
      describedBy,
      label: label ? textOf(label) : null,
      description: description ? textOf(description) : null,
    };
  });

  return { legend, radios };
}

function combineViews(entries) {
  return {
    title: "Multiple approval choices",
    body: entries.flatMap(
      ({ target, formId }) => approvalScopeFormView(target, { formId }).body,
    ),
    announcement: null,
  };
}

function sampleEntries() {
  return [
    {
      formId: "belt-web-check",
      target: {
        reviewId: "review-belt-1",
        scope: "belt",
        subjectId: "belt:web-check",
        subjectName: "Web check",
        current: null,
      },
    },
    {
      formId: "belt-docs-check",
      target: {
        reviewId: "review-belt-2",
        scope: "belt",
        subjectId: "belt:docs-check",
        subjectName: "Web check",
        current: "never-ask",
      },
    },
    {
      formId: "skill-lint",
      target: {
        reviewId: "review-skill-1",
        scope: "skill",
        subjectId: "skill:lint",
        subjectName: "Lint",
        current: "one-time",
      },
    },
    {
      formId: "skill-format",
      target: {
        reviewId: "review-skill-2",
        scope: "skill",
        subjectId: "skill:format",
        subjectName: "Format",
        current: "one-time-plus-updates",
      },
    },
  ];
}

test("preserves existing single-form IDs, legends, and explanations when no options are given", () => {
  for (const scope of ["skill", "belt", "provider", "source", "organization"]) {
    const field = approvalChoiceFields(scope, null);
    const legend = collectElements(field, (n) => n.tag === "legend")[0];
    assert.equal(textOf(legend), `Approval for this ${scope}`);

    const radios = collectElements(
      field,
      (n) => n.tag === "input" && n.attrs.type === "radio",
    );
    const choices = approvalChoices(scope);
    assert.equal(radios.length, choices.length);
    for (let i = 0; i < choices.length; i += 1) {
      const expectedId = `approval-${scope}-${choices[i].setting}`;
      assert.equal(radios[i].attrs.id, expectedId);
      assert.equal(radios[i].attrs["aria-describedby"], `${expectedId}-note`);
    }

    const singleView = approvalScopeFormView({
      reviewId: `rev-${scope}`,
      scope,
      subjectId: `${scope}:single`,
      subjectName: `Single ${scope}`,
      current: null,
    });
    const singleLegend = collectElements(
      { tag: "root", attrs: {}, children: singleView.body },
      (n) => n.tag === "legend",
    )[0];
    assert.equal(textOf(singleLegend), `Approval for this ${scope}`);
    assert.deepEqual(accessibilityProblems(singleView), []);
  }
});

test("rejects invalid approvalChoiceFields options without silent fallback", () => {
  for (const badOptions of [null, [], "prefix", 42]) {
    assert.throws(
      () => approvalChoiceFields("belt", null, badOptions),
      TypeError,
    );
  }
  for (const badPrefix of [
    "",
    "   ",
    "has space",
    "bad/slash",
    "bad<tag>",
    "-starts-with-dash",
    123,
    null,
  ]) {
    assert.throws(
      () => approvalChoiceFields("belt", null, { idPrefix: badPrefix }),
      TypeError,
    );
    assert.throws(
      () =>
        approvalScopeFormView(sampleEntries()[0].target, {
          formId: badPrefix,
        }),
      TypeError,
    );
  }
  for (const badName of ["", "   ", "\u202e\u200f", 123, null]) {
    assert.throws(
      () => approvalChoiceFields("skill", null, { subjectName: badName }),
      TypeError,
    );
  }
});

test("renders two belts and two skills together with unique IDs, distinct accessible names, and 1-to-1 label/description associations", () => {
  const entries = sampleEntries();
  const combined = combineViews(entries);
  assert.deepEqual(accessibilityProblems(combined), []);

  const root = { tag: "root", attrs: {}, children: combined.body };
  const allIdNodes = collectElements(
    root,
    (n) => typeof n.attrs.id === "string",
  );
  const seenIds = new Set();
  for (const node of allIdNodes) {
    const id = node.attrs.id;
    assert.equal(seenIds.has(id), false, `duplicate id: ${id}`);
    seenIds.add(id);
  }

  const allRadios = collectElements(
    root,
    (n) => n.tag === "input" && n.attrs.type === "radio",
  );
  const allLabels = collectElements(root, (n) => n.tag === "label");
  assert.equal(allRadios.length, 3 + 3 + 2 + 2);
  assert.equal(allLabels.length, allRadios.length);

  const labelTargets = new Map();
  for (const label of allLabels) {
    const targetId = label.attrs.for;
    assert.equal(typeof targetId, "string");
    labelTargets.set(targetId, (labelTargets.get(targetId) ?? 0) + 1);
  }

  const descriptionTargets = new Map();
  for (const radio of allRadios) {
    const id = String(radio.attrs.id);
    const describedBy = String(radio.attrs["aria-describedby"]);
    assert.equal(labelTargets.get(id), 1, `expected 1 label for ${id}`);
    descriptionTargets.set(
      describedBy,
      (descriptionTargets.get(describedBy) ?? 0) + 1,
    );
    const matchedDescriptions = collectElements(
      root,
      (n) => n.attrs.id === describedBy,
    );
    assert.equal(
      matchedDescriptions.length,
      1,
      `expected 1 description for ${describedBy}`,
    );
    if (radio.attrs.value === "never-ask") {
      assert.equal(radio.attrs.checked, undefined);
      assert.match(
        textOf(matchedDescriptions[0]),
        /downloads and loads new items/i,
      );
    }
  }
  for (const [descId, count] of descriptionTargets.entries()) {
    assert.equal(count, 1, `description ${descId} must match one control`);
  }

  const legends = collectElements(root, (n) => n.tag === "legend").map(textOf);
  assert.equal(legends.length, 4);
  assert.equal(
    new Set(legends).size,
    4,
    "each group legend must distinguish its subject even with duplicate display names",
  );
  assert.match(legends[0], /belt: Web check \(belt:web-check\)/);
  assert.match(legends[1], /belt: Web check \(belt:docs-check\)/);
  assert.match(legends[2], /skill: Lint \(skill:lint\)/);
  assert.match(legends[3], /skill: Format \(skill:format\)/);

  const page = renderPage(combined);
  assert.match(page, /downloads and loads new items/i);
  assert.match(page, /Current choice: Never ask/);
});

test("reordering forms preserves every form's stable IDs, labels, descriptions, and legend", () => {
  const forward = sampleEntries();
  const reordered = [forward[3], forward[0], forward[2], forward[1]];

  const signaturesByFormId = (entries) => {
    const map = new Map();
    for (const entry of entries) {
      const view = approvalScopeFormView(entry.target, {
        formId: entry.formId,
      });
      map.set(entry.formId, extractFormSignature(view));
    }
    return map;
  };

  const forwardSigs = signaturesByFormId(forward);
  const reorderedSigs = signaturesByFormId(reordered);

  for (const entry of forward) {
    assert.deepEqual(
      reorderedSigs.get(entry.formId),
      forwardSigs.get(entry.formId),
    );
  }

  assert.deepEqual(accessibilityProblems(combineViews(reordered)), []);
});

test("reads each form submission independently as proposals only with no preference writes", () => {
  const entries = sampleEntries();
  const snapshot = structuredClone(entries);
  const combined = combineViews(entries);
  const root = { tag: "root", attrs: {}, children: combined.body };
  const forms = collectElements(root, (n) => n.tag === "form");

  const submitHiddenBySubject = new Map();
  const cancelHiddenBySubject = new Map();
  for (const form of forms) {
    const hidden = readHiddenFields(form);
    const subjectId = hidden.subjectId?.[0];
    if (hidden.action?.[0] === APPROVAL_SCOPE_SUBMIT_ACTION) {
      submitHiddenBySubject.set(subjectId, hidden);
    } else if (hidden.action?.[0] === APPROVAL_SCOPE_CANCEL_ACTION) {
      cancelHiddenBySubject.set(subjectId, hidden);
    }
  }

  const chosenSettings = new Map([
    ["belt:web-check", "one-time-plus-updates"],
    ["belt:docs-check", "one-time"],
    ["skill:lint", "one-time-plus-updates"],
    ["skill:format", "one-time"],
  ]);

  for (const { target } of entries) {
    const hidden = submitHiddenBySubject.get(target.subjectId);
    assert.ok(hidden, `missing submit form for ${target.subjectId}`);
    const setting = chosenSettings.get(target.subjectId);
    const result = submitApprovalScopeForm(
      { ...hidden, setting: [setting] },
      target,
    );

    assert.equal(result.status, "proposed");
    assert.equal(Object.isFrozen(result.proposal), true);
    assert.deepEqual(result.proposal, {
      reviewId: target.reviewId,
      scope: target.scope,
      subjectId: target.subjectId,
      subjectName: target.subjectName,
      previous: target.current,
      setting,
    });
    assert.match(result.message, /no permissions were changed/i);
  }

  // Cross-target submission is rejected as stale.
  const crossResult = submitApprovalScopeForm(
    {
      ...submitHiddenBySubject.get("belt:web-check"),
      setting: ["one-time"],
    },
    entries[1].target,
  );
  assert.equal(crossResult.status, "stale");

  // Skill still refuses never-ask.
  const skillNever = submitApprovalScopeForm(
    {
      ...submitHiddenBySubject.get("skill:lint"),
      setting: ["never-ask"],
    },
    entries[2].target,
  );
  assert.equal(skillNever.status, "invalid");
  assert.match(skillNever.message, /never ask/i);

  // Cancel applies only to its own form and returns no proposal.
  const cancelled = submitApprovalScopeForm(
    cancelHiddenBySubject.get("belt:docs-check"),
    entries[1].target,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.equal("proposal" in cancelled, false);

  assert.deepEqual(entries, snapshot);
});
