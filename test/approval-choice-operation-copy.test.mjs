import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  approvalChoiceOperationCopy,
  buildApprovalChoiceOperationCopy,
} from "../packages/picker/src/approval-choice-operation-copy.ts";
import { approvalChoices } from "../packages/picker/src/approval-choices.ts";
import { approvalScopeFormView } from "../packages/picker/src/approval-scope-form.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const ops = ["search", "download", "load"];
const scopes = ["skill", "belt"];
const target = (scope) => ({
  scope,
  subjectId: `${scope}:demo`,
  subjectName: "Demo",
});

function settings(preview) {
  return Object.fromEntries(preview.rows.map((row) => [row.setting, row]));
}

test("previews only supplied operations for existing, updated, and new members", () => {
  for (const scope of scopes) {
    for (const selected of [
      ["search"],
      ["download"],
      ["load"],
      ["search", "download"],
      ["search", "load"],
      ["download", "load"],
      ["search", "download", "load"],
    ]) {
      const preview = buildApprovalChoiceOperationCopy({
        target: target(scope),
        operations: selected,
      });
      assert.deepEqual(preview.operations, selected);
      assert.deepEqual(
        preview.rows.map((row) => row.setting),
        approvalChoices(scope).map((choice) => choice.setting),
      );
      assert.deepEqual(
        preview.rows[0].scenarios.map((scenario) => scenario.id),
        ["existing-version", "update", "new-member"],
      );
      for (const row of preview.rows) {
        assert.equal(row.scenarios.length, 3);
        for (const scenario of row.scenarios) {
          const expected =
            row.setting === "never-ask" &&
            scope !== "skill" &&
            selected.includes("load") &&
            !selected.includes("download") &&
            scenario.id === "new-member"
              ? [...selected, "download"]
              : selected;
          assert.deepEqual(
            scenario.actions.map((action) => action.operation),
            expected,
          );
        }
      }
      assert.ok(Object.isFrozen(preview));
    }
  }
});

test("single operation choices state when an action still needs a question", () => {
  const loadOnly = buildApprovalChoiceOperationCopy({
    target: target("belt"),
    operations: ["load"],
  });
  const bySetting = settings(loadOnly);
  assert.equal(
    bySetting["one-time"].scenarios[1].actions[0].requiresQuestion,
    true,
  );
  assert.equal(
    bySetting["one-time-plus-updates"].scenarios[1].actions[0].requiresQuestion,
    false,
  );
  assert.equal(
    bySetting["never-ask"].scenarios[2].actions[0].requiresQuestion,
    false,
  );

  const searchOnly = buildApprovalChoiceOperationCopy({
    target: target("belt"),
    operations: ["search"],
  });
  assert.equal(
    settings(searchOnly)["never-ask"].scenarios[2].actions[0].requiresQuestion,
    false,
  );
  const downloadOnly = buildApprovalChoiceOperationCopy({
    target: target("belt"),
    operations: ["download"],
  });
  assert.equal(
    settings(downloadOnly)["one-time"].scenarios[2].actions[0].requiresQuestion,
    true,
  );
  assert.equal(
    settings(downloadOnly)["never-ask"].scenarios[2].actions[0]
      .requiresQuestion,
    false,
  );
});

test("broad never-ask load includes the new member download consequence", () => {
  const preview = buildApprovalChoiceOperationCopy({
    target: target("provider"),
    operations: ["load"],
  });
  const neverAsk = settings(preview)["never-ask"];
  const newcomer = neverAsk.scenarios.find(
    (scenario) => scenario.id === "new-member",
  );
  assert.deepEqual(
    newcomer.actions.map((action) => [
      action.operation,
      action.requiresQuestion,
    ]),
    [
      ["load", false],
      ["download", false],
    ],
  );
  assert.match(newcomer.summary, /new member is downloaded/i);
});

test("rejects invalid or empty operation subsets", () => {
  for (const operations of [[], ["bogus"], ["load", "load"], ["unload"]]) {
    assert.throws(
      () =>
        buildApprovalChoiceOperationCopy({
          target: target("belt"),
          operations,
        }),
      TypeError,
    );
  }
});

test("rejects version identifiers that would change during display cleaning", () => {
  assert.throws(
    () =>
      buildApprovalChoiceOperationCopy({
        target: {
          ...target("belt"),
          approvedVersion: "v1",
          nextVersion: "v1\n",
        },
        operations: ["load"],
      }),
    /nextVersion must not contain control characters/,
  );
});

test("rendering is accessible, read only, and returning to skill omits Never ask", () => {
  const view = approvalChoiceOperationCopy({
    target: target("belt"),
    operations: ["load"],
  });
  assert.deepEqual(
    accessibilityProblems({
      title: "Preview",
      body: [view],
      announcement: null,
    }),
    [],
  );
  const html = renderNodes([view]);
  assert.match(html, /Never ask/);
  assert.match(html, /new member is downloaded/i);
  assert.doesNotMatch(html, /<input|<button|<form/);

  const skill = approvalChoiceOperationCopy({
    target: target("skill"),
    operations: ["load"],
  });
  assert.doesNotMatch(renderNodes([skill]), /Never ask/);
  const form = approvalScopeFormView({
    ...target("skill"),
    reviewId: "review",
    current: null,
  });
  const formHtml = renderNodes(form.body);
  assert.doesNotMatch(formHtml, /Never ask/);
  assert.match(formHtml, /One time is selected as a starting point/);
  const startingRadios = [];
  const visit = (node) => {
    if (typeof node === "string") return;
    if (node.tag === "input" && node.attrs.type === "radio")
      startingRadios.push(node);
    for (const child of node.children) visit(child);
  };
  for (const node of form.body) visit(node);
  assert.equal(
    startingRadios.filter((radio) => radio.attrs.checked === true).length,
    1,
  );
  assert.equal(
    startingRadios.find((radio) => radio.attrs.checked === true).attrs.value,
    "one-time",
  );
});
