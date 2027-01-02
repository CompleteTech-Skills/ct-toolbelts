import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
  return value;
}

const SCOPE = "belt";
const SCOPE_ID = "belt:crossed-tool-updates";
const SETTINGS = ["one-time", "one-time-plus-updates", "never-ask"];
const OPERATIONS = ["download", "load"];

const SERVER_ALPHA = "alpha-server";
const SERVER_BETA = "beta-server";
const SHARED_TOOL_NAME = "inspect_item";
const ALPHA_ID = `${SERVER_ALPHA}/${SHARED_TOOL_NAME}`;
const BETA_ID = `${SERVER_BETA}/${SHARED_TOOL_NAME}`;

const CONTROL_SERVER = "control-server";
const CONTROL_TOOL_NAME = "control_tool";
const CONTROL_TOOL_ID = `${CONTROL_SERVER}/${CONTROL_TOOL_NAME}`;

const SIBLING_TOOL_NAME = "sibling_tool";
const SIBLING_TOOL_ID = `${SERVER_ALPHA}/${SIBLING_TOOL_NAME}`;

const SKILL_NAME = "control-skill";
const SKILL_REPO = "github.com/example-org/control-skills";
const SKILL_PATH = "skills/control-skill";
const SKILL_ID = `${SKILL_REPO}/${SKILL_PATH}`;
const SKILL_COMMIT = "a".repeat(40);

const FP_V1 = `sha256:${"1".repeat(64)}`;
const FP_V2 = `sha256:${"2".repeat(64)}`;
const FP_CONTROL = `sha256:${"3".repeat(64)}`;
const FP_SIBLING = `sha256:${"4".repeat(64)}`;

function pickDecision(decision) {
  return {
    outcome: decision.outcome,
    reason: decision.reason,
    requiresHumanApproval: decision.requiresHumanApproval,
  };
}

function makeItemEvidence({
  setting,
  operations,
  itemId,
  approvedVersion,
  scope = SCOPE,
  scopeId = SCOPE_ID,
}) {
  return deepFreeze({
    valid: true,
    scope,
    scopeId,
    setting,
    operations: [...operations],
    itemId,
    approvedVersion,
  });
}

function makeScopeEvidence({
  setting = "never-ask",
  operations,
  observedVersions,
  scope = SCOPE,
  scopeId = SCOPE_ID,
}) {
  return deepFreeze({
    valid: true,
    scope,
    scopeId,
    setting,
    operations: [...operations],
    observedVersions: observedVersions.map((entry) => ({ ...entry })),
  });
}

const BASELINE_VERSIONS = Object.freeze({
  alpha: FP_V1,
  beta: FP_V2,
  controlTool: FP_CONTROL,
  controlSkill: SKILL_COMMIT,
});

function baselineEvidence(setting, operation, itemId, approvedVersion) {
  if (setting === "never-ask") {
    return makeScopeEvidence({
      setting,
      operations: [operation],
      observedVersions: [
        { itemId: ALPHA_ID, version: BASELINE_VERSIONS.alpha },
        { itemId: BETA_ID, version: BASELINE_VERSIONS.beta },
        { itemId: CONTROL_TOOL_ID, version: BASELINE_VERSIONS.controlTool },
        { itemId: SKILL_ID, version: BASELINE_VERSIONS.controlSkill },
      ],
    });
  }
  return makeItemEvidence({
    setting,
    operations: [operation],
    itemId,
    approvedVersion,
  });
}

function makeBelt({
  includeAlpha = true,
  alphaFp = FP_V1,
  includeBeta = true,
  betaFp = FP_V2,
  includeSibling = false,
  siblingFp = FP_SIBLING,
}) {
  const items = [];
  if (includeAlpha || includeSibling) {
    const tools = [];
    if (includeAlpha) {
      tools.push({ name: SHARED_TOOL_NAME, fingerprint: alphaFp });
    }
    if (includeSibling) {
      tools.push({ name: SIBLING_TOOL_NAME, fingerprint: siblingFp });
    }
    items.push({
      kind: "tool",
      server: SERVER_ALPHA,
      package: "npm:@example-org/alpha-server@1.0.0",
      tools,
    });
  }
  if (includeBeta) {
    items.push({
      kind: "tool",
      server: SERVER_BETA,
      package: "npm:@example-org/beta-server@1.0.0",
      tools: [{ name: SHARED_TOOL_NAME, fingerprint: betaFp }],
    });
  }
  items.push({
    kind: "tool",
    server: CONTROL_SERVER,
    package: "npm:@example-org/control-server@1.0.0",
    tools: [{ name: CONTROL_TOOL_NAME, fingerprint: FP_CONTROL }],
  });
  items.push({
    kind: "skill",
    name: SKILL_NAME,
    repo: SKILL_REPO,
    path: SKILL_PATH,
    commit: SKILL_COMMIT,
  });
  return deepFreeze({ items });
}

function makeFacts({
  setting,
  operation,
  evidenceOperation = operation,
  includeAlpha = true,
  alphaFp = FP_V1,
  alphaScan = "passed",
  alphaIsNewItem = false,
  alphaEvidence,
  includeBeta = true,
  betaFp = FP_V2,
  betaScan = "passed",
  betaIsNewItem = false,
  betaEvidence,
  includeSibling = false,
  siblingFp = FP_SIBLING,
  siblingScan = "passed",
  siblingIsNewItem = true,
  siblingEvidence,
}) {
  const scopeEvidence =
    setting === "never-ask"
      ? makeScopeEvidence({
          setting,
          operations: [evidenceOperation],
          observedVersions: [
            { itemId: ALPHA_ID, version: BASELINE_VERSIONS.alpha },
            { itemId: BETA_ID, version: BASELINE_VERSIONS.beta },
            { itemId: CONTROL_TOOL_ID, version: BASELINE_VERSIONS.controlTool },
            { itemId: SKILL_ID, version: BASELINE_VERSIONS.controlSkill },
          ],
        })
      : undefined;

  const toolFacts = [];
  if (includeAlpha) {
    toolFacts.push({
      server: SERVER_ALPHA,
      name: SHARED_TOOL_NAME,
      fingerprint: alphaFp,
      isNewItem: alphaIsNewItem,
      scan: alphaScan,
      ...(alphaEvidence !== undefined
        ? { evidence: alphaEvidence }
        : setting !== "never-ask"
          ? {
              evidence: baselineEvidence(
                setting,
                evidenceOperation,
                ALPHA_ID,
                BASELINE_VERSIONS.alpha,
              ),
            }
          : {}),
    });
  }
  if (includeBeta) {
    toolFacts.push({
      server: SERVER_BETA,
      name: SHARED_TOOL_NAME,
      fingerprint: betaFp,
      isNewItem: betaIsNewItem,
      scan: betaScan,
      ...(betaEvidence !== undefined
        ? { evidence: betaEvidence }
        : setting !== "never-ask"
          ? {
              evidence: baselineEvidence(
                setting,
                evidenceOperation,
                BETA_ID,
                BASELINE_VERSIONS.beta,
              ),
            }
          : {}),
    });
  }
  if (includeSibling) {
    toolFacts.push({
      server: SERVER_ALPHA,
      name: SIBLING_TOOL_NAME,
      fingerprint: siblingFp,
      isNewItem: siblingIsNewItem,
      scan: siblingScan,
      ...(siblingEvidence !== undefined ? { evidence: siblingEvidence } : {}),
    });
  }
  toolFacts.push({
    server: CONTROL_SERVER,
    name: CONTROL_TOOL_NAME,
    fingerprint: FP_CONTROL,
    isNewItem: false,
    scan: "passed",
    ...(setting !== "never-ask"
      ? {
          evidence: baselineEvidence(
            setting,
            evidenceOperation,
            CONTROL_TOOL_ID,
            BASELINE_VERSIONS.controlTool,
          ),
        }
      : {}),
  });

  const skillFacts = [
    {
      repo: SKILL_REPO,
      path: SKILL_PATH,
      commit: SKILL_COMMIT,
      isNewItem: false,
      scan: "passed",
      ...(setting !== "never-ask"
        ? {
            evidence: baselineEvidence(
              setting,
              evidenceOperation,
              SKILL_ID,
              BASELINE_VERSIONS.controlSkill,
            ),
          }
        : {}),
    },
  ];

  return deepFreeze({
    ...(scopeEvidence === undefined ? {} : { evidence: scopeEvidence }),
    toolFacts,
    skillFacts,
  });
}

function expectedUpdateOutcome(setting, matchesBaseline) {
  if (matchesBaseline) {
    return { outcome: "allowed", requiresHumanApproval: false };
  }
  if (setting === "one-time") {
    return { outcome: "approval-required", requiresHumanApproval: true };
  }
  return { outcome: "soft-warning", requiresHumanApproval: false };
}

function byItemId(decisions) {
  const map = new Map();
  for (const decision of decisions) {
    map.set(decision.itemId, decision);
  }
  return map;
}

function directDecision({
  operation,
  setting,
  itemId,
  currentVersion,
  isNewItem = false,
  scan = "passed",
  evidence,
}) {
  return decideApproval(
    deepFreeze({
      operation,
      scope: SCOPE,
      scopeId: SCOPE_ID,
      setting,
      itemId,
      currentVersion,
      isNewItem,
      scan,
      ...(evidence === undefined ? {} : { evidence }),
    }),
  );
}

test("crossed tool definition exchange across revisions matches direct decideApproval for download and load", () => {
  const revisions = [
    { label: "R1-baseline", alphaFp: FP_V1, betaFp: FP_V2, matches: true },
    { label: "R2-crossed", alphaFp: FP_V2, betaFp: FP_V1, matches: false },
    { label: "R3-restored", alphaFp: FP_V1, betaFp: FP_V2, matches: true },
  ];

  for (const operation of OPERATIONS) {
    for (const setting of SETTINGS) {
      for (const revision of revisions) {
        const belt = makeBelt({
          alphaFp: revision.alphaFp,
          betaFp: revision.betaFp,
        });
        const facts = makeFacts({
          setting,
          operation,
          alphaFp: revision.alphaFp,
          betaFp: revision.betaFp,
        });
        const input = deepFreeze({
          belt,
          operation,
          scope: SCOPE,
          scopeId: SCOPE_ID,
          setting,
          ...facts,
        });

        const mixed = decideMixedBelt(input);
        assert.equal(Object.isFrozen(mixed), true);
        assert.equal(
          mixed.length,
          4,
          `${operation}/${setting}/${revision.label}`,
        );
        const mapped = byItemId(mixed);

        const alphaEvidence =
          setting === "never-ask"
            ? facts.evidence
            : baselineEvidence(
                setting,
                operation,
                ALPHA_ID,
                BASELINE_VERSIONS.alpha,
              );
        const betaEvidence =
          setting === "never-ask"
            ? facts.evidence
            : baselineEvidence(
                setting,
                operation,
                BETA_ID,
                BASELINE_VERSIONS.beta,
              );
        const controlToolEvidence =
          setting === "never-ask"
            ? facts.evidence
            : baselineEvidence(
                setting,
                operation,
                CONTROL_TOOL_ID,
                BASELINE_VERSIONS.controlTool,
              );
        const controlSkillEvidence =
          setting === "never-ask"
            ? facts.evidence
            : baselineEvidence(
                setting,
                operation,
                SKILL_ID,
                BASELINE_VERSIONS.controlSkill,
              );

        const alphaDirect = directDecision({
          operation,
          setting,
          itemId: ALPHA_ID,
          currentVersion: revision.alphaFp,
          evidence: alphaEvidence,
        });
        const betaDirect = directDecision({
          operation,
          setting,
          itemId: BETA_ID,
          currentVersion: revision.betaFp,
          evidence: betaEvidence,
        });
        const controlToolDirect = directDecision({
          operation,
          setting,
          itemId: CONTROL_TOOL_ID,
          currentVersion: FP_CONTROL,
          evidence: controlToolEvidence,
        });
        const controlSkillDirect = directDecision({
          operation,
          setting,
          itemId: SKILL_ID,
          currentVersion: SKILL_COMMIT,
          evidence: controlSkillEvidence,
        });

        const alphaMixed = mapped.get(ALPHA_ID);
        const betaMixed = mapped.get(BETA_ID);
        const controlToolMixed = mapped.get(CONTROL_TOOL_ID);
        const controlSkillMixed = mapped.get(SKILL_ID);

        assert.deepEqual(pickDecision(alphaMixed), pickDecision(alphaDirect));
        assert.deepEqual(pickDecision(betaMixed), pickDecision(betaDirect));
        assert.deepEqual(
          pickDecision(controlToolMixed),
          pickDecision(controlToolDirect),
        );
        assert.deepEqual(
          pickDecision(controlSkillMixed),
          pickDecision(controlSkillDirect),
        );

        assert.equal(alphaMixed.server, SERVER_ALPHA);
        assert.equal(alphaMixed.name, SHARED_TOOL_NAME);
        assert.equal(alphaMixed.version, revision.alphaFp);
        assert.equal(alphaMixed.kind, "tool");
        assert.equal(alphaMixed.repo, null);
        assert.equal(alphaMixed.path, null);

        assert.equal(betaMixed.server, SERVER_BETA);
        assert.equal(betaMixed.name, SHARED_TOOL_NAME);
        assert.equal(betaMixed.version, revision.betaFp);
        assert.equal(betaMixed.kind, "tool");

        assert.equal(controlSkillMixed.kind, "skill");
        assert.equal(controlSkillMixed.repo, SKILL_REPO);
        assert.equal(controlSkillMixed.path, SKILL_PATH);
        assert.equal(controlSkillMixed.server, null);
        assert.equal(controlSkillMixed.version, SKILL_COMMIT);

        const expected = expectedUpdateOutcome(setting, revision.matches);
        assert.equal(alphaMixed.outcome, expected.outcome);
        assert.equal(
          alphaMixed.requiresHumanApproval,
          expected.requiresHumanApproval,
        );
        assert.equal(betaMixed.outcome, expected.outcome);
        assert.equal(
          betaMixed.requiresHumanApproval,
          expected.requiresHumanApproval,
        );

        assert.equal(controlToolMixed.outcome, "allowed");
        assert.equal(controlToolMixed.requiresHumanApproval, false);
        assert.equal(controlSkillMixed.outcome, "allowed");
        assert.equal(controlSkillMixed.requiresHumanApproval, false);

        for (const entry of mixed) {
          assert.equal(Object.isFrozen(entry), true);
        }

        // Repeatability check: pure evaluation produces identical output.
        assert.deepEqual(decideMixedBelt(input), mixed);
      }
    }
  }
});

test("omitting one server item in the intervening revision still restores exact outcomes when it returns", () => {
  const omissionCases = [
    {
      label: "beta-omitted",
      omitInR2: "beta",
      r2Belt: { includeAlpha: true, alphaFp: FP_V2, includeBeta: false },
      r2Facts: { includeAlpha: true, alphaFp: FP_V2, includeBeta: false },
      survivingId: ALPHA_ID,
      omittedId: BETA_ID,
      survivingFp: FP_V2,
    },
    {
      label: "alpha-omitted",
      omitInR2: "alpha",
      r2Belt: { includeAlpha: false, includeBeta: true, betaFp: FP_V1 },
      r2Facts: { includeAlpha: false, includeBeta: true, betaFp: FP_V1 },
      survivingId: BETA_ID,
      omittedId: ALPHA_ID,
      survivingFp: FP_V1,
    },
  ];

  for (const scenario of omissionCases) {
    for (const operation of OPERATIONS) {
      for (const setting of SETTINGS) {
        const r1 = decideMixedBelt(
          deepFreeze({
            belt: makeBelt({ alphaFp: FP_V1, betaFp: FP_V2 }),
            operation,
            scope: SCOPE,
            scopeId: SCOPE_ID,
            setting,
            ...makeFacts({ setting, operation, alphaFp: FP_V1, betaFp: FP_V2 }),
          }),
        );
        assert.equal(r1.length, 4);
        for (const entry of r1) {
          assert.equal(entry.outcome, "allowed");
          assert.equal(entry.requiresHumanApproval, false);
        }

        const r2Facts = makeFacts({
          setting,
          operation,
          ...scenario.r2Facts,
        });
        const r2 = decideMixedBelt(
          deepFreeze({
            belt: makeBelt(scenario.r2Belt),
            operation,
            scope: SCOPE,
            scopeId: SCOPE_ID,
            setting,
            ...r2Facts,
          }),
        );
        assert.equal(r2.length, 3, `${scenario.label}/${operation}/${setting}`);
        const r2Map = byItemId(r2);
        assert.equal(r2Map.has(scenario.omittedId), false);

        const survivingEvidence =
          setting === "never-ask"
            ? r2Facts.evidence
            : baselineEvidence(
                setting,
                operation,
                scenario.survivingId,
                scenario.survivingId === ALPHA_ID
                  ? BASELINE_VERSIONS.alpha
                  : BASELINE_VERSIONS.beta,
              );
        const survivingDirect = directDecision({
          operation,
          setting,
          itemId: scenario.survivingId,
          currentVersion: scenario.survivingFp,
          evidence: survivingEvidence,
        });
        assert.deepEqual(
          pickDecision(r2Map.get(scenario.survivingId)),
          pickDecision(survivingDirect),
        );
        const expected = expectedUpdateOutcome(setting, false);
        assert.equal(r2Map.get(scenario.survivingId).outcome, expected.outcome);
        assert.equal(r2Map.get(CONTROL_TOOL_ID).outcome, "allowed");
        assert.equal(r2Map.get(SKILL_ID).outcome, "allowed");

        const r3Facts = makeFacts({
          setting,
          operation,
          alphaFp: FP_V1,
          betaFp: FP_V2,
        });
        const r3 = decideMixedBelt(
          deepFreeze({
            belt: makeBelt({ alphaFp: FP_V1, betaFp: FP_V2 }),
            operation,
            scope: SCOPE,
            scopeId: SCOPE_ID,
            setting,
            ...r3Facts,
          }),
        );
        assert.equal(r3.length, 4);
        const r3Map = byItemId(r3);
        for (const [itemId, version] of [
          [ALPHA_ID, FP_V1],
          [BETA_ID, FP_V2],
          [CONTROL_TOOL_ID, FP_CONTROL],
          [SKILL_ID, SKILL_COMMIT],
        ]) {
          const direct = directDecision({
            operation,
            setting,
            itemId,
            currentVersion: version,
            evidence:
              setting === "never-ask"
                ? r3Facts.evidence
                : baselineEvidence(setting, operation, itemId, version),
          });
          assert.deepEqual(
            pickDecision(r3Map.get(itemId)),
            pickDecision(direct),
          );
          assert.equal(r3Map.get(itemId).outcome, "allowed");
          assert.equal(r3Map.get(itemId).requiresHumanApproval, false);
        }
      }
    }
  }
});

test("missing current fact on one server stays unverified without affecting the other server or controls", () => {
  for (const operation of OPERATIONS) {
    for (const setting of SETTINGS) {
      const belt = makeBelt({ alphaFp: FP_V2, betaFp: FP_V1 });
      const facts = makeFacts({
        setting,
        operation,
        includeAlpha: false,
        betaFp: FP_V1,
      });

      const mixed = decideMixedBelt(
        deepFreeze({
          belt,
          operation,
          scope: SCOPE,
          scopeId: SCOPE_ID,
          setting,
          ...facts,
        }),
      );
      const mapped = byItemId(mixed);
      const alphaDecision = mapped.get(ALPHA_ID);
      assert.equal(alphaDecision.outcome, "unverified");
      assert.equal(alphaDecision.requiresHumanApproval, true);
      assert.equal(alphaDecision.server, SERVER_ALPHA);
      assert.equal(alphaDecision.name, SHARED_TOOL_NAME);
      assert.equal(alphaDecision.version, FP_V2);

      const betaDirect = directDecision({
        operation,
        setting,
        itemId: BETA_ID,
        currentVersion: FP_V1,
        evidence:
          setting === "never-ask"
            ? facts.evidence
            : baselineEvidence(
                setting,
                operation,
                BETA_ID,
                BASELINE_VERSIONS.beta,
              ),
      });
      assert.deepEqual(
        pickDecision(mapped.get(BETA_ID)),
        pickDecision(betaDirect),
      );

      assert.equal(mapped.get(CONTROL_TOOL_ID).outcome, "allowed");
      assert.equal(mapped.get(SKILL_ID).outcome, "allowed");
    }
  }
});

test("newly added sibling tool asks under one-time and updates, and is allowed under never-ask scope evidence", () => {
  for (const operation of OPERATIONS) {
    for (const setting of SETTINGS) {
      const belt = makeBelt({
        alphaFp: FP_V2,
        betaFp: FP_V1,
        includeSibling: true,
        siblingFp: FP_SIBLING,
      });
      const facts = makeFacts({
        setting,
        operation,
        alphaFp: FP_V2,
        betaFp: FP_V1,
        includeSibling: true,
        siblingFp: FP_SIBLING,
        siblingIsNewItem: true,
        siblingScan: "passed",
      });

      const mixed = decideMixedBelt(
        deepFreeze({
          belt,
          operation,
          scope: SCOPE,
          scopeId: SCOPE_ID,
          setting,
          ...facts,
        }),
      );
      assert.equal(mixed.length, 5);
      const mapped = byItemId(mixed);

      const siblingDirect = directDecision({
        operation,
        setting,
        itemId: SIBLING_TOOL_ID,
        currentVersion: FP_SIBLING,
        isNewItem: true,
        scan: "passed",
        evidence: setting === "never-ask" ? facts.evidence : undefined,
      });
      const siblingMixed = mapped.get(SIBLING_TOOL_ID);
      assert.deepEqual(pickDecision(siblingMixed), pickDecision(siblingDirect));
      assert.equal(siblingMixed.server, SERVER_ALPHA);
      assert.equal(siblingMixed.name, SIBLING_TOOL_NAME);
      assert.equal(siblingMixed.version, FP_SIBLING);

      if (setting === "never-ask") {
        assert.equal(siblingMixed.outcome, "allowed");
        assert.equal(siblingMixed.requiresHumanApproval, false);
      } else {
        assert.equal(siblingMixed.outcome, "approval-required");
        assert.equal(siblingMixed.requiresHumanApproval, true);
      }

      const expectedCrossed = expectedUpdateOutcome(setting, false);
      assert.equal(mapped.get(ALPHA_ID).outcome, expectedCrossed.outcome);
      assert.equal(mapped.get(BETA_ID).outcome, expectedCrossed.outcome);
      assert.equal(mapped.get(CONTROL_TOOL_ID).outcome, "allowed");
      assert.equal(mapped.get(SKILL_ID).outcome, "allowed");
    }
  }
});

test("mismatched fingerprint, cross-server evidence, and failed scans are never treated as permission", () => {
  for (const operation of OPERATIONS) {
    for (const setting of SETTINGS) {
      // Mismatched fingerprint fact for alpha (belt has FP_V2, fact reports FP_V1).
      const mismatchBelt = makeBelt({ alphaFp: FP_V2, betaFp: FP_V1 });
      const mismatchFacts = makeFacts({
        setting,
        operation,
        alphaFp: FP_V1,
        betaFp: FP_V1,
      });
      const mismatchMap = byItemId(
        decideMixedBelt(
          deepFreeze({
            belt: mismatchBelt,
            operation,
            scope: SCOPE,
            scopeId: SCOPE_ID,
            setting,
            ...mismatchFacts,
          }),
        ),
      );
      assert.equal(mismatchMap.get(ALPHA_ID).outcome, "unverified");
      assert.equal(mismatchMap.get(ALPHA_ID).requiresHumanApproval, true);
      assert.equal(
        mismatchMap.get(BETA_ID).outcome,
        expectedUpdateOutcome(setting, false).outcome,
      );
      assert.equal(mismatchMap.get(CONTROL_TOOL_ID).outcome, "allowed");
      assert.equal(mismatchMap.get(SKILL_ID).outcome, "allowed");

      // Failed scan pauses only alpha across every setting and operation.
      const failedFacts = makeFacts({
        setting,
        operation,
        alphaFp: FP_V2,
        alphaScan: "failed",
        betaFp: FP_V1,
      });
      const failedMap = byItemId(
        decideMixedBelt(
          deepFreeze({
            belt: mismatchBelt,
            operation,
            scope: SCOPE,
            scopeId: SCOPE_ID,
            setting,
            ...failedFacts,
          }),
        ),
      );
      const failedDirect = directDecision({
        operation,
        setting,
        itemId: ALPHA_ID,
        currentVersion: FP_V2,
        scan: "failed",
        evidence:
          setting === "never-ask"
            ? failedFacts.evidence
            : baselineEvidence(
                setting,
                operation,
                ALPHA_ID,
                BASELINE_VERSIONS.alpha,
              ),
      });
      assert.deepEqual(
        pickDecision(failedMap.get(ALPHA_ID)),
        pickDecision(failedDirect),
      );
      assert.equal(failedMap.get(ALPHA_ID).outcome, "paused");
      assert.equal(failedMap.get(ALPHA_ID).requiresHumanApproval, true);
      assert.equal(failedMap.get(CONTROL_TOOL_ID).outcome, "allowed");
      assert.equal(failedMap.get(SKILL_ID).outcome, "allowed");

      // Cross-server evidence attached to alpha must not authorize alpha under non-scope settings.
      if (setting !== "never-ask") {
        const swappedEvidence = makeItemEvidence({
          setting,
          operations: [operation],
          itemId: BETA_ID,
          approvedVersion: FP_V2,
        });
        const swappedFacts = makeFacts({
          setting,
          operation,
          alphaFp: FP_V2,
          alphaEvidence: swappedEvidence,
          betaFp: FP_V1,
        });
        const swappedMap = byItemId(
          decideMixedBelt(
            deepFreeze({
              belt: mismatchBelt,
              operation,
              scope: SCOPE,
              scopeId: SCOPE_ID,
              setting,
              ...swappedFacts,
            }),
          ),
        );
        const swappedDirect = directDecision({
          operation,
          setting,
          itemId: ALPHA_ID,
          currentVersion: FP_V2,
          evidence: swappedEvidence,
        });
        assert.deepEqual(
          pickDecision(swappedMap.get(ALPHA_ID)),
          pickDecision(swappedDirect),
        );
        assert.equal(swappedMap.get(ALPHA_ID).outcome, "approval-required");
        assert.equal(swappedMap.get(ALPHA_ID).requiresHumanApproval, true);
      }
    }
  }
});

test("operation-specific evidence stays tied to its operation between download and load", () => {
  for (const setting of SETTINGS) {
    // Download-only evidence requested for load must require approval under every setting.
    const loadBelt = makeBelt({ alphaFp: FP_V2, betaFp: FP_V1 });
    const loadFacts = makeFacts({
      setting,
      operation: "load",
      evidenceOperation: "download",
      alphaFp: FP_V2,
      betaFp: FP_V1,
    });
    const loadMap = byItemId(
      decideMixedBelt(
        deepFreeze({
          belt: loadBelt,
          operation: "load",
          scope: SCOPE,
          scopeId: SCOPE_ID,
          setting,
          ...loadFacts,
        }),
      ),
    );
    for (const [itemId, version] of [
      [ALPHA_ID, FP_V2],
      [BETA_ID, FP_V1],
      [CONTROL_TOOL_ID, FP_CONTROL],
      [SKILL_ID, SKILL_COMMIT],
    ]) {
      const direct = directDecision({
        operation: "load",
        setting,
        itemId,
        currentVersion: version,
        evidence:
          setting === "never-ask"
            ? loadFacts.evidence
            : baselineEvidence(
                setting,
                "download",
                itemId,
                itemId === ALPHA_ID
                  ? BASELINE_VERSIONS.alpha
                  : itemId === BETA_ID
                    ? BASELINE_VERSIONS.beta
                    : version,
              ),
      });
      assert.deepEqual(pickDecision(loadMap.get(itemId)), pickDecision(direct));
      assert.equal(loadMap.get(itemId).outcome, "approval-required");
      assert.equal(loadMap.get(itemId).requiresHumanApproval, true);
    }

    // Load-only evidence requested for download matches direct decideApproval
    // (never-ask scope grant covers download when load is approved; other settings require approval).
    const dlFacts = makeFacts({
      setting,
      operation: "download",
      evidenceOperation: "load",
      alphaFp: FP_V2,
      betaFp: FP_V1,
    });
    const dlMap = byItemId(
      decideMixedBelt(
        deepFreeze({
          belt: loadBelt,
          operation: "download",
          scope: SCOPE,
          scopeId: SCOPE_ID,
          setting,
          ...dlFacts,
        }),
      ),
    );
    for (const [itemId, version] of [
      [ALPHA_ID, FP_V2],
      [BETA_ID, FP_V1],
      [CONTROL_TOOL_ID, FP_CONTROL],
      [SKILL_ID, SKILL_COMMIT],
    ]) {
      const direct = directDecision({
        operation: "download",
        setting,
        itemId,
        currentVersion: version,
        evidence:
          setting === "never-ask"
            ? dlFacts.evidence
            : baselineEvidence(
                setting,
                "load",
                itemId,
                itemId === ALPHA_ID
                  ? BASELINE_VERSIONS.alpha
                  : itemId === BETA_ID
                    ? BASELINE_VERSIONS.beta
                    : version,
              ),
      });
      assert.deepEqual(pickDecision(dlMap.get(itemId)), pickDecision(direct));
      if (setting === "never-ask") {
        const isControl = itemId === CONTROL_TOOL_ID || itemId === SKILL_ID;
        assert.equal(
          dlMap.get(itemId).outcome,
          isControl ? "allowed" : "soft-warning",
        );
        assert.equal(dlMap.get(itemId).requiresHumanApproval, false);
      } else {
        assert.equal(dlMap.get(itemId).outcome, "approval-required");
        assert.equal(dlMap.get(itemId).requiresHumanApproval, true);
      }
    }
  }
});
