import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { approvalChoiceFields } from "../packages/picker/src/approval-choices.ts";

const scopes = ["skill", "belt", "provider", "source", "organization"];
const operations = ["download", "load"];
const oldVersion = "a".repeat(40);
const changedVersion = "b".repeat(40);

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

function choicesFromField(scope) {
  const field = approvalChoiceFields(scope, null);
  const radios = elements(
    field,
    (node) => node.tag === "input" && node.attrs.type === "radio",
  );
  return radios.map((radio) => {
    const explanation = elements(
      field,
      (node) => node.attrs.id === radio.attrs["aria-describedby"],
    )[0];
    assert.ok(
      explanation,
      `${scope}/${radio.attrs.value} has explanatory copy`,
    );
    return { setting: radio.attrs.value, sentence: textOf(explanation) };
  });
}

function matchingEvidence(scope, scopeId, setting, itemId) {
  const broadGrant = setting === "never-ask";
  return {
    valid: true,
    scope,
    scopeId,
    setting,
    operations: broadGrant ? ["load"] : operations,
    ...(broadGrant
      ? { observedVersions: [{ itemId, version: oldVersion }] }
      : { itemId, approvedVersion: oldVersion }),
  };
}

function decision({ scope, setting, operation, isNewItem }) {
  const itemId = isNewItem
    ? "skill:synthetic-new-item"
    : "skill:synthetic-existing-item";
  const scopeId = scope === "skill" ? itemId : `${scope}:synthetic-scope`;
  return decideApproval({
    operation,
    scope,
    scopeId,
    setting,
    itemId,
    currentVersion: changedVersion,
    isNewItem,
    scan: "passed",
    evidence: matchingEvidence(scope, scopeId, setting, itemId),
  });
}

test("approval field copy matches pure decisions for changed and new items", async (t) => {
  for (const scope of scopes) {
    await t.test(scope, () => {
      const choices = choicesFromField(scope);
      const settings = choices.map((choice) => choice.setting);

      assert.deepEqual(
        settings,
        scope === "skill"
          ? ["one-time", "one-time-plus-updates"]
          : ["one-time", "one-time-plus-updates", "never-ask"],
      );

      const automaticNewDownloadChoices = choices.filter((choice) =>
        /downloads and loads new items/i.test(choice.sentence),
      );
      assert.deepEqual(
        automaticNewDownloadChoices.map((choice) => choice.setting),
        scope === "skill" ? [] : ["never-ask"],
      );

      for (const choice of choices) {
        const changedExpectation =
          choice.setting === "one-time" ? "approval-required" : "soft-warning";
        for (const operation of operations) {
          assert.equal(
            decision({
              scope,
              setting: choice.setting,
              operation,
              isNewItem: false,
            }).outcome,
            changedExpectation,
            `${choice.setting} says: ${choice.sentence} (${operation}, changed existing item)`,
          );

          if (scope !== "skill") {
            assert.equal(
              decision({
                scope,
                setting: choice.setting,
                operation,
                isNewItem: true,
              }).outcome,
              choice.setting === "never-ask" ? "allowed" : "approval-required",
              `${choice.setting} says: ${choice.sentence} (${operation}, new item)`,
            );
          }
        }
      }
    });
  }
});

test("never ask is never selected, including when it was the prior setting", async (t) => {
  for (const scope of scopes) {
    await t.test(scope, () => {
      for (const current of [
        null,
        "one-time",
        "one-time-plus-updates",
        "never-ask",
      ]) {
        const field = approvalChoiceFields(scope, current);
        const checked = elements(
          field,
          (node) =>
            node.tag === "input" &&
            node.attrs.type === "radio" &&
            node.attrs.checked === true,
        );
        assert.ok(
          checked.every((radio) => radio.attrs.value !== "never-ask"),
          `${scope} with prior setting ${current} must not preselect never-ask`,
        );
      }
    });
  }
});
