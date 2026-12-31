import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { compareApprovalSettingImpact } from "../packages/core/src/approval-setting-impact-grid.ts";

const SCOPE_ID = "belt:rollback-matrix";
const SKILL_ID = "github.com/example-org/skills/rollback";
const SKILL_SIBLING_ID = "github.com/example-org/skills/sibling";
const TOOL_ID = "review-tools/check";
const TOOL_SIBLING_ID = "review-tools/format";
const A_SKILL = "a".repeat(40);
const B_SKILL = "b".repeat(40);
const C_SKILL = "c".repeat(40);
const A_TOOL = `sha256:${"1".repeat(64)}`;
const B_TOOL = `sha256:${"2".repeat(64)}`;
const C_TOOL = `sha256:${"3".repeat(64)}`;
const SIBLING_SKILL = "d".repeat(40);
const SIBLING_TOOL = `sha256:${"4".repeat(64)}`;
const OPERATIONS = ["download", "load", "unload"];
const SETTINGS = ["one-time", "one-time-plus-updates", "never-ask"];

function evidence(setting, operation, itemId, version, scopeId = SCOPE_ID) {
  return {
    valid: true,
    scope: "belt",
    scopeId,
    setting,
    operations: [operation],
    ...(setting === "never-ask"
      ? { observedVersions: [{ itemId, version }] }
      : { itemId, approvedVersion: version }),
  };
}

function facts({
  setting,
  operation,
  itemId,
  version,
  snapshot,
  isNewItem = false,
  scan = "passed",
  scopeId = SCOPE_ID,
}) {
  return {
    operation,
    scope: "belt",
    scopeId,
    setting,
    itemId,
    currentVersion: version,
    isNewItem,
    scan,
    ...(snapshot === undefined ? {} : { evidence: snapshot }),
  };
}

function expected(outcome, reason) {
  return {
    outcome,
    reason,
    requiresHumanApproval: [
      "approval-required",
      "paused",
      "unverified",
    ].includes(outcome),
  };
}

function assertDecision(input, want, label) {
  assert.deepEqual(decideApproval(input), want, label);
}

test("explicit A-B-A and A-B-C snapshots stay exact across skills, sibling tools, settings, and operations", () => {
  const items = [
    { label: "skill", itemId: SKILL_ID, versions: [A_SKILL, B_SKILL, C_SKILL] },
    {
      label: "sibling skill",
      itemId: SKILL_SIBLING_ID,
      versions: [SIBLING_SKILL, B_SKILL, C_SKILL],
    },
    {
      label: "named tool",
      itemId: TOOL_ID,
      versions: [A_TOOL, B_TOOL, C_TOOL],
    },
    {
      label: "sibling named tool",
      itemId: TOOL_SIBLING_ID,
      versions: [SIBLING_TOOL, B_TOOL, C_TOOL],
    },
  ];

  for (const item of items) {
    for (const setting of SETTINGS) {
      for (const operation of OPERATIONS) {
        const [a, b, c] = item.versions;
        const original = evidence(setting, operation, item.itemId, a);
        const atB = evidence(setting, operation, item.itemId, b);
        const exact =
          operation === "unload"
            ? expected("allowed", "The approval covers this unload operation.")
            : expected("allowed", "The exact approved version matches.");
        const changed =
          operation === "unload"
            ? exact
            : setting === "one-time"
              ? expected(
                  "approval-required",
                  "This version differs from the exact approved version.",
                )
              : expected(
                  "soft-warning",
                  "The approved item changed; updates remain covered with a soft warning.",
                );
        const scenarios = [
          {
            label: "A-B-A with original evidence",
            versions: [a, b, a],
            snapshots: [original, original, original],
            outcomes: [exact, changed, exact],
          },
          {
            label: "A-B-A with evidence explicitly replaced at B",
            versions: [a, b, a],
            snapshots: [original, atB, atB],
            outcomes: [exact, exact, changed],
          },
          {
            label: "A-B-A with missing evidence on return",
            versions: [a, b, a],
            snapshots: [original, original, undefined],
            outcomes: [
              exact,
              changed,
              expected(
                "approval-required",
                "No valid approval evidence matches this operation and scope.",
              ),
            ],
          },
          {
            label: "A-B-C with original evidence",
            versions: [a, b, c],
            snapshots: [original, original, original],
            outcomes: [exact, changed, changed],
          },
        ];

        for (const scenario of scenarios) {
          scenario.versions.forEach((version, index) => {
            assertDecision(
              facts({
                setting,
                operation,
                itemId: item.itemId,
                version,
                snapshot: scenario.snapshots[index],
              }),
              scenario.outcomes[index],
              `${item.label}/${setting}/${operation}/${scenario.label}/step-${index}`,
            );
          });
        }
      }
    }
  }
});

test("sibling identity, scope identity, and failed return checks have exact decisions", () => {
  for (const setting of SETTINGS) {
    for (const operation of OPERATIONS) {
      const familiar = evidence(setting, operation, SKILL_ID, A_SKILL);
      assertDecision(
        facts({
          setting,
          operation,
          itemId: SKILL_SIBLING_ID,
          version: A_SKILL,
          snapshot: familiar,
          isNewItem: true,
        }),
        setting === "never-ask" && operation !== "unload"
          ? expected(
              "allowed",
              "The matching scope approval covers this new item.",
            )
          : setting === "never-ask"
            ? expected("allowed", "The approval covers this unload operation.")
            : expected(
                "approval-required",
                "No valid approval evidence matches this operation and scope.",
              ),
        `familiar version on new skill/${setting}/${operation}`,
      );

      const toolEvidence = evidence(setting, operation, TOOL_ID, A_TOOL);
      assertDecision(
        facts({
          setting,
          operation,
          itemId: TOOL_SIBLING_ID,
          version: SIBLING_TOOL,
          snapshot: toolEvidence,
          isNewItem: true,
        }),
        setting === "never-ask" && operation !== "unload"
          ? expected(
              "allowed",
              "The matching scope approval covers this new item.",
            )
          : setting === "never-ask"
            ? expected("allowed", "The approval covers this unload operation.")
            : expected(
                "approval-required",
                "No valid approval evidence matches this operation and scope.",
              ),
        `named sibling tool/${setting}/${operation}`,
      );

      assertDecision(
        facts({
          setting,
          operation,
          itemId: SKILL_ID,
          version: A_SKILL,
          snapshot: evidence(
            setting,
            operation,
            SKILL_ID,
            A_SKILL,
            "belt:other",
          ),
        }),
        expected(
          "approval-required",
          "No valid approval evidence matches this operation and scope.",
        ),
        `unrelated scope evidence/${setting}/${operation}`,
      );

      assertDecision(
        facts({
          setting,
          operation,
          itemId: SKILL_ID,
          version: A_SKILL,
          snapshot: familiar,
          scan:
            operation === "download" || operation === "load"
              ? "failed"
              : "passed",
        }),
        operation === "download" || operation === "load"
          ? expected("paused", "The security scan failed; the item is paused.")
          : expected("allowed", "The approval covers this unload operation."),
        `returning revision check/${setting}/${operation}`,
      );
    }
  }
});

test("setting impact grid uses each revision and operation snapshot without carrying evidence forward", () => {
  const operations = [
    {
      id: "load-a",
      revisionId: "A",
      operation: "load",
      itemId: SKILL_ID,
      currentVersion: A_SKILL,
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "load-b",
      revisionId: "B",
      operation: "load",
      itemId: SKILL_ID,
      currentVersion: B_SKILL,
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "load-return-a",
      revisionId: "A-return",
      operation: "load",
      itemId: SKILL_ID,
      currentVersion: A_SKILL,
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "download-return-a",
      revisionId: "A-return",
      operation: "download",
      itemId: SKILL_ID,
      currentVersion: A_SKILL,
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "unload-return-a",
      revisionId: "A-return",
      operation: "unload",
      itemId: SKILL_ID,
      currentVersion: A_SKILL,
      isNewItem: false,
      scan: "passed",
    },
  ];
  const alternatives = SETTINGS.map((setting) => ({
    id: setting,
    setting,
    evidence: [
      {
        operationId: "load-a",
        evidence: evidence(setting, "load", SKILL_ID, A_SKILL),
      },
      {
        operationId: "load-b",
        evidence: evidence(setting, "load", SKILL_ID, A_SKILL),
      },
      {
        operationId: "load-return-a",
        evidence: evidence(setting, "load", SKILL_ID, B_SKILL),
      },
      {
        operationId: "download-return-a",
        evidence: evidence(setting, "download", SKILL_ID, A_SKILL),
      },
    ],
  }));
  const grid = compareApprovalSettingImpact({
    scope: "belt",
    scopeId: SCOPE_ID,
    operations,
    alternatives,
  });

  assert.deepEqual(
    grid.cells.map(({ results }) =>
      results.map(({ decision }) => decision.outcome),
    ),
    [
      [
        "allowed",
        "approval-required",
        "approval-required",
        "allowed",
        "approval-required",
      ],
      [
        "allowed",
        "soft-warning",
        "soft-warning",
        "allowed",
        "approval-required",
      ],
      [
        "allowed",
        "soft-warning",
        "soft-warning",
        "allowed",
        "approval-required",
      ],
    ],
  );
  assert.deepEqual(
    grid.cells.map(({ results }) =>
      results.map(({ decision }) => decision.reason),
    ),
    [
      [
        "The exact approved version matches.",
        "This version differs from the exact approved version.",
        "This version differs from the exact approved version.",
        "The exact approved version matches.",
        "No valid approval evidence matches this operation and scope.",
      ],
      [
        "The exact approved version matches.",
        "The approved item changed; updates remain covered with a soft warning.",
        "The approved item changed; updates remain covered with a soft warning.",
        "The exact approved version matches.",
        "No valid approval evidence matches this operation and scope.",
      ],
      [
        "The exact approved version matches.",
        "The approved item changed; updates remain covered with a soft warning.",
        "The approved item changed; updates remain covered with a soft warning.",
        "The exact approved version matches.",
        "No valid approval evidence matches this operation and scope.",
      ],
    ],
  );
  assert.deepEqual(grid.firstDivergence, {
    operationId: "load-b",
    revisionId: "B",
    operation: "load",
    outcomes: [
      { alternativeId: "one-time", outcome: "approval-required" },
      { alternativeId: "one-time-plus-updates", outcome: "soft-warning" },
      { alternativeId: "never-ask", outcome: "soft-warning" },
    ],
  });
  assert.deepEqual(grid.summaries, [
    {
      id: "one-time",
      setting: "one-time",
      questions: 3,
      warnings: 0,
      pauses: 0,
      unverified: 0,
    },
    {
      id: "one-time-plus-updates",
      setting: "one-time-plus-updates",
      questions: 1,
      warnings: 2,
      pauses: 0,
      unverified: 0,
    },
    {
      id: "never-ask",
      setting: "never-ask",
      questions: 1,
      warnings: 2,
      pauses: 0,
      unverified: 0,
    },
  ]);
});
