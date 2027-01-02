import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { explainApprovalOperationGaps } from "../packages/core/src/approval-operation-gaps.ts";
import { compareApprovalReviewByOperation } from "../packages/core/src/approval-review-by-operation.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const REPO = "github.com/example/skills";
const SCOPE = "belt";
const SCOPE_ID = "belt:demo";
const COMMIT_V1 = "1111111111111111111111111111111111111111";
const COMMIT_V2 = "2222222222222222222222222222222222222222";
const FP_V1 = `sha256:${"a".repeat(64)}`;
const FP_V2 = `sha256:${"b".repeat(64)}`;

function deepFreeze(value) {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) {
      deepFreeze(value[key]);
    }
  }
  return value;
}

function makeEvidence({
  setting,
  itemId,
  approvedVersion,
  operations,
  observedVersions,
}) {
  return {
    valid: true,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting,
    operations,
    ...(itemId === undefined ? {} : { itemId }),
    ...(approvedVersion === undefined ? {} : { approvedVersion }),
    ...(observedVersions === undefined ? {} : { observedVersions }),
  };
}

function buildBelt(members) {
  const skills = members
    .filter((member) => member.kind === "skill")
    .map((member) => ({
      kind: "skill",
      name: member.name,
      repo: member.repo,
      path: member.path,
      commit: member.version,
    }));

  const toolsByServer = new Map();
  for (const member of members) {
    if (member.kind !== "tool") continue;
    const list = toolsByServer.get(member.server) ?? [];
    list.push({ name: member.name, fingerprint: member.version });
    toolsByServer.set(member.server, list);
  }
  const tools = [...toolsByServer.entries()].map(([server, serverTools]) => ({
    kind: "tool",
    server,
    tools: serverTools,
  }));

  return { items: [...skills, ...tools] };
}

function evaluateMixedStage(operation, setting, members) {
  const belt = buildBelt(members);
  const skillFacts = members
    .filter((member) => member.kind === "skill")
    .map((member) => ({
      repo: member.repo,
      path: member.path,
      commit: member.version,
      isNewItem: member.isNewItem ?? false,
      scan: member.scan ?? "passed",
      ...(Object.hasOwn(member, "evidence")
        ? { evidence: member.evidence }
        : {}),
    }));
  const toolFacts = members
    .filter((member) => member.kind === "tool")
    .map((member) => ({
      server: member.server,
      name: member.name,
      fingerprint: member.version,
      isNewItem: member.isNewItem ?? false,
      scan: member.scan ?? "passed",
      ...(Object.hasOwn(member, "evidence")
        ? { evidence: member.evidence }
        : {}),
    }));
  return decideMixedBelt({
    belt,
    operation,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting,
    skillFacts,
    toolFacts,
  });
}

function toApprovalFacts(operation, setting, member) {
  return {
    operation,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting,
    itemId: member.itemId,
    currentVersion: member.version,
    isNewItem: member.isNewItem ?? false,
    scan: member.scan ?? "passed",
    ...(Object.hasOwn(member, "evidence") ? { evidence: member.evidence } : {}),
  };
}

function pickDecision(value) {
  return {
    outcome: value.outcome,
    reason: value.reason,
    requiresHumanApproval: value.requiresHumanApproval,
  };
}

function makeSkill(path, version, setting, options = {}) {
  const itemId = `${REPO}/${path}`;
  return {
    kind: "skill",
    itemId,
    name: options.name ?? "shared-name",
    repo: REPO,
    path,
    server: null,
    version,
    isNewItem: options.isNewItem ?? false,
    scan: options.scan ?? "passed",
    evidence:
      "evidence" in options
        ? options.evidence
        : makeEvidence({
            setting,
            itemId,
            approvedVersion: options.approvedVersion ?? version,
            operations: options.operations ?? ["download", "load"],
          }),
  };
}

function makeTool(server, version, setting, options = {}) {
  const name = options.name ?? "shared-tool";
  const itemId = `${server}/${name}`;
  return {
    kind: "tool",
    itemId,
    name,
    repo: null,
    path: null,
    server,
    version,
    isNewItem: options.isNewItem ?? false,
    scan: options.scan ?? "passed",
    evidence:
      "evidence" in options
        ? options.evidence
        : makeEvidence({
            setting,
            itemId,
            approvedVersion: options.approvedVersion ?? version,
            operations: options.operations ?? ["download", "load"],
          }),
  };
}

test("pairs equal names across folders and servers with reversed load order", () => {
  const setting = "one-time";
  const downloadMembers = [
    makeSkill("skills/alpha", COMMIT_V1, setting),
    makeSkill("skills/beta", COMMIT_V1, setting),
    makeTool("server-a", FP_V1, setting),
    makeTool("server-b", FP_V1, setting),
  ];
  const loadMembers = [...downloadMembers].reverse();

  const downloadDecisions = evaluateMixedStage(
    "download",
    setting,
    downloadMembers,
  );
  const loadDecisions = evaluateMixedStage("load", setting, loadMembers);
  const paired = compareApprovalReviewByOperation(
    downloadDecisions,
    loadDecisions,
  );

  assert.equal(paired.entries.length, 4);
  for (const member of downloadMembers) {
    const entry = paired.entries.find((row) => row.itemId === member.itemId);
    assert.ok(entry, `missing paired entry for ${member.itemId}`);
    assert.equal(entry.missingDownload, false);
    assert.equal(entry.missingLoad, false);
    assert.equal(entry.versionMismatch, false);

    const downloadFacts = toApprovalFacts("download", setting, member);
    const loadFacts = toApprovalFacts("load", setting, member);
    const directDownload = decideApproval(downloadFacts);
    const directLoad = decideApproval(loadFacts);
    const journey = explainApprovalOperationGaps({
      itemId: member.itemId,
      steps: [
        { operation: "download", facts: downloadFacts },
        { operation: "load", facts: loadFacts },
      ],
    });

    assert.deepEqual(pickDecision(entry.download), directDownload);
    assert.deepEqual(pickDecision(entry.load), directLoad);
    assert.deepEqual(pickDecision(journey.steps[0]), directDownload);
    assert.deepEqual(pickDecision(journey.steps[1]), directLoad);
    assert.equal(journey.firstUnresolvedStep, null);
    assert.equal(journey.steps[0].status, "completed");
    assert.equal(journey.steps[1].status, "completed");
  }
});

test("single version change and independent operation coverage agree across views", () => {
  const setting = "one-time-plus-updates";
  const downloadMembers = [
    makeSkill("skills/alpha", COMMIT_V1, setting, {
      operations: ["download", "load"],
      approvedVersion: COMMIT_V1,
    }),
    makeSkill("skills/beta", COMMIT_V1, setting, {
      operations: ["download"],
      approvedVersion: COMMIT_V1,
    }),
    makeTool("server-a", FP_V1, setting, {
      operations: ["load"],
      approvedVersion: FP_V1,
    }),
    makeTool("server-b", FP_V1, setting, {
      operations: ["download", "load"],
      approvedVersion: FP_V1,
    }),
  ];
  // Reverse load order and change only skills/alpha's commit between stages.
  const loadMembers = [
    makeTool("server-b", FP_V1, setting, {
      operations: ["download", "load"],
      approvedVersion: FP_V1,
    }),
    makeTool("server-a", FP_V1, setting, {
      operations: ["load"],
      approvedVersion: FP_V1,
    }),
    makeSkill("skills/beta", COMMIT_V1, setting, {
      operations: ["download"],
      approvedVersion: COMMIT_V1,
    }),
    makeSkill("skills/alpha", COMMIT_V2, setting, {
      operations: ["download", "load"],
      approvedVersion: COMMIT_V1,
    }),
  ];

  const downloadDecisions = evaluateMixedStage(
    "download",
    setting,
    downloadMembers,
  );
  const loadDecisions = evaluateMixedStage("load", setting, loadMembers);
  const paired = compareApprovalReviewByOperation(
    downloadDecisions,
    loadDecisions,
  );

  assert.equal(paired.entries.length, 4);
  const byId = new Map(paired.entries.map((entry) => [entry.itemId, entry]));

  for (const downloadMember of downloadMembers) {
    const loadMember = loadMembers.find(
      (candidate) => candidate.itemId === downloadMember.itemId,
    );
    const entry = byId.get(downloadMember.itemId);
    const downloadFacts = toApprovalFacts("download", setting, downloadMember);
    const loadFacts = toApprovalFacts("load", setting, loadMember);
    const directDownload = decideApproval(downloadFacts);
    const directLoad = decideApproval(loadFacts);
    const journey = explainApprovalOperationGaps({
      itemId: downloadMember.itemId,
      steps: [
        { operation: "download", facts: downloadFacts },
        { operation: "load", facts: loadFacts },
      ],
    });

    assert.deepEqual(pickDecision(entry.download), directDownload);
    assert.deepEqual(pickDecision(entry.load), directLoad);
    assert.deepEqual(pickDecision(journey.steps[0]), directDownload);
    assert.deepEqual(pickDecision(journey.steps[1]), directLoad);
  }

  const alpha = byId.get(`${REPO}/skills/alpha`);
  assert.equal(alpha.versionMismatch, true);
  assert.equal(alpha.download.version, COMMIT_V1);
  assert.equal(alpha.load.version, COMMIT_V2);
  assert.equal(alpha.download.outcome, "allowed");
  assert.equal(alpha.load.outcome, "soft-warning");

  const beta = byId.get(`${REPO}/skills/beta`);
  assert.equal(beta.versionMismatch, false);
  assert.equal(beta.questionOnlyAtLoad, true);
  assert.equal(beta.download.outcome, "allowed");
  assert.equal(beta.load.outcome, "approval-required");

  const serverA = byId.get("server-a/shared-tool");
  assert.equal(serverA.versionMismatch, false);
  assert.equal(serverA.questionOnlyAtDownload, true);
  assert.equal(serverA.download.outcome, "approval-required");
  assert.equal(serverA.load.outcome, "allowed");

  const serverAJourney = explainApprovalOperationGaps({
    itemId: "server-a/shared-tool",
    steps: [
      {
        operation: "download",
        facts: toApprovalFacts("download", setting, downloadMembers[2]),
      },
      {
        operation: "load",
        facts: toApprovalFacts("load", setting, loadMembers[1]),
      },
    ],
  });
  assert.equal(serverAJourney.firstUnresolvedStep, 0);
  assert.equal(serverAJourney.steps[0].status, "unresolved");
  assert.equal(serverAJourney.steps[1].status, "hypothetical");
  assert.equal(serverAJourney.steps[1].outcome, "allowed");

  const serverB = byId.get("server-b/shared-tool");
  assert.equal(serverB.versionMismatch, false);
  assert.equal(serverB.questionAtBoth, false);
  assert.equal(serverB.questionOnlyAtDownload, false);
  assert.equal(serverB.questionOnlyAtLoad, false);
  const serverBJourney = explainApprovalOperationGaps({
    itemId: "server-b/shared-tool",
    steps: [
      {
        operation: "download",
        facts: toApprovalFacts("download", setting, downloadMembers[3]),
      },
      {
        operation: "load",
        facts: toApprovalFacts("load", setting, loadMembers[0]),
      },
    ],
  });
  assert.equal(serverBJourney.firstUnresolvedStep, null);
  assert.equal(serverBJourney.steps[0].status, "completed");
  assert.equal(serverBJourney.steps[1].status, "completed");
});

test("keeps hypothetical load distinct from executable next step after question or pause", () => {
  const cases = [
    {
      label: "earlier question",
      setting: "one-time",
      download: makeTool("server-a", FP_V1, "one-time", {
        operations: ["load"],
      }),
      load: makeTool("server-a", FP_V1, "one-time", {
        operations: ["load"],
      }),
      expectedDownloadOutcome: "approval-required",
      expectedFirstUnresolved: 0,
      expectedLoadStatus: "hypothetical",
    },
    {
      label: "earlier pause",
      setting: "never-ask",
      download: makeSkill("skills/paused", COMMIT_V1, "never-ask", {
        scan: "failed",
        evidence: makeEvidence({
          setting: "never-ask",
          operations: ["download", "load"],
          observedVersions: [
            { itemId: `${REPO}/skills/paused`, version: COMMIT_V1 },
          ],
        }),
      }),
      load: makeSkill("skills/paused", COMMIT_V1, "never-ask", {
        scan: "passed",
        evidence: makeEvidence({
          setting: "never-ask",
          operations: ["download", "load"],
          observedVersions: [
            { itemId: `${REPO}/skills/paused`, version: COMMIT_V1 },
          ],
        }),
      }),
      expectedDownloadOutcome: "paused",
      expectedFirstUnresolved: 0,
      expectedLoadStatus: "hypothetical",
    },
    {
      label: "executable next step",
      setting: "one-time",
      download: makeSkill("skills/ready", COMMIT_V1, "one-time"),
      load: makeSkill("skills/ready", COMMIT_V1, "one-time"),
      expectedDownloadOutcome: "allowed",
      expectedFirstUnresolved: null,
      expectedLoadStatus: "completed",
    },
  ];

  for (const scenario of cases) {
    const downloadDecisions = evaluateMixedStage("download", scenario.setting, [
      scenario.download,
    ]);
    const loadDecisions = evaluateMixedStage("load", scenario.setting, [
      scenario.load,
    ]);
    const entry = compareApprovalReviewByOperation(
      downloadDecisions,
      loadDecisions,
    ).entries[0];
    const downloadFacts = toApprovalFacts(
      "download",
      scenario.setting,
      scenario.download,
    );
    const loadFacts = toApprovalFacts("load", scenario.setting, scenario.load);
    const directDownload = decideApproval(downloadFacts);
    const directLoad = decideApproval(loadFacts);
    const journey = explainApprovalOperationGaps({
      itemId: scenario.download.itemId,
      steps: [
        { operation: "download", facts: downloadFacts },
        { operation: "load", facts: loadFacts },
      ],
    });

    assert.equal(
      entry.download.outcome,
      scenario.expectedDownloadOutcome,
      scenario.label,
    );
    assert.equal(entry.load.outcome, "allowed", scenario.label);
    assert.equal(entry.loadQuestion, false, scenario.label);
    assert.deepEqual(
      pickDecision(entry.download),
      directDownload,
      scenario.label,
    );
    assert.deepEqual(pickDecision(entry.load), directLoad, scenario.label);
    assert.deepEqual(
      pickDecision(journey.steps[0]),
      directDownload,
      scenario.label,
    );
    assert.deepEqual(
      pickDecision(journey.steps[1]),
      directLoad,
      scenario.label,
    );
    assert.equal(
      journey.firstUnresolvedStep,
      scenario.expectedFirstUnresolved,
      scenario.label,
    );
    assert.equal(
      journey.steps[1].status,
      scenario.expectedLoadStatus,
      scenario.label,
    );
  }
});

test("handles missing evidence and disabled checks on updates consistently", () => {
  for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
    const missingEvidenceSkill = makeSkill(
      "skills/missing",
      COMMIT_V2,
      setting,
      {
        evidence: undefined,
      },
    );
    const disabledUpdateTool = makeTool("server-u", FP_V2, setting, {
      scan: "disabled",
      approvedVersion: FP_V1,
    });
    const approvedDisabledTool = makeTool("server-ok", FP_V2, setting, {
      scan: "disabled",
      approvedVersion: FP_V2,
    });

    const downloadMembers = [
      missingEvidenceSkill,
      disabledUpdateTool,
      approvedDisabledTool,
    ];
    const loadMembers = [...downloadMembers].reverse();

    const downloadDecisions = evaluateMixedStage(
      "download",
      setting,
      downloadMembers,
    );
    const loadDecisions = evaluateMixedStage("load", setting, loadMembers);
    const paired = compareApprovalReviewByOperation(
      downloadDecisions,
      loadDecisions,
    );
    const byId = new Map(paired.entries.map((entry) => [entry.itemId, entry]));

    for (const member of downloadMembers) {
      const entry = byId.get(member.itemId);
      const downloadFacts = toApprovalFacts("download", setting, member);
      const loadFacts = toApprovalFacts("load", setting, member);
      const directDownload = decideApproval(downloadFacts);
      const directLoad = decideApproval(loadFacts);
      const journey = explainApprovalOperationGaps({
        itemId: member.itemId,
        steps: [
          { operation: "download", facts: downloadFacts },
          { operation: "load", facts: loadFacts },
        ],
      });

      assert.deepEqual(pickDecision(entry.download), directDownload, setting);
      assert.deepEqual(pickDecision(entry.load), directLoad, setting);
      assert.deepEqual(pickDecision(journey.steps[0]), directDownload, setting);
      assert.deepEqual(pickDecision(journey.steps[1]), directLoad, setting);
    }

    const missingEntry = byId.get(`${REPO}/skills/missing`);
    assert.equal(missingEntry.download.outcome, "approval-required", setting);
    assert.equal(missingEntry.load.outcome, "approval-required", setting);
    assert.equal(missingEntry.questionAtBoth, true, setting);

    const disabledUpdateEntry = byId.get("server-u/shared-tool");
    assert.equal(
      disabledUpdateEntry.download.outcome,
      "approval-required",
      setting,
    );
    assert.equal(
      disabledUpdateEntry.load.outcome,
      "approval-required",
      setting,
    );
    assert.equal(disabledUpdateEntry.questionAtBoth, true, setting);
    const disabledUpdateJourney = explainApprovalOperationGaps({
      itemId: disabledUpdateTool.itemId,
      steps: [
        {
          operation: "download",
          facts: toApprovalFacts("download", setting, disabledUpdateTool),
        },
        {
          operation: "load",
          facts: toApprovalFacts("load", setting, disabledUpdateTool),
        },
      ],
    });
    assert.equal(disabledUpdateJourney.firstUnresolvedStep, 0, setting);
    assert.equal(disabledUpdateJourney.steps[0].status, "unresolved", setting);
    assert.equal(
      disabledUpdateJourney.steps[1].status,
      "hypothetical",
      setting,
    );

    const approvedDisabledEntry = byId.get("server-ok/shared-tool");
    assert.equal(approvedDisabledEntry.download.outcome, "allowed", setting);
    assert.equal(approvedDisabledEntry.load.outcome, "allowed", setting);
    assert.equal(approvedDisabledEntry.questionAtBoth, false, setting);
  }

  const omittedDownloadFacts = explainApprovalOperationGaps({
    itemId: `${REPO}/skills/omitted`,
    steps: [
      { operation: "download" },
      {
        operation: "load",
        facts: toApprovalFacts(
          "load",
          "one-time",
          makeSkill("skills/omitted", COMMIT_V1, "one-time"),
        ),
      },
    ],
  });
  assert.equal(omittedDownloadFacts.firstUnresolvedStep, 0);
  assert.equal(omittedDownloadFacts.steps[0].outcome, "unverified");
  assert.equal(omittedDownloadFacts.steps[0].status, "unresolved");
  assert.equal(omittedDownloadFacts.steps[1].outcome, "allowed");
  assert.equal(omittedDownloadFacts.steps[1].status, "hypothetical");
});

test("evaluates pure frozen inputs without mutating or granting permissions", () => {
  const setting = "one-time";
  const downloadMembers = deepFreeze([
    makeSkill("skills/pure", COMMIT_V1, setting),
    makeTool("server-pure", FP_V1, setting),
  ]);
  const loadMembers = deepFreeze([...downloadMembers].reverse());

  const downloadDecisions = evaluateMixedStage(
    "download",
    setting,
    downloadMembers,
  );
  const loadDecisions = evaluateMixedStage("load", setting, loadMembers);
  const paired = compareApprovalReviewByOperation(
    downloadDecisions,
    loadDecisions,
  );

  assert.equal(Object.isFrozen(downloadDecisions), true);
  assert.equal(Object.isFrozen(loadDecisions), true);
  assert.equal(Object.isFrozen(paired), true);
  assert.equal(Object.isFrozen(paired.entries), true);

  for (const member of downloadMembers) {
    const downloadFacts = deepFreeze(
      toApprovalFacts("download", setting, member),
    );
    const loadFacts = deepFreeze(toApprovalFacts("load", setting, member));
    const directDownload = decideApproval(downloadFacts);
    const directLoad = decideApproval(loadFacts);
    const journey = explainApprovalOperationGaps(
      deepFreeze({
        itemId: member.itemId,
        steps: [
          { operation: "download", facts: downloadFacts },
          { operation: "load", facts: loadFacts },
        ],
      }),
    );

    assert.equal(Object.isFrozen(directDownload), true);
    assert.equal(Object.isFrozen(directLoad), true);
    assert.equal(Object.isFrozen(journey), true);
    assert.equal(Object.isFrozen(journey.steps), true);
  }
});
