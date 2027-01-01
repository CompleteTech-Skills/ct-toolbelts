import assert from "node:assert/strict";
import test from "node:test";
import { compareApprovalSettingImpact } from "../packages/core/src/approval-setting-impact-grid.ts";
import {
  approvalChoiceExamplesView,
  buildApprovalChoiceExamples,
} from "../packages/picker/src/approval-choice-examples.ts";
import {
  approvalChoiceFields,
  approvalChoices,
} from "../packages/picker/src/approval-choices.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

const broadScopes = ["belt", "provider", "source", "organization"];
const allScopes = ["skill", ...broadScopes];

function collectElements(node, predicate, out = []) {
  if (typeof node === "string") return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children) collectElements(child, predicate, out);
  return out;
}

function assertVisibleWarning(view, isContainer, warning) {
  function visit(node, insideContainer) {
    if (typeof node === "string") {
      return insideContainer && node.includes(warning);
    }
    // A descendant cannot undo a hidden ancestor.
    if (
      Object.hasOwn(node.attrs, "hidden") ||
      String(node.attrs["aria-hidden"]).trim().toLowerCase() === "true"
    ) {
      return false;
    }
    const inside = insideContainer || isContainer(node);
    return node.children.some((child) => visit(child, inside));
  }

  assert.ok(
    visit(view, false),
    `Missing visible warning in its container: ${warning}`,
  );
}

function syntheticTarget(scope) {
  if (scope === "skill") {
    return {
      scope,
      subjectId: "skill:sample-existing",
      subjectName: "Sample skill",
      itemId: "skill:sample-existing",
      approvedVersion: "1.0.0",
      nextVersion: "1.1.0",
    };
  }
  return {
    scope,
    subjectId: `${scope}:sample-group`,
    subjectName: `Sample ${scope}`,
    itemId: `skill:${scope}-existing`,
    siblingItemId: `skill:${scope}-added`,
    siblingItemName: `Added ${scope} member`,
    approvedVersion: "1.0.0",
    nextVersion: "1.1.0",
  };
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
        Object.freeze({
          itemId: target.itemId,
          version: target.approvedVersion,
        }),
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
    approvedVersion: target.approvedVersion,
  });
}

function broadSequenceOperations(target) {
  return [
    {
      id: "existing-same-version-load",
      revisionId: "rev-baseline",
      operation: "load",
      itemId: target.itemId,
      currentVersion: target.approvedVersion,
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "existing-update-load",
      revisionId: "rev-simultaneous",
      operation: "load",
      itemId: target.itemId,
      currentVersion: target.nextVersion,
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "new-member-download",
      revisionId: "rev-simultaneous",
      operation: "download",
      itemId: target.siblingItemId,
      currentVersion: target.approvedVersion,
      isNewItem: true,
      scan: "missing",
    },
    {
      id: "new-member-load",
      revisionId: "rev-simultaneous",
      operation: "load",
      itemId: target.siblingItemId,
      currentVersion: target.approvedVersion,
      isNewItem: true,
      scan: "passed",
    },
    {
      id: "existing-failed-scan-load",
      revisionId: "rev-failed-scan",
      operation: "load",
      itemId: target.itemId,
      currentVersion: target.approvedVersion,
      isNewItem: false,
      scan: "failed",
    },
  ];
}

function resultByOperation(cell, operationId) {
  const found = cell.results.find((entry) => entry.operationId === operationId);
  assert.ok(found, `missing result for ${operationId}`);
  return found;
}

function scenarioByKind(row, kind) {
  const found = row.scenarios.find((entry) => entry.scenario === kind);
  assert.ok(found, `missing scenario ${kind} for ${row.setting}`);
  return found;
}

// Derive the copy independently of the example builder used by the view.
function expectedSummary(target, cell, kind) {
  if (kind === "new-sibling") {
    const name = target.siblingItemName;
    const download = resultByOperation(cell, "new-member-download").decision;
    const load = resultByOperation(cell, "new-member-load").decision;
    const downloadText =
      download.outcome === "allowed"
        ? `downloads ${name} without asking again`
        : `asks before downloading ${name}`;
    const loadText =
      load.outcome === "allowed"
        ? `loads ${name} without asking again`
        : `asks before loading ${name}`;
    return `Download: ${downloadText}. Load: ${loadText}.`;
  }

  const prefix = target.scope === "skill" ? "skill" : "existing";
  const { decision } = resultByOperation(cell, `${prefix}-${kind}-load`);
  switch (decision.outcome) {
    case "allowed":
      return "Loads without asking again.";
    case "approval-required":
      return "Asks you to approve first.";
    case "soft-warning":
      return "Loads with a warning, without asking again.";
    default:
      assert.fail(`Unexpected ${kind} load outcome: ${decision.outcome}`);
  }
}

function assertExampleTable(view, target, choices, examples, grid) {
  const columns = [
    ["same-version", `Same version (${target.approvedVersion})`],
    ["update", `Update (${target.nextVersion})`],
  ];
  if (target.scope !== "skill") {
    columns.push(["new-sibling", `New item from this ${target.scope}`]);
  }

  const tables = collectElements(view, (node) => node.tag === "table");
  assert.equal(tables.length, 1);
  const [header, ...rows] = collectElements(
    tables[0],
    (node) => node.tag === "tr",
  );
  assert.ok(header);
  assert.deepEqual(
    header.children.map((cell) => renderNodes([cell])),
    ["Choice", ...columns.map(([, label]) => label)].map(
      (label) => `<th scope="col">${label}</th>`,
    ),
  );
  assert.equal(rows.length, choices.length);

  for (const choice of choices) {
    const expected = examples.rows.find(
      (row) => row.setting === choice.setting,
    );
    const cell = grid.cells.find((entry) => entry.setting === choice.setting);
    assert.ok(expected && cell);
    assert.equal(expected.label, choice.label);
    assert.equal(expected.sentence, choice.sentence);

    const heading = `<th scope="row"><strong>${choice.label}</strong> ${choice.sentence}</th>`;
    const row = rows.find(
      (entry) => renderNodes([entry.children[0]]) === heading,
    );
    assert.ok(row, `missing heading or incorrect sentence for ${choice.label}`);
    const cells = row.children.slice(1);
    assert.equal(cells.length, columns.length);
    for (const [index, [kind, label]] of columns.entries()) {
      const summary = expectedSummary(target, cell, kind);
      const context = `${choice.label} — ${label}`;
      assert.equal(scenarioByKind(expected, kind).summary, summary, context);
      assert.equal(renderNodes([cells[index]]), `<td>${summary}</td>`, context);
    }
  }
}

test("broad scope examples match compareApprovalSettingImpact when a member is added alongside an existing member update", async (t) => {
  for (const scope of broadScopes) {
    await t.test(scope, () => {
      const target = syntheticTarget(scope);
      const examples = buildApprovalChoiceExamples(target);
      const choices = approvalChoices(scope);
      const operations = broadSequenceOperations(target);

      const grid = compareApprovalSettingImpact({
        scope: target.scope,
        scopeId: target.subjectId,
        operations,
        alternatives: choices.map((choice) => ({
          id: choice.setting,
          setting: choice.setting,
          evidence: operations.map((operation) => ({
            operationId: operation.id,
            evidence: evidenceFor(target, choice.setting),
          })),
        })),
      });

      assert.deepEqual(
        examples.rows.map((row) => row.setting),
        ["one-time", "one-time-plus-updates", "never-ask"],
      );
      assert.equal(examples.includesSiblingComparison, true);
      assert.deepEqual(
        grid.cells.map((cell) => cell.setting),
        ["one-time", "one-time-plus-updates", "never-ask"],
      );

      // The first divergence occurs on the simultaneous update of the existing member.
      assert.equal(grid.firstDivergence?.operationId, "existing-update-load");
      assert.equal(grid.firstDivergence?.revisionId, "rev-simultaneous");

      const view = approvalChoiceExamplesView(target);
      assertExampleTable(view, target, choices, examples, grid);
      const rendered = renderNodes([view]);
      assert.ok(rendered.includes(examples.downloadNote));
      assert.match(rendered, /Only Never ask includes downloading and loading/);

      for (const choice of choices) {
        const row = examples.rows.find(
          (entry) => entry.setting === choice.setting,
        );
        const cell = grid.cells.find(
          (entry) => entry.setting === choice.setting,
        );
        const summary = grid.summaries.find(
          (entry) => entry.setting === choice.setting,
        );
        assert.ok(row && cell && summary);

        const sameVersion = scenarioByKind(row, "same-version");
        const update = scenarioByKind(row, "update");
        const newSibling = scenarioByKind(row, "new-sibling");

        const sameResult = resultByOperation(
          cell,
          "existing-same-version-load",
        );
        const updateResult = resultByOperation(cell, "existing-update-load");
        const downloadResult = resultByOperation(cell, "new-member-download");
        const newLoadResult = resultByOperation(cell, "new-member-load");
        const failedResult = resultByOperation(
          cell,
          "existing-failed-scan-load",
        );

        // Existing member baseline.
        assert.equal(sameVersion.outcome, sameResult.decision.outcome);
        assert.equal(
          sameVersion.requiresHumanApproval,
          sameResult.decision.requiresHumanApproval,
        );
        assert.equal(sameVersion.downloadIncluded, false);

        // Existing member version change in the simultaneous revision.
        assert.equal(update.outcome, updateResult.decision.outcome);
        assert.equal(
          update.requiresHumanApproval,
          updateResult.decision.requiresHumanApproval,
        );
        assert.equal(update.reason, updateResult.decision.reason);
        assert.equal(update.downloadIncluded, false);

        // New member download and load tracked separately in the same revision.
        assert.equal(newSibling.outcome, newLoadResult.decision.outcome);
        assert.equal(
          newSibling.requiresHumanApproval,
          newLoadResult.decision.requiresHumanApproval,
        );
        assert.equal(newSibling.reason, newLoadResult.decision.reason);
        assert.equal(
          newSibling.downloadOutcome,
          downloadResult.decision.outcome,
        );
        assert.equal(
          newSibling.downloadIncluded,
          downloadResult.decision.outcome === "allowed",
        );

        // Explanatory sentences align with the impact outcomes.
        if (choice.setting === "one-time") {
          assert.match(row.sentence, /asks again/i);
          assert.equal(updateResult.decision.outcome, "approval-required");
          assert.equal(downloadResult.decision.outcome, "approval-required");
          assert.equal(newLoadResult.decision.outcome, "approval-required");
          assert.equal(summary.questions, 3);
          assert.equal(summary.warnings, 0);
        } else if (choice.setting === "one-time-plus-updates") {
          assert.match(row.sentence, /load with a warning/i);
          assert.match(row.sentence, /asks before anything new/i);
          assert.equal(updateResult.decision.outcome, "soft-warning");
          assert.equal(downloadResult.decision.outcome, "approval-required");
          assert.equal(newLoadResult.decision.outcome, "approval-required");
          assert.equal(summary.questions, 2);
          assert.equal(summary.warnings, 1);
        } else {
          assert.match(row.sentence, /does not ask again/i);
          assert.match(row.sentence, /downloads and loads new items/i);
          assert.equal(updateResult.decision.outcome, "soft-warning");
          assert.equal(downloadResult.decision.outcome, "allowed");
          assert.equal(newLoadResult.decision.outcome, "allowed");
          assert.equal(summary.questions, 0);
          assert.equal(summary.warnings, 1);
        }

        // Failed security checks remain paused across every alternative.
        assert.equal(failedResult.decision.outcome, "paused");
        assert.equal(failedResult.decision.requiresHumanApproval, true);
        assert.equal(summary.pauses, 1);
        assert.equal(
          examples.failedCheck.outcome,
          failedResult.decision.outcome,
        );
        assert.equal(
          examples.failedCheck.requiresHumanApproval,
          failedResult.decision.requiresHumanApproval,
        );
        assert.equal(examples.failedCheck.reason, failedResult.decision.reason);
      }

      assert.deepEqual(examples.failedCheck.appliesToSettings, [
        "one-time",
        "one-time-plus-updates",
        "never-ask",
      ]);
      assert.match(
        rendered,
        /A failed security scan pauses the item regardless of your approval choice\./,
      );
    });
  }
});

test("individual skills present only their two applicable choices and match compareApprovalSettingImpact", () => {
  const target = syntheticTarget("skill");
  const examples = buildApprovalChoiceExamples(target);
  const choices = approvalChoices("skill");
  const operations = [
    {
      id: "skill-same-version-load",
      revisionId: "rev-baseline",
      operation: "load",
      itemId: target.itemId,
      currentVersion: target.approvedVersion,
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "skill-update-load",
      revisionId: "rev-update",
      operation: "load",
      itemId: target.itemId,
      currentVersion: target.nextVersion,
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "skill-failed-scan-load",
      revisionId: "rev-failed-scan",
      operation: "load",
      itemId: target.itemId,
      currentVersion: target.approvedVersion,
      isNewItem: false,
      scan: "failed",
    },
  ];

  assert.deepEqual(
    choices.map((choice) => choice.setting),
    ["one-time", "one-time-plus-updates"],
  );
  assert.deepEqual(
    examples.rows.map((row) => row.setting),
    ["one-time", "one-time-plus-updates"],
  );
  assert.equal(examples.includesSiblingComparison, false);
  assert.equal(
    examples.rows.some((row) => row.setting === "never-ask"),
    false,
  );

  const grid = compareApprovalSettingImpact({
    scope: "skill",
    scopeId: target.subjectId,
    operations,
    alternatives: [
      ...choices.map((choice) => ({
        id: choice.setting,
        setting: choice.setting,
        evidence: operations.map((operation) => ({
          operationId: operation.id,
          evidence: evidenceFor(target, choice.setting),
        })),
      })),
      {
        id: "never-ask-rejected",
        setting: "never-ask",
        evidence: operations.map((operation) => ({
          operationId: operation.id,
          evidence: evidenceFor(target, "never-ask"),
        })),
      },
    ],
  });

  for (const choice of choices) {
    const row = examples.rows.find((entry) => entry.setting === choice.setting);
    const cell = grid.cells.find((entry) => entry.setting === choice.setting);
    assert.ok(row && cell);
    assert.deepEqual(
      row.scenarios.map((scenario) => scenario.scenario),
      ["same-version", "update"],
    );
    assert.equal(
      scenarioByKind(row, "same-version").outcome,
      resultByOperation(cell, "skill-same-version-load").decision.outcome,
    );
    assert.equal(
      scenarioByKind(row, "update").outcome,
      resultByOperation(cell, "skill-update-load").decision.outcome,
    );
    assert.equal(
      resultByOperation(cell, "skill-failed-scan-load").decision.outcome,
      "paused",
    );
  }

  // Policy still rejects never-ask if supplied directly for a single skill.
  const rejectedCell = grid.cells.find(
    (entry) => entry.alternativeId === "never-ask-rejected",
  );
  assert.ok(rejectedCell);
  assert.equal(
    resultByOperation(rejectedCell, "skill-same-version-load").decision.outcome,
    "unverified",
  );
  assert.equal(
    resultByOperation(rejectedCell, "skill-update-load").decision.outcome,
    "unverified",
  );
  assert.equal(
    resultByOperation(rejectedCell, "skill-failed-scan-load").decision.outcome,
    "paused",
  );

  const view = approvalChoiceExamplesView(target);
  assertExampleTable(view, target, choices, examples, grid);
  const renderedExamples = renderNodes([view]);
  const renderedFields = renderNodes([approvalChoiceFields("skill", null)]);
  assert.doesNotMatch(renderedExamples, /Never ask|never-ask/i);
  assert.doesNotMatch(renderedFields, /Never ask|never-ask/i);
  assert.match(renderedExamples, /not included for a single skill/i);
});

test("initial selection never defaults to never-ask and rendered examples stay passive with visible failed checks", async (t) => {
  for (const scope of allScopes) {
    await t.test(scope, () => {
      const target = syntheticTarget(scope);

      // With no saved preference, initial selection defaults to one-time.
      const defaultFields = approvalChoiceFields(scope, null);
      const defaultRadios = collectElements(
        defaultFields,
        (node) => node.tag === "input" && node.attrs.type === "radio",
      );
      const defaultChecked = defaultRadios.filter(
        (node) => node.attrs.checked === true,
      );
      assert.equal(defaultChecked.length, 1);
      assert.equal(defaultChecked[0].attrs.value, "one-time");
      assert.notEqual(defaultChecked[0].attrs.value, "never-ask");

      // Even if the current saved state is never-ask, no radio is preselected.
      const neverAskFields = approvalChoiceFields(scope, "never-ask");
      const neverAskChecked = collectElements(
        neverAskFields,
        (node) =>
          node.tag === "input" &&
          node.attrs.type === "radio" &&
          node.attrs.checked === true,
      );
      assert.equal(neverAskChecked.length, 0);

      // Rendered examples view is strictly passive: no forms or interactive controls.
      const examplesView = approvalChoiceExamplesView(target);
      const interactive = collectElements(examplesView, (node) =>
        ["form", "input", "select", "option", "button"].includes(node.tag),
      );
      assert.deepEqual(interactive, []);

      // Failed security scan note stays visible in both passive examples and fields.
      const pageHtml = renderPage({
        title: `Approval examples for ${target.subjectName}`,
        body: [examplesView],
        announcement: null,
      });
      const exampleWarning =
        "A failed security scan pauses the item regardless of your approval choice.";
      assertVisibleWarning(
        examplesView,
        (node) => node.attrs.role === "note",
        exampleWarning,
      );
      assert.ok(pageHtml.includes(exampleWarning));

      const fieldWarning = "A failed security scan still pauses the item.";
      for (const fields of [
        defaultFields,
        approvalChoiceFields(scope, "one-time"),
        approvalChoiceFields(scope, "one-time-plus-updates"),
        neverAskFields,
      ]) {
        assertVisibleWarning(fields, (node) => node.tag === "p", fieldWarning);
        assert.ok(renderNodes([fields]).includes(fieldWarning));
      }
    });
  }
});
