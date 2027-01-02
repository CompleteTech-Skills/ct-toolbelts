import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { reviewApprovalConflictBetweenOperations } from "../packages/core/src/approval-conflict-between-operations.ts";
import {
  approvalChoiceFields,
  readApprovalChoice,
} from "../packages/picker/src/approval-choices.ts";

const ALL_SCOPES = ["skill", "belt", "provider", "source", "organization"];
const WIDER_SCOPES = ["belt", "provider", "source", "organization"];
const V1 = "a".repeat(40);
const V2 = "b".repeat(40);

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
  return value;
}

function walkElements(node, visit) {
  if (!node || typeof node === "string") return;
  visit(node);
  for (const child of node.children ?? []) {
    walkElements(child, visit);
  }
}

function textContent(node) {
  if (!node) return "";
  if (typeof node === "string") return node;
  return (node.children ?? []).map(textContent).join("");
}

/** Read rendered radio inputs, labels, sentences, and notes from approvalChoiceFields. */
function extractRenderedChoices(fieldset) {
  const byId = new Map();
  const paragraphs = [];
  const inputs = [];
  const labels = new Map();

  walkElements(fieldset, (node) => {
    if (typeof node.attrs?.id === "string") {
      byId.set(node.attrs.id, node);
    }
    if (node.tag === "p") {
      paragraphs.push(textContent(node));
    }
    if (node.tag === "input" && node.attrs?.type === "radio") {
      inputs.push(node);
    }
    if (node.tag === "label" && typeof node.attrs?.for === "string") {
      labels.set(node.attrs.for, textContent(node));
    }
  });

  const choices = inputs.map((input) => {
    const id = input.attrs.id;
    const sentenceId = input.attrs["aria-describedby"];
    assert.equal(typeof id, "string", "radio input must have an id");
    assert.equal(
      typeof sentenceId,
      "string",
      `radio input ${id} must reference its sentence via aria-describedby`,
    );
    const sentenceNode = byId.get(sentenceId);
    assert.ok(
      sentenceNode,
      `sentence element ${sentenceId} must exist for ${id}`,
    );
    return {
      id,
      name: input.attrs.name,
      value: input.attrs.value,
      checked: input.attrs.checked === true,
      label: labels.get(id) ?? "",
      sentence: textContent(sentenceNode),
    };
  });

  return { choices, paragraphs };
}

function syntheticIds(scope) {
  const scopeId = `${scope}:synthetic-choice-contract`;
  const itemId =
    scope === "skill" ? scopeId : `${scope}:synthetic-choice-contract/item-one`;
  const newItemId = `${scope}:synthetic-choice-contract/item-new`;
  return { scopeId, itemId, newItemId };
}

function baseEvidence({
  scope,
  scopeId,
  setting,
  itemId,
  approvedVersion,
  operations,
  observedVersions,
}) {
  const record = {
    valid: true,
    scope,
    scopeId,
    setting,
    operations,
  };
  if (itemId !== undefined) record.itemId = itemId;
  if (approvedVersion !== undefined) record.approvedVersion = approvedVersion;
  if (observedVersions !== undefined) {
    record.observedVersions = observedVersions;
  }
  return deepFreeze(record);
}

function visitFacts({
  operation,
  scope,
  scopeId,
  setting,
  itemId,
  currentVersion,
  isNewItem,
  scan,
  evidence,
}) {
  return deepFreeze({
    operation,
    scope,
    scopeId,
    setting,
    itemId,
    currentVersion,
    isNewItem,
    scan,
    evidence,
  });
}

test("single skill offers exactly two choices and broader scopes explain new items under never ask", () => {
  for (const scope of ALL_SCOPES) {
    const renderedDefault = extractRenderedChoices(
      approvalChoiceFields(scope, null),
    );
    const renderedNeverAsk = extractRenderedChoices(
      approvalChoiceFields(scope, "never-ask"),
    );

    const offered = renderedDefault.choices.map((choice) => choice.value);
    if (scope === "skill") {
      assert.deepEqual(offered, ["one-time", "one-time-plus-updates"]);
      assert.equal(offered.includes("never-ask"), false);
      const rejected = readApprovalChoice({ setting: ["never-ask"] }, "skill");
      assert.deepEqual(rejected, {
        ok: false,
        message: "Never ask is not available for a skill.",
      });
    } else {
      assert.deepEqual(offered, [
        "one-time",
        "one-time-plus-updates",
        "never-ask",
      ]);
      const neverAsk = renderedDefault.choices.find(
        (choice) => choice.value === "never-ask",
      );
      assert.ok(neverAsk, `${scope} must render never-ask`);
      assert.match(
        neverAsk.sentence,
        /does not ask again/i,
        `${scope} never-ask sentence must state it does not ask again`,
      );
      assert.match(
        neverAsk.sentence,
        /downloads and loads new items/i,
        `${scope} never-ask sentence must state it downloads and loads new items`,
      );
      assert.ok(
        neverAsk.sentence.includes(`this ${scope}`),
        `${scope} never-ask sentence must name this ${scope}`,
      );
    }

    // Never ask must never be pre-selected, even when it is the current setting.
    for (const rendered of [renderedDefault, renderedNeverAsk]) {
      const checkedNeverAsk = rendered.choices.filter(
        (choice) => choice.value === "never-ask" && choice.checked,
      );
      assert.deepEqual(checkedNeverAsk, []);
      assert.ok(
        rendered.paragraphs.includes(
          "A failed security scan still pauses the item.",
        ),
        `${scope} must render the failed security scan note`,
      );
    }

    // Every rendered choice round-trips cleanly through readApprovalChoice.
    for (const choice of renderedDefault.choices) {
      const roundTripped = readApprovalChoice(
        { [choice.name]: [choice.value] },
        scope,
      );
      assert.deepEqual(roundTripped, { ok: true, setting: choice.value });
    }

    // Invalid submissions are rejected with no side effects.
    assert.equal(readApprovalChoice({}, scope).ok, false);
    assert.equal(readApprovalChoice({ setting: [] }, scope).ok, false);
    assert.equal(
      readApprovalChoice(
        { setting: ["one-time", "one-time-plus-updates"] },
        scope,
      ).ok,
      false,
    );
    assert.equal(readApprovalChoice({ setting: ["unknown"] }, scope).ok, false);
  }
});

test("rendered choice sentences match decideApproval across identical version, update, and new member visits", () => {
  for (const scope of ALL_SCOPES) {
    const { scopeId, itemId, newItemId } = syntheticIds(scope);
    const { choices } = extractRenderedChoices(
      approvalChoiceFields(scope, null),
    );
    const isWider = WIDER_SCOPES.includes(scope);
    const opsForVisit = isWider ? ["download", "load"] : ["load"];

    for (const choice of choices) {
      const parsed = readApprovalChoice(
        { [choice.name]: [choice.value] },
        scope,
      );
      assert.equal(parsed.ok, true);
      const setting = parsed.setting;

      const evidence =
        setting === "never-ask"
          ? baseEvidence({
              scope,
              scopeId,
              setting,
              operations: ["download", "load"],
              observedVersions: [{ itemId, version: V1 }],
            })
          : baseEvidence({
              scope,
              scopeId,
              setting,
              itemId,
              approvedVersion: V1,
              operations: opsForVisit,
            });

      // Visit 1: identical version is allowed.
      for (const operation of opsForVisit) {
        const same = decideApproval(
          visitFacts({
            operation,
            scope,
            scopeId,
            setting,
            itemId,
            currentVersion: V1,
            isNewItem: false,
            scan: "passed",
            evidence,
          }),
        );
        assert.equal(
          same.outcome,
          "allowed",
          `${scope}/${setting}/${operation} same version`,
        );
        assert.equal(same.requiresHumanApproval, false);
      }

      // Visit 2: updated version matches the choice sentence promise.
      for (const operation of opsForVisit) {
        const updated = decideApproval(
          visitFacts({
            operation,
            scope,
            scopeId,
            setting,
            itemId,
            currentVersion: V2,
            isNewItem: false,
            scan: "passed",
            evidence,
          }),
        );
        if (setting === "one-time") {
          assert.match(choice.sentence, /asks again/i);
          assert.equal(
            updated.outcome,
            "approval-required",
            `${scope}/${setting}/${operation} update`,
          );
          assert.equal(updated.requiresHumanApproval, true);
        } else {
          if (setting === "one-time-plus-updates") {
            assert.match(choice.sentence, /load with a warning/i);
          }
          assert.equal(
            updated.outcome,
            "soft-warning",
            `${scope}/${setting}/${operation} update`,
          );
          assert.equal(updated.requiresHumanApproval, false);
        }
      }

      // Visit 3 (wider scopes): new member covers both download and load.
      if (isWider) {
        for (const operation of opsForVisit) {
          const newMember = decideApproval(
            visitFacts({
              operation,
              scope,
              scopeId,
              setting,
              itemId: newItemId,
              currentVersion: V1,
              isNewItem: true,
              scan: "passed",
              evidence,
            }),
          );
          if (setting === "never-ask") {
            assert.match(choice.sentence, /downloads and loads new items/i);
            assert.equal(
              newMember.outcome,
              "allowed",
              `${scope}/${setting}/${operation} new member`,
            );
            assert.equal(newMember.requiresHumanApproval, false);
          } else {
            if (setting === "one-time") {
              assert.match(choice.sentence, /asks again/i);
            } else {
              assert.match(choice.sentence, /asks before anything new/i);
            }
            assert.equal(
              newMember.outcome,
              "approval-required",
              `${scope}/${setting}/${operation} new member`,
            );
            assert.equal(newMember.requiresHumanApproval, true);
          }
        }

        // Pre-retrieval download (scan missing before download) under never-ask.
        if (setting === "never-ask") {
          const preScanDownload = decideApproval(
            visitFacts({
              operation: "download",
              scope,
              scopeId,
              setting,
              itemId: newItemId,
              currentVersion: V1,
              isNewItem: true,
              scan: "missing",
              evidence,
            }),
          );
          assert.equal(preScanDownload.outcome, "allowed");
          assert.equal(preScanDownload.requiresHumanApproval, false);
        }
      }

      // Failed security scan still pauses the item for every scope and setting.
      for (const operation of opsForVisit) {
        const failed = decideApproval(
          visitFacts({
            operation,
            scope,
            scopeId,
            setting,
            itemId,
            currentVersion: V1,
            isNewItem: false,
            scan: "failed",
            evidence,
          }),
        );
        assert.equal(failed.outcome, "paused");
        assert.equal(failed.requiresHumanApproval, true);
      }
    }
  }

  // Direct refusal boundary: never-ask is unverified for a single skill.
  const skillIds = syntheticIds("skill");
  const refusedSkillNeverAsk = decideApproval(
    visitFacts({
      operation: "load",
      scope: "skill",
      scopeId: skillIds.scopeId,
      setting: "never-ask",
      itemId: skillIds.itemId,
      currentVersion: V1,
      isNewItem: false,
      scan: "passed",
      evidence: baseEvidence({
        scope: "skill",
        scopeId: skillIds.scopeId,
        setting: "never-ask",
        operations: ["load"],
        observedVersions: [{ itemId: skillIds.itemId, version: V1 }],
      }),
    }),
  );
  assert.equal(refusedSkillNeverAsk.outcome, "unverified");
  assert.equal(refusedSkillNeverAsk.requiresHumanApproval, true);
});

test("operation conflict review distinguishes missing joint evidence from a setting's ordinary effect", () => {
  const { scopeId, itemId, newItemId } = syntheticIds("belt");

  function stepFacts(
    operation,
    setting,
    targetItemId,
    currentVersion,
    isNewItem,
  ) {
    return deepFreeze({
      operation,
      scope: "belt",
      scopeId,
      setting,
      itemId: targetItemId,
      currentVersion,
      isNewItem,
      scan: "passed",
    });
  }

  // Ordinary effect: one shared record covering both download and load produces
  // no conflict for the expected outcome of each setting.
  const ordinaryCases = [
    {
      label: "one-time update asks again on both operations",
      setting: "one-time",
      targetItemId: itemId,
      currentVersion: V2,
      isNewItem: false,
      record: baseEvidence({
        scope: "belt",
        scopeId,
        setting: "one-time",
        itemId,
        approvedVersion: V1,
        operations: ["download", "load"],
      }),
      expected: { download: "approval-required", load: "approval-required" },
    },
    {
      label: "one-time-plus-updates update warns on both operations",
      setting: "one-time-plus-updates",
      targetItemId: itemId,
      currentVersion: V2,
      isNewItem: false,
      record: baseEvidence({
        scope: "belt",
        scopeId,
        setting: "one-time-plus-updates",
        itemId,
        approvedVersion: V1,
        operations: ["download", "load"],
      }),
      expected: { download: "soft-warning", load: "soft-warning" },
    },
    {
      label: "one-time-plus-updates new member asks on both operations",
      setting: "one-time-plus-updates",
      targetItemId: newItemId,
      currentVersion: V1,
      isNewItem: true,
      record: baseEvidence({
        scope: "belt",
        scopeId,
        setting: "one-time-plus-updates",
        itemId,
        approvedVersion: V1,
        operations: ["download", "load"],
      }),
      expected: { download: "approval-required", load: "approval-required" },
    },
    {
      label:
        "never-ask new member allows download and load with load-only grant",
      setting: "never-ask",
      targetItemId: newItemId,
      currentVersion: V1,
      isNewItem: true,
      record: baseEvidence({
        scope: "belt",
        scopeId,
        setting: "never-ask",
        operations: ["load"],
        observedVersions: [{ itemId, version: V1 }],
      }),
      expected: { download: "allowed", load: "allowed" },
    },
  ];

  for (const ordinary of ordinaryCases) {
    const report = reviewApprovalConflictBetweenOperations({
      itemId: ordinary.targetItemId,
      steps: ["download", "load"].map((operation) => ({
        operation,
        facts: stepFacts(
          operation,
          ordinary.setting,
          ordinary.targetItemId,
          ordinary.currentVersion,
          ordinary.isNewItem,
        ),
      })),
      records: [ordinary.record],
      patterns: [{ label: ordinary.label, outcomes: ordinary.expected }],
    });
    assert.equal(report.informationalOnly, true);
    assert.equal(report.grantsPermission, false);
    assert.equal(report.selectsWinningSetting, false);
    assert.equal(report.combinesRecords, false);
    const pattern = report.patterns[0];
    assert.equal(pattern.coverage.hasFullMatch, true, ordinary.label);
    assert.deepEqual(pattern.coverage.matchingRecordPositions, [0]);
    assert.deepEqual(pattern.missingMatchOperations, []);
    assert.deepEqual(pattern.minimalEmptyIntersections, []);
  }

  // Missing joint evidence: separate download-only and load-only records each
  // satisfy their own operation for one-time-plus-updates update, so the review
  // flags a cross-operation conflict rather than a missing operation match.
  const splitReport = reviewApprovalConflictBetweenOperations({
    itemId,
    steps: ["download", "load"].map((operation) => ({
      operation,
      facts: stepFacts(operation, "one-time-plus-updates", itemId, V2, false),
    })),
    records: [
      baseEvidence({
        scope: "belt",
        scopeId,
        setting: "one-time-plus-updates",
        itemId,
        approvedVersion: V1,
        operations: ["download"],
      }),
      baseEvidence({
        scope: "belt",
        scopeId,
        setting: "one-time-plus-updates",
        itemId,
        approvedVersion: V1,
        operations: ["load"],
      }),
    ],
    patterns: [
      {
        label: "both-soft-warning",
        outcomes: { download: "soft-warning", load: "soft-warning" },
      },
    ],
  });
  const splitPattern = splitReport.patterns[0];
  assert.equal(splitPattern.coverage.hasFullMatch, false);
  assert.deepEqual(splitPattern.operationMatchingPositions, {
    download: [0],
    load: [1],
  });
  assert.deepEqual(splitPattern.missingMatchOperations, []);
  assert.deepEqual(splitPattern.minimalEmptyIntersections, [
    {
      operations: ["download", "load"],
      kind: "cross-operation-conflict",
      matchingRecordPositions: [],
    },
  ]);

  // Missing single-operation match: a load-only record under one-time-plus-updates
  // does not cover download on an update.
  const singleMissingReport = reviewApprovalConflictBetweenOperations({
    itemId,
    steps: ["download", "load"].map((operation) => ({
      operation,
      facts: stepFacts(operation, "one-time-plus-updates", itemId, V2, false),
    })),
    records: [
      baseEvidence({
        scope: "belt",
        scopeId,
        setting: "one-time-plus-updates",
        itemId,
        approvedVersion: V1,
        operations: ["load"],
      }),
    ],
    patterns: [
      {
        label: "both-soft-warning",
        outcomes: { download: "soft-warning", load: "soft-warning" },
      },
    ],
  });
  const singleMissingPattern = singleMissingReport.patterns[0];
  assert.equal(singleMissingPattern.coverage.hasFullMatch, false);
  assert.deepEqual(singleMissingPattern.missingMatchOperations, ["download"]);
  assert.deepEqual(singleMissingPattern.minimalEmptyIntersections, [
    {
      operations: ["download"],
      kind: "missing-operation-match",
      matchingRecordPositions: [],
    },
  ]);
});
