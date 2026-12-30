import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
  return value;
}

function skillEvidence({ setting, operations, approvedVersion }) {
  return deepFreeze({
    valid: true,
    scope: "skill",
    scopeId: "skill:writer",
    setting,
    operations: [...operations],
    itemId: "skill:writer",
    approvedVersion,
  });
}

function skillSnapshot({
  label,
  operation = "load",
  setting = "one-time",
  currentVersion = "v1",
  scan = "passed",
  evidence,
}) {
  return deepFreeze({
    label,
    facts: {
      operation,
      scope: "skill",
      scopeId: "skill:writer",
      setting,
      itemId: "skill:writer",
      currentVersion,
      isNewItem: false,
      scan,
      ...(evidence === undefined ? {} : { evidence }),
    },
  });
}

function buildLifecycleSequence() {
  const exactV1Load = skillEvidence({
    setting: "one-time",
    operations: ["load"],
    approvedVersion: "v1",
  });
  const updatesV1Load = skillEvidence({
    setting: "one-time-plus-updates",
    operations: ["load"],
    approvedVersion: "v1",
  });
  const returnedExactV2Load = skillEvidence({
    setting: "one-time",
    operations: ["load"],
    approvedVersion: "v2",
  });
  const unrelatedProviderEvidence = deepFreeze({
    valid: true,
    scope: "provider",
    scopeId: "provider:unrelated",
    setting: "never-ask",
    operations: ["search", "download", "load"],
  });

  return [
    // 1. No evidence
    {
      ...skillSnapshot({ label: "no-evidence:load-v1" }),
      expectedOutcome: "approval-required",
      expectedHumanApproval: true,
    },
    {
      ...skillSnapshot({
        label: "no-evidence:download-v1",
        operation: "download",
      }),
      expectedOutcome: "approval-required",
      expectedHumanApproval: true,
    },
    // 2. One exact version (load covered at v1, download not covered)
    {
      ...skillSnapshot({
        label: "exact-v1:load-v1",
        currentVersion: "v1",
        evidence: exactV1Load,
      }),
      expectedOutcome: "allowed",
      expectedHumanApproval: false,
    },
    {
      ...skillSnapshot({
        label: "exact-v1:load-v2",
        currentVersion: "v2",
        evidence: exactV1Load,
      }),
      expectedOutcome: "approval-required",
      expectedHumanApproval: true,
    },
    {
      ...skillSnapshot({
        label: "exact-v1:download-v1",
        operation: "download",
        currentVersion: "v1",
        evidence: exactV1Load,
      }),
      expectedOutcome: "approval-required",
      expectedHumanApproval: true,
    },
    // 3. Updates covered (load covered with updates from v1, download still uncovered)
    {
      ...skillSnapshot({
        label: "updates-v1:load-v1",
        setting: "one-time-plus-updates",
        currentVersion: "v1",
        evidence: updatesV1Load,
      }),
      expectedOutcome: "allowed",
      expectedHumanApproval: false,
    },
    {
      ...skillSnapshot({
        label: "updates-v1:load-v2",
        setting: "one-time-plus-updates",
        currentVersion: "v2",
        evidence: updatesV1Load,
      }),
      expectedOutcome: "soft-warning",
      expectedHumanApproval: false,
    },
    {
      ...skillSnapshot({
        label: "updates-v1:download-v2",
        operation: "download",
        setting: "one-time-plus-updates",
        currentVersion: "v2",
        evidence: updatesV1Load,
      }),
      expectedOutcome: "approval-required",
      expectedHumanApproval: true,
    },
    // Unrelated provider snapshot and cross-scope attempt
    {
      label: "unrelated-provider:search",
      facts: deepFreeze({
        operation: "search",
        scope: "provider",
        scopeId: "provider:unrelated",
        setting: "never-ask",
        evidence: unrelatedProviderEvidence,
      }),
      expectedOutcome: "allowed",
      expectedHumanApproval: false,
    },
    {
      ...skillSnapshot({
        label: "unrelated-provider:cannot-cover-skill",
        currentVersion: "v2",
        evidence: unrelatedProviderEvidence,
      }),
      expectedOutcome: "approval-required",
      expectedHumanApproval: true,
    },
    // Failed scan check supplied as data
    {
      ...skillSnapshot({
        label: "failed-scan:updates-v1-load-v2",
        setting: "one-time-plus-updates",
        currentVersion: "v2",
        scan: "failed",
        evidence: updatesV1Load,
      }),
      expectedOutcome: "paused",
      expectedHumanApproval: true,
    },
    {
      ...skillSnapshot({
        label: "failed-scan:exact-v1-download-v1",
        operation: "download",
        currentVersion: "v1",
        scan: "failed",
        evidence: exactV1Load,
      }),
      expectedOutcome: "paused",
      expectedHumanApproval: true,
    },
    // 4. Return to one-time coverage at v2
    {
      ...skillSnapshot({
        label: "return-one-time-v2:load-v2",
        setting: "one-time",
        currentVersion: "v2",
        evidence: returnedExactV2Load,
      }),
      expectedOutcome: "allowed",
      expectedHumanApproval: false,
    },
    {
      ...skillSnapshot({
        label: "return-one-time-v2:load-v3",
        setting: "one-time",
        currentVersion: "v3",
        evidence: returnedExactV2Load,
      }),
      expectedOutcome: "approval-required",
      expectedHumanApproval: true,
    },
    {
      ...skillSnapshot({
        label: "return-one-time-v2:load-v1",
        setting: "one-time",
        currentVersion: "v1",
        evidence: returnedExactV2Load,
      }),
      expectedOutcome: "approval-required",
      expectedHumanApproval: true,
    },
    // 5. Removal (no evidence again)
    {
      ...skillSnapshot({
        label: "removed:load-v2",
        setting: "one-time",
        currentVersion: "v2",
      }),
      expectedOutcome: "approval-required",
      expectedHumanApproval: true,
    },
    {
      ...skillSnapshot({
        label: "removed:load-v3",
        setting: "one-time-plus-updates",
        currentVersion: "v3",
      }),
      expectedOutcome: "approval-required",
      expectedHumanApproval: true,
    },
    {
      ...skillSnapshot({
        label: "removed:download-v2",
        operation: "download",
        setting: "one-time",
        currentVersion: "v2",
      }),
      expectedOutcome: "approval-required",
      expectedHumanApproval: true,
    },
  ];
}

test("replaying frozen skill approval snapshots keeps decisions, flags, and reasons consistent", () => {
  const sequence = buildLifecycleSequence();
  const recorded = [];

  for (const step of sequence) {
    const result = decideApproval(step.facts);
    assert.equal(Object.isFrozen(result), true, step.label);
    assert.equal(result.outcome, step.expectedOutcome, step.label);
    assert.equal(
      result.requiresHumanApproval,
      step.expectedHumanApproval,
      step.label,
    );
    assert.ok(result.reason.length > 0, step.label);
    recorded.push(
      deepFreeze({
        label: step.label,
        result: {
          outcome: result.outcome,
          requiresHumanApproval: result.requiresHumanApproval,
          reason: result.reason,
        },
      }),
    );
  }

  // Replay earlier snapshots after later calls in both reverse and forward order.
  for (let i = sequence.length - 1; i >= 0; i -= 1) {
    const step = sequence[i];
    const replayed = decideApproval(step.facts);
    assert.deepStrictEqual(
      {
        outcome: replayed.outcome,
        requiresHumanApproval: replayed.requiresHumanApproval,
        reason: replayed.reason,
      },
      recorded[i].result,
      `reverse replay: ${step.label}`,
    );
  }

  for (let i = 0; i < sequence.length; i += 1) {
    const step = sequence[i];
    const replayed = decideApproval(step.facts);
    assert.deepStrictEqual(
      {
        outcome: replayed.outcome,
        requiresHumanApproval: replayed.requiresHumanApproval,
        reason: replayed.reason,
      },
      recorded[i].result,
      `forward replay: ${step.label}`,
    );
  }
});

test("legacy disclosure flag cannot change any decision, flag, or reason during replay", () => {
  const sequence = buildLifecycleSequence();
  const baseline = sequence.map((step) => decideApproval(step.facts));

  for (const disclosed of [true, false]) {
    for (let i = 0; i < sequence.length; i += 1) {
      const step = sequence[i];
      const withLegacyFlag = deepFreeze({
        ...step.facts,
        tableRowDisclosed: disclosed,
      });
      const result = decideApproval(withLegacyFlag);
      assert.deepStrictEqual(
        result,
        baseline[i],
        `${step.label} with tableRowDisclosed=${disclosed}`,
      );
    }
  }
});

test("distinct operations keep independent coverage across replays", () => {
  const loadUpdates = skillEvidence({
    setting: "one-time-plus-updates",
    operations: ["load"],
    approvedVersion: "v1",
  });
  const downloadExact = skillEvidence({
    setting: "one-time",
    operations: ["download"],
    approvedVersion: "v1",
  });
  const unrelatedProvider = deepFreeze({
    valid: true,
    scope: "provider",
    scopeId: "provider:unrelated",
    setting: "never-ask",
    operations: ["download", "load"],
  });

  const loadV2 = skillSnapshot({
    label: "load-updates-v2",
    operation: "load",
    setting: "one-time-plus-updates",
    currentVersion: "v2",
    evidence: loadUpdates,
  }).facts;
  const downloadV1 = skillSnapshot({
    label: "download-exact-v1",
    operation: "download",
    setting: "one-time",
    currentVersion: "v1",
    evidence: downloadExact,
  }).facts;
  const downloadV2 = skillSnapshot({
    label: "download-exact-v2",
    operation: "download",
    setting: "one-time",
    currentVersion: "v2",
    evidence: downloadExact,
  }).facts;
  const providerLoad = deepFreeze({
    operation: "load",
    scope: "provider",
    scopeId: "provider:unrelated",
    setting: "never-ask",
    itemId: "skill:provider-item",
    currentVersion: "v1",
    isNewItem: true,
    scan: "passed",
    evidence: unrelatedProvider,
  });
  const failedLoad = skillSnapshot({
    label: "load-updates-v2-failed-scan",
    operation: "load",
    setting: "one-time-plus-updates",
    currentVersion: "v2",
    scan: "failed",
    evidence: loadUpdates,
  }).facts;

  const firstLoadV2 = decideApproval(loadV2);
  const firstDownloadV1 = decideApproval(downloadV1);
  const firstDownloadV2 = decideApproval(downloadV2);

  assert.equal(firstLoadV2.outcome, "soft-warning");
  assert.equal(firstLoadV2.requiresHumanApproval, false);
  assert.equal(firstDownloadV1.outcome, "allowed");
  assert.equal(firstDownloadV1.requiresHumanApproval, false);
  assert.equal(firstDownloadV2.outcome, "approval-required");
  assert.equal(firstDownloadV2.requiresHumanApproval, true);

  // Interleave unrelated provider and failed scan calls.
  assert.equal(decideApproval(providerLoad).outcome, "allowed");
  assert.equal(decideApproval(failedLoad).outcome, "paused");

  // Replaying earlier operation snapshots yields identical results.
  assert.deepStrictEqual(decideApproval(loadV2), firstLoadV2);
  assert.deepStrictEqual(decideApproval(downloadV1), firstDownloadV1);
  assert.deepStrictEqual(decideApproval(downloadV2), firstDownloadV2);
});

test("missing evidence after removal never infers permission from prior calls", () => {
  // Prior approved sequence for the same skill.
  const priorSteps = [
    skillSnapshot({
      label: "prior-exact-v1",
      setting: "one-time",
      currentVersion: "v1",
      evidence: skillEvidence({
        setting: "one-time",
        operations: ["search", "download", "load", "unload"],
        approvedVersion: "v1",
      }),
    }).facts,
    skillSnapshot({
      label: "prior-updates-v1",
      setting: "one-time-plus-updates",
      currentVersion: "v2",
      evidence: skillEvidence({
        setting: "one-time-plus-updates",
        operations: ["load"],
        approvedVersion: "v1",
      }),
    }).facts,
    skillSnapshot({
      label: "prior-return-one-time-v2",
      setting: "one-time",
      currentVersion: "v2",
      evidence: skillEvidence({
        setting: "one-time",
        operations: ["load"],
        approvedVersion: "v2",
      }),
    }).facts,
  ];
  assert.equal(decideApproval(priorSteps[0]).outcome, "allowed");
  assert.equal(decideApproval(priorSteps[1]).outcome, "soft-warning");
  assert.equal(decideApproval(priorSteps[2]).outcome, "allowed");

  // After removal, missing evidence requires human approval for every operation.
  for (const setting of ["one-time", "one-time-plus-updates"]) {
    for (const operation of ["search", "download", "load", "unload"]) {
      const removed = deepFreeze({
        operation,
        scope: "skill",
        scopeId: "skill:writer",
        setting,
        itemId: "skill:writer",
        currentVersion: "v2",
        isNewItem: false,
        scan: "passed",
      });
      const result = decideApproval(removed);
      assert.equal(
        result.outcome,
        "approval-required",
        `${setting}/${operation}`,
      );
      assert.equal(result.requiresHumanApproval, true);
      assert.ok(result.reason.length > 0);
    }
  }

  // A failed scan after removal still pauses rather than allowing or inferring consent.
  const failedAfterRemoval = skillSnapshot({
    label: "failed-after-removal",
    operation: "load",
    setting: "one-time",
    currentVersion: "v2",
    scan: "failed",
  }).facts;
  const paused = decideApproval(failedAfterRemoval);
  assert.equal(paused.outcome, "paused");
  assert.equal(paused.requiresHumanApproval, true);
});
