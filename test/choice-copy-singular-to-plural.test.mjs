import test from "node:test";
import assert from "node:assert/strict";
import { approvalChoices } from "../packages/picker/src/approval-choices.ts";
import { approvalChoiceExamplesView } from "../packages/picker/src/approval-choice-examples.ts";
import { approvalScopeFormView } from "../packages/picker/src/approval-scope-form.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const ORIGINAL_SKILL = {
  id: "skill:field-notes",
  name: "Field notes",
};
const ADDED_SKILL = {
  id: "skill:route-planner",
  name: "Route planner",
};
const SCOPES = ["skill", "belt", "provider"];

function elements(node, predicate, found = []) {
  if (typeof node === "string") return found;
  if (predicate(node)) found.push(node);
  for (const child of node.children) elements(child, predicate, found);
  return found;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

function renderState(scope, members, revision) {
  const target = {
    reviewId: `review-${scope}-${revision}`,
    scope,
    subjectId:
      scope === "skill" ? ORIGINAL_SKILL.id : `${scope}:field-notes-collection`,
    subjectName:
      scope === "skill"
        ? ORIGINAL_SKILL.name
        : scope === "belt"
          ? "Field notes belt"
          : "Field notes provider",
    current: "one-time",
  };
  const exampleTarget = {
    scope,
    subjectId: target.subjectId,
    subjectName: target.subjectName,
    itemId: ORIGINAL_SKILL.id,
    siblingItemId: ADDED_SKILL.id,
    siblingItemName: ADDED_SKILL.name,
  };
  const before = structuredClone({ target, members, exampleTarget });
  const form = approvalScopeFormView(target);
  const examples = approvalChoiceExamplesView(exampleTarget);
  const formRoot = { tag: "root", attrs: {}, children: form.body };
  const formText = renderNodes(form.body);
  const exampleText = renderNodes([examples]);
  const radios = elements(
    formRoot,
    (node) => node.tag === "input" && node.attrs.type === "radio",
  );
  const checked = radios
    .filter((radio) => radio.attrs.checked === true)
    .map((radio) => radio.attrs.value);
  const descriptions = elements(
    formRoot,
    (node) => node.tag === "p" && typeof node.attrs.id === "string",
  ).map(textOf);

  assert.deepEqual({ target, members, exampleTarget }, before);
  return { formText, exampleText, radios, checked, descriptions };
}

function assertRenderedScope(state, scope, memberCount) {
  const choices = approvalChoices(scope);
  const expectedCount = scope === "skill" ? 2 : 3;
  assert.equal(
    state.radios.length,
    expectedCount,
    `${scope}, ${memberCount} member(s)`,
  );
  assert.deepEqual(
    state.radios.map((radio) => radio.attrs.value),
    choices.map((choice) => choice.setting),
  );
  assert.deepEqual(state.checked, ["one-time"]);

  for (const choice of choices) {
    assert.ok(state.formText.includes(choice.label));
    assert.ok(state.formText.includes(choice.sentence));
    assert.ok(state.exampleText.includes(choice.label));
    assert.ok(state.exampleText.includes(choice.sentence));
  }

  if (scope === "skill") {
    assert.doesNotMatch(state.formText, /Never ask/);
    assert.match(
      state.exampleText,
      /Downloads of other skills are not included/i,
    );
    assert.doesNotMatch(state.exampleText, /New item from this skill/);
  } else {
    assert.match(state.formText, /Never ask/);
    assert.match(state.formText, /downloads and loads new items from this/);
    assert.match(state.exampleText, /New item from this/);
    assert.match(
      state.exampleText,
      /Only Never ask includes downloading and loading new items/,
    );
    assert.match(
      state.exampleText,
      /downloads Route planner without asking again/i,
    );
  }
}

test("copy stays clear as one skill sits alone, joins a second member, then returns to one", () => {
  const states = new Map();
  const phases = [
    { name: "single member", members: [ORIGINAL_SKILL] },
    { name: "second member appears", members: [ORIGINAL_SKILL, ADDED_SKILL] },
    { name: "second member disappears", members: [ORIGINAL_SKILL] },
  ];

  for (const [index, phase] of phases.entries()) {
    assert.equal(phase.members.length, index === 1 ? 2 : 1);
    for (const scope of SCOPES) {
      const state = renderState(scope, phase.members, `${index}`);
      assertRenderedScope(state, scope, phase.members.length);
      states.set(`${phase.name}:${scope}`, state);
    }
  }

  const singleSkill = states.get("single member:skill");
  const expandedSkill = states.get("second member appears:skill");
  const returnedSkill = states.get("second member disappears:skill");
  const expandedBelt = states.get("second member appears:belt");
  const expandedProvider = states.get("second member appears:provider");

  // One current member in any scope still produces different future coverage:
  // only the belt and provider can include the second member's download.
  assert.equal(singleSkill.radios.length, 2);
  assert.equal(expandedSkill.radios.length, 2);
  assert.equal(returnedSkill.radios.length, 2);
  assert.equal(expandedBelt.radios.length, 3);
  assert.equal(expandedProvider.radios.length, 3);
  assert.match(expandedBelt.exampleText, /New item from this belt/);
  assert.match(expandedProvider.exampleText, /New item from this provider/);

  for (const broader of [expandedBelt, expandedProvider]) {
    const widest = broader.radios.find(
      (radio) => radio.attrs.value === "never-ask",
    );
    assert.ok(widest);
    assert.equal(widest.attrs.checked, undefined);
    assert.match(
      broader.formText,
      /Never ask[\s\S]*downloads and loads new items/,
    );
  }

  // Returning from either wider scope to the original skill restores the
  // singular copy and leaves the unavailable broad choice out entirely.
  for (const scope of ["belt", "provider"]) {
    const wider = states.get(`second member appears:${scope}`);
    assert.equal(wider.radios.length, 3);
    assert.equal(returnedSkill.radios.length, 2);
    assert.match(returnedSkill.formText, /One time plus updates/);
    assert.doesNotMatch(returnedSkill.formText, /Never ask/);
    assert.match(
      returnedSkill.exampleText,
      /Downloads of other skills are not included/i,
    );
  }
});
