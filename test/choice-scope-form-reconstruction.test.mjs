import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  approvalChoiceFields,
  approvalChoices,
  readApprovalChoice,
} from "../packages/picker/src/approval-choices.ts";
import {
  APPROVAL_SCOPE_SUBMIT_ACTION,
  approvalScopeFormView,
  submitApprovalScopeForm,
} from "../packages/picker/src/approval-scope-form.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const SHARED_LABEL = "Shared Helper";
const REBUILD_SEQUENCE = [
  {
    step: 1,
    scope: "provider",
    reviewId: "review-seq-1",
    subjectId: "provider:shared-helper",
    subjectName: SHARED_LABEL,
    current: null,
  },
  {
    step: 2,
    scope: "skill",
    reviewId: "review-seq-2",
    subjectId: "skill:shared-helper",
    subjectName: SHARED_LABEL,
    current: "never-ask",
  },
  {
    step: 3,
    scope: "belt",
    reviewId: "review-seq-3",
    subjectId: "belt:shared-helper",
    subjectName: SHARED_LABEL,
    current: "never-ask",
  },
  {
    step: 4,
    scope: "skill",
    reviewId: "review-seq-4",
    subjectId: "skill:shared-helper",
    subjectName: SHARED_LABEL,
    current: null,
  },
];

function collectElements(node, predicate, out = []) {
  if (typeof node === "string") return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children) collectElements(child, predicate, out);
  return out;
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

function getSubmitForm(view) {
  const forms = collectElements(
    { tag: "root", attrs: {}, children: view.body },
    (n) => n.tag === "form",
  );
  for (const form of forms) {
    const hidden = readHiddenFields(form);
    if (hidden.action?.[0] === APPROVAL_SCOPE_SUBMIT_ACTION) {
      return { form, hidden };
    }
  }
  assert.fail("Expected approval submit form");
}

function inspectFieldset(fieldset, scope, current, expectedLegendFragment) {
  assert.equal(fieldset.tag, "fieldset");

  const legends = collectElements(fieldset, (n) => n.tag === "legend");
  assert.equal(legends.length, 1);
  const legendText = legends[0].children.join("");
  assert.ok(
    legendText.includes(`Approval for this ${scope}`),
    `Expected legend to include scope "${scope}", got: ${legendText}`,
  );
  assert.ok(
    legendText.includes(expectedLegendFragment),
    `Expected legend to include "${expectedLegendFragment}", got: ${legendText}`,
  );

  const expectedChoices = approvalChoices(scope);
  const radios = collectElements(
    fieldset,
    (n) => n.tag === "input" && n.attrs.type === "radio",
  );
  assert.equal(radios.length, expectedChoices.length);

  if (scope === "skill") {
    assert.equal(radios.length, 2);
    assert.deepEqual(
      radios.map((r) => r.attrs.value),
      ["one-time", "one-time-plus-updates"],
    );
  } else {
    assert.equal(radios.length, 3);
    assert.deepEqual(
      radios.map((r) => r.attrs.value),
      ["one-time", "one-time-plus-updates", "never-ask"],
    );
  }

  const seenIds = new Set();
  for (let i = 0; i < expectedChoices.length; i += 1) {
    const radio = radios[i];
    const choice = expectedChoices[i];

    assert.equal(radio.attrs.name, "setting");
    assert.equal(radio.attrs.value, choice.setting);
    assert.equal(radio.attrs.required, true);
    assert.equal(typeof radio.attrs.id, "string");
    assert.ok(radio.attrs.id.length > 0);
    assert.equal(seenIds.has(radio.attrs.id), false);
    seenIds.add(radio.attrs.id);

    const labels = collectElements(
      fieldset,
      (n) => n.tag === "label" && n.attrs.for === radio.attrs.id,
    );
    assert.equal(labels.length, 1);
    assert.equal(labels[0].children.join(""), choice.label);

    const noteId = radio.attrs["aria-describedby"];
    assert.equal(typeof noteId, "string");
    assert.ok(noteId.length > 0);
    assert.equal(seenIds.has(noteId), false);
    seenIds.add(noteId);

    const notes = collectElements(fieldset, (n) => n.attrs.id === noteId);
    assert.equal(notes.length, 1);
    const noteText = notes[0].children.join("");
    assert.equal(noteText, choice.sentence);

    if (choice.setting === "never-ask") {
      assert.match(
        noteText,
        new RegExp(`downloads and loads new items from this ${scope}`, "i"),
      );
      assert.notEqual(radio.attrs.checked, true);
    }
  }

  const checked = radios.filter((r) => r.attrs.checked === true);
  if (current === "never-ask") {
    assert.equal(checked.length, 0);
  } else if (current === null) {
    assert.equal(checked.length, 1);
    assert.equal(checked[0].attrs.value, "one-time");
  } else {
    assert.equal(checked.length, 1);
    assert.equal(checked[0].attrs.value, current);
  }

  const html = renderNodes([fieldset]);
  assert.match(html, /A failed security scan still pauses the item\./);
  return {
    radios,
    html,
    radioIds: radios.map((r) => r.attrs.id),
    values: radios.map((r) => r.attrs.value),
  };
}

test("rebuilding choice fields for provider, skill, belt, and skill with the same subject label preserves scope-accurate controls", () => {
  const seenStepIds = new Set();

  for (const target of REBUILD_SEQUENCE) {
    const formId = `step-${target.step}`;
    const fieldset = approvalChoiceFields(target.scope, target.current, {
      idPrefix: formId,
      subjectName: target.subjectName,
    });
    const inspected = inspectFieldset(
      fieldset,
      target.scope,
      target.current,
      SHARED_LABEL,
    );

    for (const id of inspected.radioIds) {
      assert.equal(
        seenStepIds.has(id),
        false,
        `Control ID reused across rebuild: ${id}`,
      );
      seenStepIds.add(id);
    }

    if (target.current === "never-ask") {
      assert.match(inspected.html, /Current choice: Never ask/);
    } else {
      assert.doesNotMatch(inspected.html, /Current choice: Never ask/);
    }

    for (const choice of approvalChoices(target.scope)) {
      const parsed = readApprovalChoice(
        { setting: [choice.setting] },
        target.scope,
      );
      assert.deepEqual(parsed, { ok: true, setting: choice.setting });
    }

    if (target.scope === "skill") {
      const rejectedBroad = readApprovalChoice(
        { setting: ["never-ask"] },
        "skill",
      );
      assert.equal(rejectedBroad.ok, false);
      assert.match(rejectedBroad.message, /never ask is not available/i);
    }
  }
});

test("consecutive approval scope forms using the same subject label reject stale and broad options on skill rebuilds", () => {
  let previousBroadPayload = null;
  let previousBroadScope = null;

  for (const target of REBUILD_SEQUENCE) {
    const formId = `rebuild-${target.step}`;
    const view = approvalScopeFormView(target, { formId });
    assert.deepEqual(accessibilityProblems(view), []);

    const { form, hidden } = getSubmitForm(view);
    const fieldsets = collectElements(form, (n) => n.tag === "fieldset");
    assert.equal(fieldsets.length, 1);

    const inspected = inspectFieldset(
      fieldsets[0],
      target.scope,
      target.current,
      `${SHARED_LABEL} (${target.subjectId})`,
    );

    const pageHtml = renderNodes(view.body);
    assert.match(pageHtml, new RegExp(`Target ID: ${target.subjectId}`));
    assert.match(pageHtml, /does not change permissions/i);

    assert.deepEqual(hidden.reviewId, [target.reviewId]);
    assert.deepEqual(hidden.scope, [target.scope]);
    assert.deepEqual(hidden.subjectId, [target.subjectId]);

    if (target.scope !== "skill") {
      assert.ok(inspected.values.includes("never-ask"));
      previousBroadScope = target.scope;
      previousBroadPayload = { ...hidden, setting: ["never-ask"] };

      const broadParsed = readApprovalChoice(
        { setting: ["never-ask"] },
        target.scope,
      );
      assert.deepEqual(broadParsed, { ok: true, setting: "never-ask" });
      continue;
    }

    // Skill rebuild must offer only the two skill choices and reject prior broad answers.
    assert.deepEqual(inspected.values, ["one-time", "one-time-plus-updates"]);
    assert.ok(previousBroadPayload !== null);
    assert.ok(previousBroadScope !== null);

    const staleSnapshot = structuredClone(previousBroadPayload);
    const staleResult = submitApprovalScopeForm(previousBroadPayload, target);
    assert.equal(staleResult.status, "stale");
    assert.equal("proposal" in staleResult, false);
    assert.match(staleResult.message, /out of date/i);
    assert.deepEqual(previousBroadPayload, staleSnapshot);
    assert.deepEqual(accessibilityProblems(staleResult.view), []);

    // Reading the broad value directly against the skill scope fails even without stale bindings.
    const parsedAgainstSkill = readApprovalChoice(
      { setting: previousBroadPayload.setting },
      "skill",
    );
    assert.equal(parsedAgainstSkill.ok, false);
    assert.match(parsedAgainstSkill.message, /never ask is not available/i);

    // Submitting never-ask with the current skill binding is still refused.
    const invalidBroadPayload = { ...hidden, setting: ["never-ask"] };
    const invalidSnapshot = structuredClone(invalidBroadPayload);
    const invalidResult = submitApprovalScopeForm(invalidBroadPayload, target);
    assert.equal(invalidResult.status, "invalid");
    assert.equal("proposal" in invalidResult, false);
    assert.match(invalidResult.message, /never ask is not available/i);
    assert.deepEqual(invalidBroadPayload, invalidSnapshot);
    assert.deepEqual(accessibilityProblems(invalidResult.view), []);

    // Active skill form accepts only one-time and one-time-plus-updates as proposals.
    for (const allowed of ["one-time", "one-time-plus-updates"]) {
      const proposalResult = submitApprovalScopeForm(
        { ...hidden, setting: [allowed] },
        target,
      );
      assert.equal(proposalResult.status, "proposed");
      assert.equal(proposalResult.proposal.scope, "skill");
      assert.equal(proposalResult.proposal.subjectName, SHARED_LABEL);
      assert.equal(proposalResult.proposal.subjectId, target.subjectId);
      assert.equal(proposalResult.proposal.setting, allowed);
      assert.ok(Object.isFrozen(proposalResult.proposal));
      assert.match(proposalResult.message, /no permissions were changed/i);
    }
  }
});

test("never ask is never preselected across repeated rebuilds regardless of prior saved setting", () => {
  const settings = [null, "one-time", "one-time-plus-updates", "never-ask"];

  for (const target of REBUILD_SEQUENCE) {
    for (const current of settings) {
      const fieldset = approvalChoiceFields(target.scope, current, {
        idPrefix: `preselect-${target.step}-${current ?? "none"}`,
        subjectName: SHARED_LABEL,
      });
      const radios = collectElements(
        fieldset,
        (n) => n.tag === "input" && n.attrs.type === "radio",
      );
      const neverAskRadio = radios.find((r) => r.attrs.value === "never-ask");
      if (target.scope === "skill") {
        assert.equal(neverAskRadio, undefined);
      } else {
        assert.ok(neverAskRadio);
        assert.notEqual(neverAskRadio.attrs.checked, true);
      }
      if (current === "never-ask") {
        assert.equal(radios.filter((r) => r.attrs.checked === true).length, 0);
      }
    }
  }
});
