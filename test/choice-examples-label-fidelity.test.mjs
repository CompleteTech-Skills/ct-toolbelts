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
import { approvalScopeFormView } from "../packages/picker/src/approval-scope-form.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

const allScopes = ["skill", "belt", "provider", "source", "organization"];
const broadScopes = ["belt", "provider", "source", "organization"];

const SHARED_PREFIX =
  "workspace-security-compliance-reporting-automation-toolkit-release-";

function collectElements(node, predicate, out = []) {
  if (typeof node === "string") return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children) collectElements(child, predicate, out);
  return out;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function similarTarget(scope, overrides = {}) {
  const namePrefix = `Workspace Security Compliance Reporting Automation Toolkit ${scope} `;
  const idBase = `${SHARED_PREFIX}${scope}-`;
  return {
    scope,
    subjectId: `${idBase}enclosing`,
    subjectName: `${namePrefix}enclosing`,
    approvedVersion: "1.0.0-candidate.0001",
    nextVersion: "1.0.0-candidate.0002",
    ...(scope === "skill"
      ? {}
      : {
          itemId: `${idBase}current`,
          siblingItemId: `${idBase}sibling`,
          siblingItemName: `${namePrefix}sibling`,
        }),
    ...overrides,
  };
}

function formTargetFrom(exampleTarget, current, reviewIndex = 0) {
  return {
    reviewId: `review-label-fidelity-${exampleTarget.scope}-${reviewIndex}`,
    scope: exampleTarget.scope,
    subjectId: exampleTarget.subjectId,
    subjectName: exampleTarget.subjectName,
    current,
  };
}

test("single skill with long shared prefix keeps its identity and has no third setting", () => {
  const target = similarTarget("skill", {
    subjectId: `${SHARED_PREFIX}skill-alpha`,
    subjectName:
      "Workspace Security Compliance Reporting Automation Toolkit skill-alpha",
    approvedVersion: "2.3.4-build.0011",
    nextVersion: "2.3.4-build.0012",
  });

  const examples = buildApprovalChoiceExamples(target);
  assert.equal(examples.scope, "skill");
  assert.equal(examples.subjectId, target.subjectId);
  assert.equal(examples.subjectName, target.subjectName);
  assert.equal(examples.approvedVersion, target.approvedVersion);
  assert.equal(examples.nextVersion, target.nextVersion);
  assert.equal(examples.includesSiblingComparison, false);

  assert.equal(examples.rows.length, 2);
  assert.deepEqual(
    examples.rows.map((row) => row.setting),
    ["one-time", "one-time-plus-updates"],
  );
  assert.equal(
    examples.rows.some((row) => row.setting === "never-ask"),
    false,
  );
  assert.equal(approvalChoices("skill").length, 2);

  for (const row of examples.rows) {
    assert.deepEqual(
      row.scenarios.map((s) => s.scenario),
      ["same-version", "update"],
    );
    assert.equal(
      row.scenarios[0].label,
      `Same version (${target.approvedVersion})`,
    );
    assert.equal(row.scenarios[1].label, `Update (${target.nextVersion})`);
    assert.equal(
      row.scenarios.some((s) => s.downloadIncluded),
      false,
    );
  }

  assert.equal(examples.rows[0].scenarios[0].outcome, "allowed");
  assert.equal(examples.rows[0].scenarios[1].outcome, "approval-required");
  assert.equal(examples.rows[1].scenarios[0].outcome, "allowed");
  assert.equal(examples.rows[1].scenarios[1].outcome, "soft-warning");
  assert.match(examples.downloadNote, /not included/i);

  const examplesSection = approvalChoiceExamplesView(target);
  const examplesHtml = renderNodes([examplesSection]);
  assert.ok(examplesHtml.includes(target.subjectName));
  assert.ok(examplesHtml.includes(target.approvedVersion));
  assert.ok(examplesHtml.includes(target.nextVersion));
  assert.doesNotMatch(examplesHtml, /Never ask/);
  assert.doesNotMatch(examplesHtml, /New item from this skill/);

  for (const current of [
    null,
    "one-time",
    "one-time-plus-updates",
    "never-ask",
  ]) {
    const formView = approvalScopeFormView(formTargetFrom(target, current));
    assert.deepEqual(accessibilityProblems(formView), []);
    const radios = collectElements(
      { tag: "root", attrs: {}, children: formView.body },
      (node) => node.tag === "input" && node.attrs.type === "radio",
    );
    assert.equal(radios.length, 2);
    assert.equal(
      radios.some((node) => node.attrs.value === "never-ask"),
      false,
    );
    const formHtml = renderPage(formView);
    assert.ok(formHtml.includes(target.subjectName));
    assert.ok(formHtml.includes(target.subjectId));
  }
});

test("broad scopes identify the enclosing scope and sibling distinctly across long shared prefixes", () => {
  for (const scope of broadScopes) {
    const target = similarTarget(scope);
    const examples = buildApprovalChoiceExamples(target);

    assert.equal(examples.scope, scope);
    assert.equal(examples.subjectId, target.subjectId);
    assert.equal(examples.subjectName, target.subjectName);
    assert.equal(examples.approvedVersion, target.approvedVersion);
    assert.equal(examples.nextVersion, target.nextVersion);
    assert.equal(examples.includesSiblingComparison, true);

    assert.deepEqual(
      examples.rows.map((row) => row.setting),
      ["one-time", "one-time-plus-updates", "never-ask"],
    );

    const bySetting = new Map(examples.rows.map((row) => [row.setting, row]));

    for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
      const row = bySetting.get(setting);
      assert.deepEqual(
        row.scenarios.map((s) => s.scenario),
        ["same-version", "update", "new-sibling"],
      );
      assert.equal(
        row.scenarios[0].label,
        `Same version (${target.approvedVersion})`,
      );
      assert.equal(row.scenarios[1].label, `Update (${target.nextVersion})`);
      assert.equal(row.scenarios[2].label, `New item from this ${scope}`);
      assert.notEqual(row.scenarios[1].label, row.scenarios[2].label);

      const siblingSummary = row.scenarios[2].summary;
      assert.ok(
        siblingSummary.includes(target.siblingItemName),
        `expected sibling name in ${scope}/${setting} summary`,
      );
      assert.equal(
        siblingSummary.includes(target.subjectName),
        false,
        `sibling summary must not substitute enclosing scope name for ${scope}/${setting}`,
      );
      assert.match(siblingSummary, /Download:/);
      assert.match(siblingSummary, /Load:/);
    }

    const oneTimeSibling = bySetting.get("one-time").scenarios[2];
    assert.equal(oneTimeSibling.downloadIncluded, false);
    assert.equal(oneTimeSibling.downloadOutcome, "approval-required");
    assert.equal(oneTimeSibling.outcome, "approval-required");
    assert.match(oneTimeSibling.summary, /asks before downloading/i);
    assert.match(oneTimeSibling.summary, /asks before loading/i);

    const updatesSibling = bySetting.get("one-time-plus-updates").scenarios[2];
    assert.equal(updatesSibling.downloadIncluded, false);
    assert.equal(updatesSibling.downloadOutcome, "approval-required");
    assert.equal(updatesSibling.outcome, "approval-required");
    assert.match(updatesSibling.summary, /asks before downloading/i);
    assert.match(updatesSibling.summary, /asks before loading/i);

    const neverAskRow = bySetting.get("never-ask");
    assert.match(neverAskRow.sentence, /downloads and loads new items/i);
    assert.match(neverAskRow.sentence, new RegExp(scope));
    const neverAskSibling = neverAskRow.scenarios[2];
    assert.equal(neverAskSibling.downloadIncluded, true);
    assert.equal(neverAskSibling.downloadOutcome, "allowed");
    assert.equal(neverAskSibling.outcome, "allowed");
    assert.match(neverAskSibling.summary, /downloads .+ without asking again/i);
    assert.match(neverAskSibling.summary, /loads .+ without asking again/i);

    assert.match(examples.downloadNote, /Never ask/);
    assert.match(examples.downloadNote, /downloading and loading new items/i);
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

test("rendered forms and examples preserve full names and keep Never ask unselected", () => {
  for (const scope of allScopes) {
    const target = similarTarget(scope);
    const examplesView = approvalChoiceExamplesView(target, {
      headingLevel: 3,
    });

    const interactiveInExamples = collectElements(examplesView, (node) =>
      ["input", "select", "option", "button", "form", "textarea"].includes(
        node.tag,
      ),
    );
    assert.deepEqual(interactiveInExamples, []);

    const checkedInExamples = collectElements(
      examplesView,
      (node) => node.attrs.checked === true || node.attrs.selected === true,
    );
    assert.deepEqual(checkedInExamples, []);

    const examplesHtml = renderNodes([examplesView]);
    assert.match(
      examplesHtml,
      new RegExp(
        `What happens next time for ${escapeRegExp(target.subjectName)}`,
      ),
    );
    assert.match(
      examplesHtml,
      new RegExp(`These examples use ${escapeRegExp(target.subjectName)}`),
    );
    assert.ok(examplesHtml.includes(target.approvedVersion));
    assert.ok(examplesHtml.includes(target.nextVersion));

    if (scope !== "skill") {
      assert.ok(examplesHtml.includes(target.siblingItemName));
      assert.match(examplesHtml, new RegExp(`New item from this ${scope}`));
    }

    const states = [null, "one-time", "one-time-plus-updates", "never-ask"];
    for (let i = 0; i < states.length; i += 1) {
      const current = states[i];
      const formView = approvalScopeFormView(
        formTargetFrom(target, current, i),
      );
      const combinedView = {
        title: formView.title,
        body: [...formView.body, examplesView],
        announcement: formView.announcement,
      };
      assert.deepEqual(accessibilityProblems(combinedView), []);

      const radios = collectElements(
        { tag: "root", attrs: {}, children: formView.body },
        (node) => node.tag === "input" && node.attrs.type === "radio",
      );
      assert.equal(radios.length, approvalChoices(scope).length);

      const neverRadio = radios.find(
        (node) => node.attrs.value === "never-ask",
      );
      if (scope === "skill") {
        assert.equal(neverRadio, undefined);
      } else {
        assert.ok(neverRadio);
        assert.equal(neverRadio.attrs.checked, undefined);
      }

      const checkedRadios = radios.filter(
        (node) => node.attrs.checked === true,
      );
      if (current === null) {
        assert.deepEqual(
          checkedRadios.map((node) => node.attrs.value),
          ["one-time"],
        );
      } else if (current === "never-ask") {
        assert.deepEqual(checkedRadios, []);
      } else {
        assert.deepEqual(
          checkedRadios.map((node) => node.attrs.value),
          [current],
        );
      }

      const rendered = renderPage(combinedView);
      assert.ok(rendered.includes(target.subjectName));
      assert.ok(rendered.includes(target.subjectId));
      assert.match(
        rendered,
        /does not change permissions/i,
        "form must state it does not change permissions",
      );

      // Direct fieldset helper check for parity with the rendered form.
      const standaloneFieldset = approvalChoiceFields(scope, current);
      const standaloneNever = collectElements(
        standaloneFieldset,
        (node) => node.tag === "input" && node.attrs.value === "never-ask",
      );
      for (const radio of standaloneNever) {
        assert.equal(radio.attrs.checked, undefined);
      }
    }
  }
});

test("single-character trailing differences still distinguish update from new sibling", () => {
  for (const scope of broadScopes) {
    const base = `${SHARED_PREFIX}${scope}-entry-`;
    const target = similarTarget(scope, {
      subjectId: `${base}0`,
      subjectName: `${base}0`,
      itemId: `${base}1`,
      siblingItemId: `${base}2`,
      siblingItemName: `${base}2`,
      approvedVersion: "3.4.5-rc.1",
      nextVersion: "3.4.5-rc.2",
    });

    const examples = buildApprovalChoiceExamples(target);
    const bySetting = new Map(examples.rows.map((row) => [row.setting, row]));

    const updates = bySetting.get("one-time-plus-updates");
    assert.equal(updates.scenarios[1].scenario, "update");
    assert.equal(updates.scenarios[1].outcome, "soft-warning");
    assert.equal(updates.scenarios[1].downloadIncluded, false);
    assert.equal(updates.scenarios[2].scenario, "new-sibling");
    assert.equal(updates.scenarios[2].outcome, "approval-required");
    assert.equal(updates.scenarios[2].downloadIncluded, false);
    assert.ok(updates.scenarios[2].summary.includes(`${base}2`));
    assert.equal(updates.scenarios[2].summary.includes(`${base}0`), false);

    const neverAsk = bySetting.get("never-ask");
    assert.equal(neverAsk.scenarios[1].scenario, "update");
    assert.equal(neverAsk.scenarios[1].outcome, "soft-warning");
    assert.equal(neverAsk.scenarios[1].downloadIncluded, false);
    assert.equal(neverAsk.scenarios[2].scenario, "new-sibling");
    assert.equal(neverAsk.scenarios[2].outcome, "allowed");
    assert.equal(neverAsk.scenarios[2].downloadIncluded, true);
    assert.ok(neverAsk.scenarios[2].summary.includes(`${base}2`));
    assert.equal(neverAsk.scenarios[2].summary.includes(`${base}0`), false);

    const html = renderNodes([approvalChoiceExamplesView(target)]);
    assert.ok(html.includes(`${base}0`));
    assert.ok(html.includes(`${base}2`));
    assert.ok(html.includes("3.4.5-rc.1"));
    assert.ok(html.includes("3.4.5-rc.2"));
  }
});

test("synthetic inputs remain unmutated and read-only across examples and forms", () => {
  for (const scope of allScopes) {
    const target = Object.freeze(similarTarget(scope));
    const formTarget = Object.freeze(formTargetFrom(target, null));
    const targetBefore = structuredClone(target);
    const formBefore = structuredClone(formTarget);

    const examples = buildApprovalChoiceExamples(target);
    const examplesView = approvalChoiceExamplesView(target);
    const formView = approvalScopeFormView(formTarget);

    assert.deepEqual(target, targetBefore);
    assert.deepEqual(formTarget, formBefore);
    assert.ok(Object.isFrozen(examples));
    assert.ok(Object.isFrozen(examples.rows));
    assert.ok(Object.isFrozen(examples.failedCheck));
    assert.ok(renderNodes([examplesView]).length > 0);
    assert.ok(renderPage(formView).length > 0);
  }
});
