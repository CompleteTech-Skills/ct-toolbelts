import assert from "node:assert/strict";
import test from "node:test";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const REPO = "github.com/example-org/shared-skills";
const PATH = "skills/shared";
const SKILL_ID = `${REPO}/${PATH}`;
const SERVER = "shared-server";
const TOOL = "inspect";
const TOOL_ID = `${SERVER}/${TOOL}`;
const SIBLING = "summarize";
const SIBLING_ID = `${SERVER}/${SIBLING}`;
const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FP_A = `sha256:${"1".repeat(64)}`;
const FP_B = `sha256:${"2".repeat(64)}`;
const FP_SIBLING = `sha256:${"3".repeat(64)}`;

function freeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function evidence(
  scopeId,
  setting,
  versions,
  operations = ["download", "load"],
) {
  return freeze({
    valid: true,
    scope: "belt",
    scopeId,
    setting,
    operations: [...operations],
    ...(setting === "never-ask"
      ? {
          observedVersions: versions.map(([itemId, version]) => ({
            itemId,
            version,
          })),
        }
      : {}),
  });
}

function makeBelt(commit, fingerprint, includeSibling = false) {
  return freeze({
    items: [
      {
        kind: "skill",
        name: "shared",
        repo: REPO,
        path: PATH,
        commit,
      },
      {
        kind: "tool",
        server: SERVER,
        tools: [
          { name: TOOL, fingerprint },
          ...(includeSibling
            ? [{ name: SIBLING, fingerprint: FP_SIBLING }]
            : []),
        ],
      },
    ],
  });
}

function makeInput({
  belt,
  scopeId,
  setting,
  operation,
  history,
  includeSibling = false,
  missingToolVersion = false,
  pausedSkill = false,
}) {
  const [skillVersion, toolVersion] = history;
  const ev = evidence(scopeId, setting, [
    [SKILL_ID, COMMIT_A],
    [TOOL_ID, FP_A],
    ...(includeSibling ? [[SIBLING_ID, FP_SIBLING]] : []),
  ]);
  return freeze({
    belt,
    operation,
    scope: "belt",
    scopeId,
    setting,
    skillFacts: [
      {
        repo: REPO,
        path: PATH,
        commit: skillVersion,
        isNewItem: false,
        scan: pausedSkill ? "failed" : "passed",
        evidence:
          setting === "never-ask"
            ? ev
            : freeze({
                valid: true,
                scope: "belt",
                scopeId,
                setting,
                operations: ["download", "load"],
                itemId: SKILL_ID,
                approvedVersion: COMMIT_A,
              }),
      },
    ],
    toolFacts: [
      {
        server: SERVER,
        name: TOOL,
        isNewItem: false,
        scan: "passed",
        ...(missingToolVersion ? {} : { fingerprint: toolVersion }),
        evidence:
          setting === "never-ask"
            ? ev
            : freeze({
                valid: true,
                scope: "belt",
                scopeId,
                setting,
                operations: ["download", "load"],
                itemId: TOOL_ID,
                approvedVersion: FP_A,
              }),
      },
      ...(includeSibling
        ? [
            {
              server: SERVER,
              name: SIBLING,
              isNewItem: true,
              scan: "passed",
              fingerprint: FP_SIBLING,
              evidence: ev,
            },
          ]
        : []),
    ],
  });
}

function decisionsById(input) {
  return new Map(
    decideMixedBelt(input).map(({ itemId, outcome, reason }) => [
      itemId,
      { outcome, reason },
    ]),
  );
}

function assertSameDecisions(actual, expected) {
  assert.deepEqual([...actual], [...expected]);
}

test("mixed belt version fanout stays independent as belts diverge and converge", () => {
  const beltA = makeBelt(COMMIT_A, FP_A);
  const beltB = makeBelt(COMMIT_A, FP_A);
  const scopeA = "belt:version-fanout-a";
  const scopeB = "belt:version-fanout-b";

  // Alternating requests keep independent scope evidence while each belt
  // adopts the next skill commit and tool fingerprint on its own schedule.
  const requests = [
    {
      label: "A downloads the shared original versions",
      input: makeInput({
        belt: beltA,
        scopeId: scopeA,
        setting: "one-time-plus-updates",
        operation: "download",
        history: [COMMIT_A, FP_A],
      }),
    },
    {
      label: "B loads while A has advanced (the belts diverge)",
      input: makeInput({
        belt: beltB,
        scopeId: scopeB,
        setting: "never-ask",
        operation: "load",
        history: [COMMIT_A, FP_A],
      }),
    },
    {
      label: "A loads its advanced versions",
      input: makeInput({
        belt: makeBelt(COMMIT_B, FP_B),
        scopeId: scopeA,
        setting: "one-time-plus-updates",
        operation: "load",
        history: [COMMIT_B, FP_B],
      }),
    },
    {
      label: "B downloads the next versions and a new sibling tool",
      input: makeInput({
        belt: makeBelt(COMMIT_B, FP_B, true),
        scopeId: scopeB,
        setting: "never-ask",
        operation: "download",
        history: [COMMIT_B, FP_B],
        includeSibling: true,
      }),
    },
    {
      label: "A loads after B catches up (the versions converge)",
      input: makeInput({
        belt: makeBelt(COMMIT_B, FP_B),
        scopeId: scopeA,
        setting: "one-time-plus-updates",
        operation: "load",
        history: [COMMIT_B, FP_B],
      }),
    },
  ];

  for (const { label, input } of requests) {
    const before = structuredClone(input);
    const mixed = decisionsById(input);
    const isolated = decisionsById({
      ...input,
      belt: structuredClone(input.belt),
    });
    assertSameDecisions(mixed, isolated);
    assert.deepEqual(
      input,
      before,
      `${label}: evaluation leaves caller facts unchanged`,
    );
  }

  const divergedB = decisionsById(requests[1].input);
  assert.equal(divergedB.get(SKILL_ID).outcome, "allowed");
  assert.equal(divergedB.get(TOOL_ID).outcome, "allowed");
  const advancedA = decisionsById(requests[2].input);
  assert.equal(advancedA.get(SKILL_ID).outcome, "soft-warning");
  assert.equal(advancedA.get(TOOL_ID).outcome, "soft-warning");
  const convergedB = decisionsById(requests[3].input);
  assert.equal(convergedB.get(SKILL_ID).outcome, "soft-warning");
  assert.equal(convergedB.get(TOOL_ID).outcome, "soft-warning");
  assert.equal(convergedB.get(SIBLING_ID).outcome, "allowed");
  assert.equal(
    decisionsById(requests[4].input).get(SKILL_ID).outcome,
    "soft-warning",
  );
});

test("missing version evidence stays unverified and a failed scan stays paused", () => {
  const input = makeInput({
    belt: makeBelt(COMMIT_B, FP_B),
    scopeId: "belt:version-fanout-edge-cases",
    setting: "never-ask",
    operation: "load",
    history: [COMMIT_B, FP_B],
    missingToolVersion: true,
    pausedSkill: true,
  });
  const before = structuredClone(input);
  const decisions = decisionsById(input);
  assert.equal(decisions.get(SKILL_ID).outcome, "paused");
  assert.equal(decisions.get(TOOL_ID).outcome, "unverified");
  assert.deepEqual(input, before);
});

test("a setting change in one belt cannot provide another belt's version history", () => {
  const belt = makeBelt(COMMIT_B, FP_B);
  const inputA = makeInput({
    belt,
    scopeId: "belt:version-fanout-setting-a",
    setting: "never-ask",
    operation: "load",
    history: [COMMIT_B, FP_B],
  });
  const inputB = makeInput({
    belt,
    scopeId: "belt:version-fanout-setting-b",
    setting: "one-time",
    operation: "load",
    history: [COMMIT_B, FP_B],
  });
  const allowedA = decisionsById(inputA);
  const requiredB = decisionsById(inputB);
  assert.equal(allowedA.get(SKILL_ID).outcome, "soft-warning");
  assert.equal(allowedA.get(TOOL_ID).outcome, "soft-warning");
  assert.equal(requiredB.get(SKILL_ID).outcome, "approval-required");
  assert.equal(requiredB.get(TOOL_ID).outcome, "approval-required");
  const withOtherBeltHistory = decisionsById({
    ...inputB,
    skillFacts: inputA.skillFacts,
    toolFacts: inputA.toolFacts,
  });
  assert.deepEqual(
    [...withOtherBeltHistory].map(([itemId, decision]) => [
      itemId,
      decision.outcome,
    ]),
    [...requiredB].map(([itemId, decision]) => [itemId, decision.outcome]),
  );
});
