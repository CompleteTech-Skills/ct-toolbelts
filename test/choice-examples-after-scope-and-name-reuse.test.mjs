import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  approvalChoiceExamplesView,
  buildApprovalChoiceExamples,
} from "../packages/picker/src/approval-choice-examples.ts";
import {
  approvalChoiceFields,
  approvalChoices,
  readApprovalChoice,
} from "../packages/picker/src/approval-choices.ts";
import { approvalCopyPrintableComparisonSection } from "../packages/picker/src/approval-copy-printable-comparison.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

const SHARED_NAME = "Shared Docs";
const APPROVED_VERSION = "1.0.0";
const NEXT_VERSION = "1.1.0";

const NAMESAKE_TARGETS = Object.freeze({
  skill: Object.freeze({
    scope: "skill",
    subjectId: "skill:shared-docs",
    subjectName: SHARED_NAME,
    approvedVersion: APPROVED_VERSION,
    nextVersion: NEXT_VERSION,
    itemId: "skill:shared-docs",
  }),
  provider: Object.freeze({
    scope: "provider",
    subjectId: "provider:shared-docs",
    subjectName: SHARED_NAME,
    approvedVersion: APPROVED_VERSION,
    nextVersion: NEXT_VERSION,
    itemId: "skill:shared-docs",
    siblingItemId: "skill:shared-docs-sibling",
    siblingItemName: "sibling guide",
  }),
  organization: Object.freeze({
    scope: "organization",
    subjectId: "organization:shared-docs",
    subjectName: SHARED_NAME,
    approvedVersion: APPROVED_VERSION,
    nextVersion: NEXT_VERSION,
    itemId: "skill:shared-docs",
    siblingItemId: "skill:shared-docs-sibling",
    siblingItemName: "sibling guide",
  }),
});

const BROADER_SCOPES = ["provider", "organization"];
const ALL_SCOPES = ["skill", "provider", "organization"];

function collectElements(node, predicate, out = []) {
  if (typeof node === "string") return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children) collectElements(child, predicate, out);
  return out;
}

function plainText(html) {
  return html
    .replace(/<\/(?:th|td|tr|p|h1|h2|h3|legend|div|li)>/g, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

function evidenceFor(target, setting) {
  if (setting === "never-ask") {
    return Object.freeze({
      valid: true,
      scope: target.scope,
      scopeId: target.subjectId,
      setting,
      operations: Object.freeze(["load"]),
      observedVersions: Object.freeze([
        Object.freeze({ itemId: target.itemId, version: APPROVED_VERSION }),
      ]),
    });
  }
  return Object.freeze({
    valid: true,
    scope: target.scope,
    scopeId: target.subjectId,
    setting,
    operations: Object.freeze(["load"]),
    itemId: target.itemId,
    approvedVersion: APPROVED_VERSION,
  });
}

function assertReadOnlySection(section) {
  const interactive = collectElements(section, (node) =>
    ["input", "select", "option", "button", "form", "textarea"].includes(
      node.tag,
    ),
  );
  assert.deepEqual(interactive, []);
  const preselected = collectElements(
    section,
    (node) => node.attrs.checked === true || node.attrs.selected === true,
  );
  assert.deepEqual(preselected, []);
}

function assertExampleMatchesTarget(target) {
  const examples = buildApprovalChoiceExamples(target);
  const expectedChoices = approvalChoices(target.scope);
  const isSkill = target.scope === "skill";

  assert.equal(examples.scope, target.scope);
  assert.equal(examples.subjectId, target.subjectId);
  assert.equal(examples.subjectName, SHARED_NAME);
  assert.equal(examples.approvedVersion, APPROVED_VERSION);
  assert.equal(examples.nextVersion, NEXT_VERSION);
  assert.equal(examples.includesSiblingComparison, !isSkill);
  assert.ok(Object.isFrozen(examples));

  assert.deepEqual(
    examples.rows.map((row) => ({
      setting: row.setting,
      label: row.label,
      sentence: row.sentence,
    })),
    expectedChoices,
  );

  if (isSkill) {
    assert.equal(examples.rows.length, 2);
    assert.deepEqual(
      examples.rows.map((row) => row.setting),
      ["one-time", "one-time-plus-updates"],
    );
    assert.match(examples.downloadNote, /not included/i);
  } else {
    assert.equal(examples.rows.length, 3);
    assert.deepEqual(
      examples.rows.map((row) => row.setting),
      ["one-time", "one-time-plus-updates", "never-ask"],
    );
    const neverAskRow = examples.rows.find(
      (row) => row.setting === "never-ask",
    );
    assert.match(
      neverAskRow.sentence,
      new RegExp(`downloads and loads new items from this ${target.scope}\\.`),
    );
    assert.match(
      examples.downloadNote,
      new RegExp(
        `Only Never ask includes downloading and loading new items from this ${target.scope}\\.`,
      ),
    );
  }

  const section = approvalChoiceExamplesView(target, { headingLevel: 3 });
  assertReadOnlySection(section);
  const html = renderNodes([section]);
  const text = plainText(html);

  assert.ok(text.includes(`What happens next time for ${SHARED_NAME}`));
  assert.ok(
    text.includes(
      `version ${APPROVED_VERSION} and an update to ${NEXT_VERSION} for this ${target.scope}.`,
    ),
  );
  for (const choice of expectedChoices) {
    assert.ok(text.includes(choice.label));
    assert.ok(text.includes(choice.sentence));
  }

  if (isSkill) {
    assert.doesNotMatch(text, /Never ask/);
    assert.doesNotMatch(text, /New item from this skill/);
    assert.doesNotMatch(text, /sibling guide/);
  } else {
    assert.match(text, new RegExp(`New item from this ${target.scope}`));
    assert.match(text, /downloads sibling guide without asking again/i);
    assert.match(text, /asks before downloading sibling guide/i);
    assert.match(text, new RegExp(`new items from this ${target.scope}`, "i"));
  }

  const tableEnd = html.indexOf("</table>");
  assert.ok(tableEnd > 0);
  assert.ok(html.indexOf("Separate from approval:") > tableEnd);
  return examples;
}

test("changing namesake subject in both directions keeps scope, identity, choices, and version pair intact", () => {
  const snapshot = structuredClone(NAMESAKE_TARGETS);
  const sequences = [
    ["skill", "provider", "organization"],
    ["organization", "provider", "skill"],
    ["skill", "organization", "provider"],
    ["provider", "skill", "organization"],
    ["provider", "organization", "skill"],
    ["organization", "skill", "provider"],
  ];

  for (const sequence of sequences) {
    let previous = null;
    for (const scope of sequence) {
      const target = NAMESAKE_TARGETS[scope];
      const current = assertExampleMatchesTarget(target);

      const fields = approvalChoiceFields(scope, null, {
        idPrefix: target.subjectId.replace(":", "-"),
        subjectName: target.subjectName,
      });
      const legend = collectElements(fields, (node) => node.tag === "legend");
      assert.equal(legend.length, 1);
      assert.equal(
        legend[0].children[0],
        `Approval for this ${scope}: ${SHARED_NAME}`,
      );

      const radios = collectElements(
        fields,
        (node) => node.tag === "input" && node.attrs.type === "radio",
      );
      assert.equal(radios.length, scope === "skill" ? 2 : 3);
      for (const radio of radios) {
        assert.match(radio.attrs.id, new RegExp(`-${scope}-`));
        if (radio.attrs.value === "never-ask") {
          assert.equal(radio.attrs.checked, undefined);
        }
      }

      const composed = {
        title: `Approval choices for ${SHARED_NAME}`,
        body: [
          { tag: "h2", attrs: {}, children: [`Scope: ${scope}`] },
          fields,
          approvalChoiceExamplesView(target, { headingLevel: 3 }),
        ],
        announcement: null,
      };
      assert.deepEqual(accessibilityProblems(composed), []);
      renderPage(composed);

      if (previous !== null) {
        assert.notEqual(current.scope, previous.scope);
        assert.notEqual(current.subjectId, previous.subjectId);
        assert.equal(current.subjectName, previous.subjectName);
        assert.equal(current.approvedVersion, previous.approvedVersion);
        assert.equal(current.nextVersion, previous.nextVersion);
      }
      previous = current;
    }
  }

  assert.deepEqual(NAMESAKE_TARGETS, snapshot);
});

test("never-ask is never preselected for any namesake scope and is refused for skill", () => {
  for (const scope of ALL_SCOPES) {
    const target = NAMESAKE_TARGETS[scope];
    for (const current of [
      null,
      "one-time",
      "one-time-plus-updates",
      "never-ask",
    ]) {
      const fields = approvalChoiceFields(scope, current, {
        subjectName: target.subjectName,
      });
      const radios = collectElements(
        fields,
        (node) => node.tag === "input" && node.attrs.type === "radio",
      );
      assert.equal(radios.length, scope === "skill" ? 2 : 3);

      const neverRadio = radios.find(
        (node) => node.attrs.value === "never-ask",
      );
      if (scope === "skill") {
        assert.equal(neverRadio, undefined);
      } else {
        assert.ok(neverRadio);
        assert.equal(neverRadio.attrs.checked, undefined);
      }

      const html = renderNodes([fields]);
      if (current === "never-ask") {
        assert.match(html, /Current choice: Never ask/);
      }
    }
  }

  assert.deepEqual(readApprovalChoice({ setting: ["never-ask"] }, "skill"), {
    ok: false,
    message: "Never ask is not available for a skill.",
  });
});

test("printable comparison keeps identical visible names separated by scope in both column orders", () => {
  for (const broaderScope of BROADER_SCOPES) {
    for (const columnOrder of [
      ["skill", "broader"],
      ["broader", "skill"],
    ]) {
      const section = approvalCopyPrintableComparisonSection({
        skillName: SHARED_NAME,
        broaderScope,
        broaderSubjectName: SHARED_NAME,
        columnOrder,
      });
      assertReadOnlySection(section);

      const view = {
        title: "Compare approval choices",
        body: [section],
        announcement: null,
      };
      assert.deepEqual(accessibilityProblems(view), []);

      const rows = collectElements(section, (node) => node.tag === "tr");
      assert.equal(rows.length, 4);

      const skillIndex = columnOrder.indexOf("skill") + 1;
      const broaderIndex = columnOrder.indexOf("broader") + 1;

      assert.equal(
        rows[0].children[skillIndex].children[0],
        `Skill “${SHARED_NAME}”`,
      );
      assert.equal(
        rows[0].children[broaderIndex].children[0],
        `${broaderScope} “${SHARED_NAME}”`,
      );

      const skillChoices = new Map(
        approvalChoices("skill").map((choice) => [choice.setting, choice]),
      );
      const broaderChoices = new Map(
        approvalChoices(broaderScope).map((choice) => [choice.setting, choice]),
      );

      for (const row of rows.slice(1)) {
        const setting = row.children[0].children[0];
        const skillCell = row.children[skillIndex].children[0];
        const broaderCell = row.children[broaderIndex].children[0];

        const expectedSkill = skillChoices.get(setting);
        if (expectedSkill === undefined) {
          assert.equal(skillCell, `Not available for Skill “${SHARED_NAME}”.`);
        } else {
          assert.equal(
            skillCell,
            `${expectedSkill.label}: ${expectedSkill.sentence}`,
          );
        }

        const expectedBroader = broaderChoices.get(setting);
        assert.equal(
          broaderCell,
          `${expectedBroader.label}: ${expectedBroader.sentence}`,
        );
        if (setting === "never-ask") {
          assert.match(
            broaderCell,
            new RegExp(
              `downloads and loads new items from this ${broaderScope}\\.`,
            ),
          );
        }
      }

      const text = plainText(renderNodes([section]));
      assert.match(text, /An update changes a member you already approved/);
      assert.match(
        text,
        /A new member is a separate item that must be downloaded/,
      );
      assert.match(
        text,
        /does not select a choice, save a preference, or change permissions/,
      );
    }
  }
});

test("same-version, updated, and new-sibling scenarios match pure decision rules for every namesake scope", () => {
  for (const scope of ALL_SCOPES) {
    const target = NAMESAKE_TARGETS[scope];
    const examples = buildApprovalChoiceExamples(target);

    for (const row of examples.rows) {
      const evidence = evidenceFor(target, row.setting);

      const sameVersionDecision = decideApproval({
        operation: "load",
        scope,
        scopeId: target.subjectId,
        setting: row.setting,
        itemId: target.itemId,
        currentVersion: APPROVED_VERSION,
        isNewItem: false,
        scan: "passed",
        evidence,
      });
      const sameVersionScenario = row.scenarios.find(
        (scenario) => scenario.scenario === "same-version",
      );
      assert.equal(sameVersionScenario.outcome, sameVersionDecision.outcome);
      assert.equal(
        sameVersionScenario.requiresHumanApproval,
        sameVersionDecision.requiresHumanApproval,
      );
      assert.equal(sameVersionScenario.reason, sameVersionDecision.reason);
      assert.equal(sameVersionScenario.downloadIncluded, false);

      const updateDecision = decideApproval({
        operation: "load",
        scope,
        scopeId: target.subjectId,
        setting: row.setting,
        itemId: target.itemId,
        currentVersion: NEXT_VERSION,
        isNewItem: false,
        scan: "passed",
        evidence,
      });
      const updateScenario = row.scenarios.find(
        (scenario) => scenario.scenario === "update",
      );
      assert.equal(updateScenario.outcome, updateDecision.outcome);
      assert.equal(
        updateScenario.requiresHumanApproval,
        updateDecision.requiresHumanApproval,
      );
      assert.equal(updateScenario.reason, updateDecision.reason);
      assert.equal(updateScenario.downloadIncluded, false);

      const siblingScenario = row.scenarios.find(
        (scenario) => scenario.scenario === "new-sibling",
      );
      if (scope === "skill") {
        assert.equal(siblingScenario, undefined);
      } else {
        const siblingLoad = decideApproval({
          operation: "load",
          scope,
          scopeId: target.subjectId,
          setting: row.setting,
          itemId: target.siblingItemId,
          currentVersion: APPROVED_VERSION,
          isNewItem: true,
          scan: "passed",
          evidence,
        });
        const siblingDownload = decideApproval({
          operation: "download",
          scope,
          scopeId: target.subjectId,
          setting: row.setting,
          itemId: target.siblingItemId,
          currentVersion: APPROVED_VERSION,
          isNewItem: true,
          scan: "missing",
          evidence,
        });
        assert.equal(siblingScenario.outcome, siblingLoad.outcome);
        assert.equal(
          siblingScenario.requiresHumanApproval,
          siblingLoad.requiresHumanApproval,
        );
        assert.equal(siblingScenario.reason, siblingLoad.reason);
        assert.equal(siblingScenario.downloadOutcome, siblingDownload.outcome);
        assert.equal(
          siblingScenario.downloadIncluded,
          siblingDownload.outcome === "allowed",
        );
      }

      const failedDecision = decideApproval({
        operation: "load",
        scope,
        scopeId: target.subjectId,
        setting: row.setting,
        itemId: target.itemId,
        currentVersion: APPROVED_VERSION,
        isNewItem: false,
        scan: "failed",
        evidence,
      });
      assert.equal(examples.failedCheck.outcome, failedDecision.outcome);
      assert.equal(
        examples.failedCheck.requiresHumanApproval,
        failedDecision.requiresHumanApproval,
      );
      assert.equal(examples.failedCheck.reason, failedDecision.reason);
    }
  }

  const skillNeverAsk = decideApproval({
    operation: "load",
    scope: "skill",
    scopeId: NAMESAKE_TARGETS.skill.subjectId,
    setting: "never-ask",
    itemId: NAMESAKE_TARGETS.skill.itemId,
    currentVersion: APPROVED_VERSION,
    isNewItem: false,
    scan: "passed",
  });
  assert.equal(skillNeverAsk.outcome, "unverified");
  assert.equal(skillNeverAsk.requiresHumanApproval, true);
});
