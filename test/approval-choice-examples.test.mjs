import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  approvalChoiceFields,
  approvalChoices,
} from "../packages/picker/src/approval-choices.ts";
import {
  approvalChoiceExamplesView,
  buildApprovalChoiceExamples,
} from "../packages/picker/src/approval-choice-examples.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

const allScopes = ["skill", "belt", "provider", "source", "organization"];
const broadScopes = ["belt", "provider", "source", "organization"];

function collectElements(node, predicate, out = []) {
  if (typeof node === "string") return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children) collectElements(child, predicate, out);
  return out;
}

function targetFor(scope, overrides = {}) {
  return {
    scope,
    subjectId: `${scope}:example-target`,
    subjectName: `Example ${scope}`,
    ...overrides,
  };
}

test("rejects invalid targets and mismatched skill identity", () => {
  for (const bad of [
    null,
    undefined,
    [],
    "skill",
    targetFor("unknown"),
    targetFor("skill", { subjectId: "" }),
    targetFor("skill", { subjectId: "   " }),
    targetFor("skill", { subjectName: "" }),
    targetFor("skill", { subjectName: "   " }),
    targetFor("skill", { itemId: "skill:other" }),
    targetFor("belt", { approvedVersion: "" }),
    targetFor("belt", { nextVersion: "   " }),
    targetFor("belt", { approvedVersion: "1.0.0", nextVersion: "1.0.0" }),
    targetFor("belt", { siblingItemId: "" }),
    targetFor("belt", { siblingItemName: "   " }),
  ]) {
    assert.throws(() => buildApprovalChoiceExamples(bad), TypeError);
    assert.throws(() => approvalChoiceExamplesView(bad), TypeError);
  }
});

test("single skill has no sibling scenario, no Never ask option, and matches existing wording", () => {
  const target = targetFor("skill", {
    subjectId: "skill:site-check",
    subjectName: "Site check",
    approvedVersion: "1.0.0",
    nextVersion: "1.1.0",
  });
  const examples = buildApprovalChoiceExamples(target);
  assert.equal(examples.scope, "skill");
  assert.equal(examples.includesSiblingComparison, false);
  assert.equal(examples.approvedVersion, "1.0.0");
  assert.equal(examples.nextVersion, "1.1.0");
  assert.ok(Object.isFrozen(examples));
  assert.ok(Object.isFrozen(examples.rows));

  const expectedChoices = approvalChoices("skill");
  assert.deepEqual(
    examples.rows.map((row) => ({
      setting: row.setting,
      label: row.label,
      sentence: row.sentence,
    })),
    expectedChoices,
  );
  assert.equal(
    examples.rows.some((row) => row.setting === "never-ask"),
    false,
  );

  for (const row of examples.rows) {
    assert.deepEqual(
      row.scenarios.map((scenario) => scenario.scenario),
      ["same-version", "update"],
    );
    assert.equal(
      row.scenarios.some((scenario) => scenario.downloadIncluded),
      false,
    );
  }

  assert.equal(examples.rows[0].scenarios[0].outcome, "allowed");
  assert.equal(examples.rows[0].scenarios[1].outcome, "approval-required");
  assert.equal(examples.rows[1].scenarios[0].outcome, "allowed");
  assert.equal(examples.rows[1].scenarios[1].outcome, "soft-warning");

  assert.match(examples.downloadNote, /not included/i);
  assert.equal(examples.failedCheck.outcome, "paused");
  assert.equal(examples.failedCheck.requiresHumanApproval, true);
  assert.deepEqual(examples.failedCheck.appliesToSettings, [
    "one-time",
    "one-time-plus-updates",
  ]);
});

test("broad scopes include sibling comparison, Never ask download coverage, and separate failed checks", () => {
  for (const scope of broadScopes) {
    const target = targetFor(scope, {
      approvedVersion: "2.0.0",
      nextVersion: "2.1.0",
    });
    const examples = buildApprovalChoiceExamples(target);
    assert.equal(examples.scope, scope);
    assert.equal(examples.includesSiblingComparison, true);
    assert.deepEqual(
      examples.rows.map((row) => ({
        setting: row.setting,
        label: row.label,
        sentence: row.sentence,
      })),
      approvalChoices(scope),
    );

    const bySetting = new Map(examples.rows.map((row) => [row.setting, row]));

    const oneTime = bySetting.get("one-time");
    assert.equal(
      oneTime.scenarios[2].summary,
      `Download: asks before downloading a new item from this ${scope}. Load: asks before loading a new item from this ${scope}.`,
    );
    assert.deepEqual(
      oneTime.scenarios.map((s) => [
        s.scenario,
        s.outcome,
        s.downloadIncluded,
        s.downloadOutcome,
      ]),
      [
        ["same-version", "allowed", false, undefined],
        ["update", "approval-required", false, undefined],
        ["new-sibling", "approval-required", false, "approval-required"],
      ],
    );

    const withUpdates = bySetting.get("one-time-plus-updates");
    assert.equal(
      withUpdates.scenarios[2].summary,
      `Download: asks before downloading a new item from this ${scope}. Load: asks before loading a new item from this ${scope}.`,
    );
    assert.deepEqual(
      withUpdates.scenarios.map((s) => [
        s.scenario,
        s.outcome,
        s.downloadIncluded,
        s.downloadOutcome,
      ]),
      [
        ["same-version", "allowed", false, undefined],
        ["update", "soft-warning", false, undefined],
        ["new-sibling", "approval-required", false, "approval-required"],
      ],
    );

    const neverAsk = bySetting.get("never-ask");
    assert.equal(
      neverAsk.scenarios[2].summary,
      `Download: downloads a new item from this ${scope} without asking again. Load: loads a new item from this ${scope} without asking again.`,
    );
    assert.deepEqual(
      neverAsk.scenarios.map((s) => [
        s.scenario,
        s.outcome,
        s.downloadIncluded,
        s.downloadOutcome,
      ]),
      [
        ["same-version", "allowed", false, undefined],
        ["update", "soft-warning", false, undefined],
        ["new-sibling", "allowed", true, "allowed"],
      ],
    );

    assert.match(examples.downloadNote, /never ask/i);
    assert.match(examples.downloadNote, /download/i);
    assert.match(examples.downloadNote, new RegExp(scope));

    assert.equal(examples.failedCheck.outcome, "paused");
    assert.equal(examples.failedCheck.requiresHumanApproval, true);
    assert.deepEqual(examples.failedCheck.appliesToSettings, [
      "one-time",
      "one-time-plus-updates",
      "never-ask",
    ]);
  }
});

test("rendered view is accessible, separates failed checks, and introduces no interactive or preselected controls", () => {
  for (const scope of allScopes) {
    const target = targetFor(scope);
    const section = approvalChoiceExamplesView(target);
    const view = {
      title: "Approval choices",
      body: [section],
      announcement: null,
    };
    assert.deepEqual(accessibilityProblems(view), []);

    const interactive = collectElements(section, (node) =>
      ["input", "select", "option", "button", "form", "textarea"].includes(
        node.tag,
      ),
    );
    assert.deepEqual(interactive, []);

    const checked = collectElements(
      section,
      (node) => node.attrs.checked === true || node.attrs.selected === true,
    );
    assert.deepEqual(checked, []);

    const html = renderNodes([section]);
    assert.match(html, new RegExp(`These examples use Example ${scope}`));
    const tableEnd = html.indexOf("</table>");
    assert.ok(tableEnd > 0);
    const failedIndex = html.indexOf("Separate from approval:");
    assert.ok(
      failedIndex > tableEnd,
      "failed-check note must be rendered outside the choice table",
    );

    for (const choice of approvalChoices(scope)) {
      assert.ok(html.includes(choice.label));
      assert.ok(html.includes(choice.sentence));
    }

    if (scope === "skill") {
      assert.doesNotMatch(html, /Never ask/);
      assert.doesNotMatch(html, /New item from this skill/);
    } else {
      assert.match(html, new RegExp(`New item from this ${scope}`));
      assert.match(html, /includes downloading and loading new items/i);
      assert.match(html, /Download: asks before downloading/i);
      assert.match(html, /Load: asks before loading/i);
    }
  }
});

test("composes with approvalChoiceFields without preselecting Never ask or adding controls", () => {
  for (const scope of allScopes) {
    const target = targetFor(scope);
    for (const current of [
      null,
      "one-time",
      "one-time-plus-updates",
      "never-ask",
    ]) {
      const fields = approvalChoiceFields(scope, current);
      const examples = approvalChoiceExamplesView(target, { headingLevel: 3 });
      const view = {
        title: "Approval choices",
        body: [
          { tag: "h2", attrs: {}, children: [`Approval for ${scope}`] },
          fields,
          examples,
        ],
        announcement: null,
      };
      assert.deepEqual(accessibilityProblems(view), []);

      const radios = collectElements(
        { tag: "root", attrs: {}, children: view.body },
        (node) => node.tag === "input" && node.attrs.type === "radio",
      );
      assert.equal(radios.length, approvalChoices(scope).length);

      const neverRadio = radios.find(
        (node) => node.attrs.value === "never-ask",
      );
      if (neverRadio) {
        assert.equal(neverRadio.attrs.checked, undefined);
      }
      renderPage(view);
    }
  }
});

test("escapes HTML and strips control characters from display names without mutating input", () => {
  const target = targetFor("organization", {
    subjectName: "Acme\u202e <script>alert(1)</script>",
    siblingItemName: "Helper\u200f <b>item</b>",
  });
  const snapshot = structuredClone(target);
  const examples = buildApprovalChoiceExamples(target);
  const html = renderNodes([approvalChoiceExamplesView(target)]);

  assert.deepEqual(target, snapshot);
  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(html, /\u202e/);
  assert.doesNotMatch(html, /\u200f/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(examples.subjectName, /\u202e/);
});
