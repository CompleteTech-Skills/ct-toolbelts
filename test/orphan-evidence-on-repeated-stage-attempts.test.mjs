import assert from "node:assert/strict";
import test from "node:test";
import { reconcileMixedBeltFacts } from "../packages/core/src/approval-orphan-facts.ts";
import { summarizeApprovalRepeatedAttemptAmbiguity } from "../packages/core/src/approval-repeated-attempt-ambiguity.ts";

const REPO = "github.com/example-org/synthetic";
const SKILL_PATH = "skills/check-links";
const SKILL_ID = `${REPO}/${SKILL_PATH}`;
const SKILL_COMMIT = "0123456789abcdef0123456789abcdef01234567";

const SHARED_NAME = "check_links";
const ALPHA_SERVER = "server-alpha";
const BETA_SERVER = "server-beta";
const ALPHA_ID = `${ALPHA_SERVER}/${SHARED_NAME}`;
const BETA_ID = `${BETA_SERVER}/${SHARED_NAME}`;

const ALPHA_V1 = `sha256:${"a".repeat(64)}`;
const BETA_V1 = `sha256:${"b".repeat(64)}`;
const BETA_V2 = `sha256:${"c".repeat(64)}`;

const SCOPE_ID = "belt:orphan-repeat-review";

function approvalEvidence({
  setting,
  operations,
  itemId,
  approvedVersion,
  valid = true,
}) {
  return Object.freeze({
    valid,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting,
    operations: Object.freeze([...operations]),
    itemId,
    approvedVersion,
  });
}

function initialBelt() {
  return Object.freeze({
    items: Object.freeze([
      Object.freeze({
        kind: "skill",
        name: SHARED_NAME,
        repo: REPO,
        path: SKILL_PATH,
        commit: SKILL_COMMIT,
      }),
      Object.freeze({
        kind: "tool",
        server: ALPHA_SERVER,
        tools: Object.freeze([
          Object.freeze({ name: SHARED_NAME, fingerprint: ALPHA_V1 }),
        ]),
      }),
      Object.freeze({
        kind: "tool",
        server: BETA_SERVER,
        tools: Object.freeze([
          Object.freeze({ name: SHARED_NAME, fingerprint: BETA_V1 }),
        ]),
      }),
    ]),
  });
}

function changedBelt() {
  return Object.freeze({
    items: Object.freeze([
      Object.freeze({
        kind: "skill",
        name: SHARED_NAME,
        repo: REPO,
        path: SKILL_PATH,
        commit: SKILL_COMMIT,
      }),
      Object.freeze({
        kind: "tool",
        server: BETA_SERVER,
        tools: Object.freeze([
          Object.freeze({ name: SHARED_NAME, fingerprint: BETA_V2 }),
        ]),
      }),
    ]),
  });
}

function skillFact({ commit = SKILL_COMMIT, evidence, scan = "passed" }) {
  return Object.freeze({
    repo: REPO,
    path: SKILL_PATH,
    commit,
    isNewItem: false,
    scan,
    ...(evidence === undefined ? {} : { evidence }),
  });
}

function toolFact({ server, fingerprint, evidence, scan = "passed" }) {
  return Object.freeze({
    server,
    name: SHARED_NAME,
    fingerprint,
    isNewItem: false,
    scan,
    ...(evidence === undefined ? {} : { evidence }),
  });
}

function stageItemFromDecision(decision, facts) {
  return Object.freeze({
    kind: decision.kind,
    itemId: decision.itemId,
    version: decision.version,
    facts,
    decision,
  });
}

function findDecision(decisions, itemId) {
  const match = decisions.find((entry) => entry.itemId === itemId);
  assert.ok(match, `expected decision for ${itemId}`);
  return match;
}

function findGroup(groups, kind, itemId, version) {
  const match = groups.find(
    (group) =>
      group.kind === kind &&
      group.itemId === itemId &&
      group.version === version,
  );
  assert.ok(match, `expected group for ${kind} ${itemId}@${version}`);
  return match;
}

function sortGroups(groups) {
  return [...groups].sort((left, right) =>
    `${left.kind}\0${left.itemId}\0${left.version}`.localeCompare(
      `${right.kind}\0${right.itemId}\0${right.version}`,
    ),
  );
}

function plainCounts(counts) {
  return counts.map(({ outcome, attempts, unmatchedAttempts }) => ({
    outcome,
    attempts,
    unmatchedAttempts,
  }));
}

function makeEvidenceBundle(setting, operation) {
  return {
    skill: approvalEvidence({
      setting,
      operations: [operation],
      itemId: SKILL_ID,
      approvedVersion: SKILL_COMMIT,
    }),
    alphaV1: approvalEvidence({
      setting,
      operations: [operation],
      itemId: ALPHA_ID,
      approvedVersion: ALPHA_V1,
    }),
    betaV1: approvalEvidence({
      setting,
      operations: [operation],
      itemId: BETA_ID,
      approvedVersion: BETA_V1,
    }),
    betaV2: approvalEvidence({
      setting,
      operations: [operation],
      itemId: BETA_ID,
      approvedVersion: BETA_V2,
    }),
  };
}

test("tracks orphan and mismatched tool fact positions separately across shuffled inputs", () => {
  const belt = changedBelt();
  const ev = makeEvidenceBundle("one-time", "download");

  const alphaOrphan = toolFact({
    server: ALPHA_SERVER,
    fingerprint: ALPHA_V1,
    evidence: ev.alphaV1,
  });
  const betaMismatch = toolFact({
    server: BETA_SERVER,
    fingerprint: BETA_V1,
    evidence: ev.betaV1,
  });
  const betaCurrentWithOldEvidence = toolFact({
    server: BETA_SERVER,
    fingerprint: BETA_V2,
    evidence: ev.betaV1,
  });
  const skillCurrent = skillFact({ evidence: ev.skill });

  const orders = [
    {
      label: "alpha-betaV1-betaV2",
      toolFacts: [alphaOrphan, betaMismatch, betaCurrentWithOldEvidence],
      orphanIndices: [0],
      mismatchIndices: [1],
    },
    {
      label: "betaV2-alpha-betaV1",
      toolFacts: [betaCurrentWithOldEvidence, alphaOrphan, betaMismatch],
      orphanIndices: [1],
      mismatchIndices: [2],
    },
    {
      label: "betaV1-betaV2-alpha",
      toolFacts: [betaMismatch, betaCurrentWithOldEvidence, alphaOrphan],
      orphanIndices: [2],
      mismatchIndices: [0],
    },
  ];

  for (const order of orders) {
    const input = Object.freeze({
      belt,
      operation: "download",
      scope: "belt",
      scopeId: SCOPE_ID,
      setting: "one-time",
      skillFacts: Object.freeze([skillCurrent]),
      toolFacts: Object.freeze([...order.toolFacts]),
    });
    const reconciled = reconcileMixedBeltFacts(input);
    assert.equal(Object.isFrozen(reconciled), true);
    assert.equal(Object.isFrozen(reconciled.decisions), true);
    assert.equal(Object.isFrozen(reconciled.orphanFacts), true);
    assert.equal(Object.isFrozen(reconciled.versionMismatches), true);

    assert.deepEqual(
      reconciled.orphanFacts.map(({ kind, index, fact }) => [
        kind,
        index,
        fact.server,
        fact.fingerprint,
      ]),
      order.orphanIndices.map((index) => [
        "tool",
        index,
        ALPHA_SERVER,
        ALPHA_V1,
      ]),
      order.label,
    );
    assert.deepEqual(
      reconciled.versionMismatches.map(({ kind, index, fact }) => [
        kind,
        index,
        fact.server,
        fact.fingerprint,
      ]),
      order.mismatchIndices.map((index) => [
        "tool",
        index,
        BETA_SERVER,
        BETA_V1,
      ]),
      order.label,
    );

    const skillDecision = findDecision(reconciled.decisions, SKILL_ID);
    const betaDecision = findDecision(reconciled.decisions, BETA_ID);
    assert.equal(skillDecision.kind, "skill");
    assert.equal(skillDecision.name, SHARED_NAME);
    assert.equal(skillDecision.outcome, "allowed");
    assert.equal(skillDecision.requiresHumanApproval, false);

    // Having both V1 and V2 facts for the surviving tool stays fail-closed.
    assert.equal(betaDecision.kind, "tool");
    assert.equal(betaDecision.name, SHARED_NAME);
    assert.equal(betaDecision.version, BETA_V2);
    assert.equal(betaDecision.outcome, "unverified");
    assert.equal(betaDecision.requiresHumanApproval, true);
    assert.equal(reconciled.decisions.length, 2);
  }
});

test("surplus orphan and mismatched evidence never answers for the surviving tool", () => {
  const belt = changedBelt();
  for (const operation of ["download", "load"]) {
    for (const setting of ["one-time", "one-time-plus-updates"]) {
      const ev = makeEvidenceBundle(setting, operation);
      const result = reconcileMixedBeltFacts({
        belt,
        operation,
        scope: "belt",
        scopeId: SCOPE_ID,
        setting,
        skillFacts: [skillFact({ evidence: ev.skill })],
        toolFacts: [
          toolFact({
            server: ALPHA_SERVER,
            fingerprint: ALPHA_V1,
            evidence: ev.alphaV1,
          }),
          toolFact({
            server: BETA_SERVER,
            fingerprint: BETA_V1,
            evidence: ev.betaV1,
          }),
        ],
      });

      assert.deepEqual(
        result.orphanFacts.map(({ kind, index }) => [kind, index]),
        [["tool", 0]],
      );
      assert.deepEqual(
        result.versionMismatches.map(({ kind, index }) => [kind, index]),
        [["tool", 1]],
      );
      assert.equal(result.decisions.length, 2);

      const skillDecision = findDecision(result.decisions, SKILL_ID);
      const betaDecision = findDecision(result.decisions, BETA_ID);
      assert.equal(skillDecision.outcome, "allowed");
      assert.equal(betaDecision.outcome, "unverified");
      assert.equal(betaDecision.requiresHumanApproval, true);
    }
  }
});

test("summarizes repeated download and load attempts across belt change under one-time vs update coverage", () => {
  const before = initialBelt();
  const after = changedBelt();

  for (const setting of ["one-time", "one-time-plus-updates"]) {
    const dlEv = makeEvidenceBundle(setting, "download");
    const ldEv = makeEvidenceBundle(setting, "load");

    const beforeDownload = reconcileMixedBeltFacts({
      belt: before,
      operation: "download",
      scope: "belt",
      scopeId: SCOPE_ID,
      setting,
      skillFacts: [skillFact({ evidence: dlEv.skill })],
      toolFacts: [
        toolFact({
          server: ALPHA_SERVER,
          fingerprint: ALPHA_V1,
          evidence: dlEv.alphaV1,
        }),
        toolFact({
          server: BETA_SERVER,
          fingerprint: BETA_V1,
          evidence: dlEv.betaV1,
        }),
      ],
    });
    const beforeLoad = reconcileMixedBeltFacts({
      belt: before,
      operation: "load",
      scope: "belt",
      scopeId: SCOPE_ID,
      setting,
      skillFacts: [skillFact({ evidence: ldEv.skill })],
      toolFacts: [
        toolFact({
          server: ALPHA_SERVER,
          fingerprint: ALPHA_V1,
          evidence: ldEv.alphaV1,
        }),
        toolFact({
          server: BETA_SERVER,
          fingerprint: BETA_V1,
          evidence: ldEv.betaV1,
        }),
      ],
    });
    assert.deepEqual(beforeDownload.orphanFacts, []);
    assert.deepEqual(beforeDownload.versionMismatches, []);
    assert.deepEqual(beforeLoad.orphanFacts, []);
    assert.deepEqual(beforeLoad.versionMismatches, []);

    // After the belt loses server-alpha and changes server-beta to V2,
    // surplus orphan alpha evidence is supplied alongside betaV2.
    const afterDownloadOld = reconcileMixedBeltFacts({
      belt: after,
      operation: "download",
      scope: "belt",
      scopeId: SCOPE_ID,
      setting,
      skillFacts: [skillFact({ evidence: dlEv.skill })],
      toolFacts: [
        toolFact({
          server: ALPHA_SERVER,
          fingerprint: ALPHA_V1,
          evidence: dlEv.alphaV1,
        }),
        toolFact({
          server: BETA_SERVER,
          fingerprint: BETA_V2,
          evidence: dlEv.betaV1,
        }),
      ],
    });
    const afterDownloadNew = reconcileMixedBeltFacts({
      belt: after,
      operation: "download",
      scope: "belt",
      scopeId: SCOPE_ID,
      setting,
      skillFacts: [skillFact({ evidence: dlEv.skill })],
      toolFacts: [
        toolFact({
          server: ALPHA_SERVER,
          fingerprint: ALPHA_V1,
          evidence: dlEv.alphaV1,
        }),
        toolFact({
          server: BETA_SERVER,
          fingerprint: BETA_V2,
          evidence: dlEv.betaV2,
        }),
      ],
    });
    const afterLoadOld = reconcileMixedBeltFacts({
      belt: after,
      operation: "load",
      scope: "belt",
      scopeId: SCOPE_ID,
      setting,
      skillFacts: [skillFact({ evidence: ldEv.skill })],
      toolFacts: [
        toolFact({
          server: ALPHA_SERVER,
          fingerprint: ALPHA_V1,
          evidence: ldEv.alphaV1,
        }),
        toolFact({
          server: BETA_SERVER,
          fingerprint: BETA_V2,
          evidence: ldEv.betaV1,
        }),
      ],
    });

    for (const reconciled of [
      afterDownloadOld,
      afterDownloadNew,
      afterLoadOld,
    ]) {
      assert.deepEqual(
        reconciled.orphanFacts.map(({ kind, index }) => [kind, index]),
        [["tool", 0]],
      );
      assert.deepEqual(reconciled.versionMismatches, []);
    }

    const expectedChangedOutcome =
      setting === "one-time" ? "approval-required" : "soft-warning";
    assert.equal(
      findDecision(afterDownloadOld.decisions, BETA_ID).outcome,
      expectedChangedOutcome,
    );
    assert.equal(
      findDecision(afterDownloadOld.decisions, BETA_ID).requiresHumanApproval,
      setting === "one-time",
    );
    assert.equal(
      findDecision(afterDownloadNew.decisions, BETA_ID).outcome,
      "allowed",
    );
    assert.equal(
      findDecision(afterLoadOld.decisions, BETA_ID).outcome,
      expectedChangedOutcome,
    );

    // Unequal retry counts:
    // - skill (same display name): 2 downloads vs 1 load
    // - alphaV1 (removed tool): 1 download vs 0 load (missing stage)
    // - betaV2 (surviving changed tool): 3 downloads (2 old, 1 new) vs 2 loads (old)
    const downloadAttempts = [
      stageItemFromDecision(
        findDecision(afterDownloadOld.decisions, SKILL_ID),
        { operation: "download", setting, itemId: SKILL_ID },
      ),
      stageItemFromDecision(
        findDecision(afterDownloadNew.decisions, SKILL_ID),
        { operation: "download", setting, itemId: SKILL_ID },
      ),
      stageItemFromDecision(findDecision(beforeDownload.decisions, ALPHA_ID), {
        operation: "download",
        setting,
        itemId: ALPHA_ID,
      }),
      stageItemFromDecision(findDecision(afterDownloadOld.decisions, BETA_ID), {
        operation: "download",
        setting,
        itemId: BETA_ID,
      }),
      stageItemFromDecision(findDecision(afterDownloadOld.decisions, BETA_ID), {
        operation: "download",
        setting,
        itemId: BETA_ID,
      }),
      stageItemFromDecision(findDecision(afterDownloadNew.decisions, BETA_ID), {
        operation: "download",
        setting,
        itemId: BETA_ID,
      }),
    ];
    const loadAttempts = [
      stageItemFromDecision(findDecision(afterLoadOld.decisions, SKILL_ID), {
        operation: "load",
        setting,
        itemId: SKILL_ID,
      }),
      stageItemFromDecision(findDecision(afterLoadOld.decisions, BETA_ID), {
        operation: "load",
        setting,
        itemId: BETA_ID,
      }),
      stageItemFromDecision(findDecision(afterLoadOld.decisions, BETA_ID), {
        operation: "load",
        setting,
        itemId: BETA_ID,
      }),
    ];

    const summary = summarizeApprovalRepeatedAttemptAmbiguity({
      download: downloadAttempts,
      load: loadAttempts,
    });
    assert.equal(Object.isFrozen(summary), true);
    assert.equal(summary.length, 3);

    const skillGroup = findGroup(summary, "skill", SKILL_ID, SKILL_COMMIT);
    assert.equal(skillGroup.classification, "interchangeable-repeats");
    assert.equal(skillGroup.unmatchedAttempts, 1);
    assert.deepEqual(plainCounts(skillGroup.download), [
      { outcome: "allowed", attempts: 2, unmatchedAttempts: 1 },
    ]);
    assert.deepEqual(plainCounts(skillGroup.load), [
      { outcome: "allowed", attempts: 1, unmatchedAttempts: 0 },
    ]);

    const alphaGroup = findGroup(summary, "tool", ALPHA_ID, ALPHA_V1);
    assert.equal(alphaGroup.classification, "unmatched");
    assert.equal(alphaGroup.unmatchedAttempts, 1);
    assert.deepEqual(plainCounts(alphaGroup.download), [
      { outcome: "allowed", attempts: 1, unmatchedAttempts: 1 },
    ]);
    assert.deepEqual(plainCounts(alphaGroup.load), []);

    const betaGroup = findGroup(summary, "tool", BETA_ID, BETA_V2);
    assert.equal(betaGroup.classification, "ambiguous-repeats");
    assert.equal(betaGroup.unmatchedAttempts, 1);
    assert.deepEqual(plainCounts(betaGroup.download), [
      { outcome: "allowed", attempts: 1, unmatchedAttempts: null },
      { outcome: expectedChangedOutcome, attempts: 2, unmatchedAttempts: null },
    ]);
    assert.deepEqual(plainCounts(betaGroup.load), [
      { outcome: expectedChangedOutcome, attempts: 2, unmatchedAttempts: null },
    ]);

    // Shuffling the stage lists produces the same grouped result.
    const shuffled = summarizeApprovalRepeatedAttemptAmbiguity({
      download: [
        downloadAttempts[4],
        downloadAttempts[1],
        downloadAttempts[5],
        downloadAttempts[2],
        downloadAttempts[0],
        downloadAttempts[3],
      ],
      load: [loadAttempts[2], loadAttempts[0], loadAttempts[1]],
    });
    assert.deepEqual(sortGroups(shuffled), sortGroups(summary));
  }
});

test("cross-operation evidence never satisfies a missing download or load stage", () => {
  const belt = changedBelt();
  const downloadOnly = makeEvidenceBundle("one-time", "download");
  const loadResult = reconcileMixedBeltFacts({
    belt,
    operation: "load",
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "one-time",
    skillFacts: [skillFact({ evidence: downloadOnly.skill })],
    toolFacts: [
      toolFact({
        server: ALPHA_SERVER,
        fingerprint: ALPHA_V1,
        evidence: downloadOnly.alphaV1,
      }),
      toolFact({
        server: BETA_SERVER,
        fingerprint: BETA_V2,
        evidence: downloadOnly.betaV2,
      }),
    ],
  });

  assert.deepEqual(
    loadResult.orphanFacts.map(({ kind, index }) => [kind, index]),
    [["tool", 0]],
  );
  assert.deepEqual(loadResult.versionMismatches, []);

  for (const itemId of [SKILL_ID, BETA_ID]) {
    const decision = findDecision(loadResult.decisions, itemId);
    assert.equal(decision.outcome, "approval-required");
    assert.equal(decision.requiresHumanApproval, true);
  }

  // With only load attempts supplied, download stays missing and all attempts are unmatched.
  const stageOnlyLoad = summarizeApprovalRepeatedAttemptAmbiguity({
    download: [],
    load: [
      stageItemFromDecision(findDecision(loadResult.decisions, SKILL_ID), {
        operation: "load",
        setting: "one-time",
        itemId: SKILL_ID,
      }),
      stageItemFromDecision(findDecision(loadResult.decisions, BETA_ID), {
        operation: "load",
        setting: "one-time",
        itemId: BETA_ID,
      }),
      stageItemFromDecision(findDecision(loadResult.decisions, BETA_ID), {
        operation: "load",
        setting: "one-time",
        itemId: BETA_ID,
      }),
    ],
  });
  assert.equal(stageOnlyLoad.length, 2);
  const betaGroup = findGroup(stageOnlyLoad, "tool", BETA_ID, BETA_V2);
  assert.equal(betaGroup.classification, "unmatched");
  assert.equal(betaGroup.unmatchedAttempts, 2);
  assert.deepEqual(plainCounts(betaGroup.download), []);
  assert.deepEqual(plainCounts(betaGroup.load), [
    { outcome: "approval-required", attempts: 2, unmatchedAttempts: 2 },
  ]);
  const skillGroup = findGroup(stageOnlyLoad, "skill", SKILL_ID, SKILL_COMMIT);
  assert.equal(skillGroup.classification, "unmatched");
  assert.equal(skillGroup.unmatchedAttempts, 1);
  assert.deepEqual(plainCounts(skillGroup.download), []);
  assert.deepEqual(plainCounts(skillGroup.load), [
    { outcome: "approval-required", attempts: 1, unmatchedAttempts: 1 },
  ]);
});
