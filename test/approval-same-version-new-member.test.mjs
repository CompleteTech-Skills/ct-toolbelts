import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { discloseApprovalOperations } from "../packages/core/src/approval-operation-disclosure.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const REPO = "github.com/example/shared-skills";
const COMMIT_V1 = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_V2 = "fedcba9876543210fedcba9876543210fedcba98";
const FP_V1 = `sha256:${"a".repeat(64)}`;
const FP_V2 = `sha256:${"b".repeat(64)}`;
const BELT_SCOPE = "belt:shared-version-belt";
const SETTINGS = ["one-time", "one-time-plus-updates", "never-ask"];
const ITEM_OPERATIONS = ["download", "load", "unload"];

const ORIGINAL_SKILL = Object.freeze({
  kind: "skill",
  itemId: `${REPO}/alpha`,
  name: "alpha",
  repo: REPO,
  path: "alpha",
});
const ADDED_SKILL = Object.freeze({
  kind: "skill",
  itemId: `${REPO}/beta`,
  name: "beta",
  repo: REPO,
  path: "beta",
});
const ORIGINAL_TOOL = Object.freeze({
  kind: "tool",
  itemId: "server-a/inspect",
  server: "server-a",
  name: "inspect",
});
const ADDED_TOOL = Object.freeze({
  kind: "tool",
  itemId: "server-b/summarize",
  server: "server-b",
  name: "summarize",
});

function versionFor(member, versionKey) {
  if (member.kind === "skill") {
    return versionKey === "v1" ? COMMIT_V1 : COMMIT_V2;
  }
  return versionKey === "v1" ? FP_V1 : FP_V2;
}

function makeBelt(members, versionMap) {
  const items = [];
  for (const member of members) {
    const version = versionMap.get(member.itemId);
    if (member.kind === "skill") {
      items.push(
        Object.freeze({
          kind: "skill",
          name: member.name,
          repo: member.repo,
          path: member.path,
          commit: version,
        }),
      );
    } else {
      items.push(
        Object.freeze({
          kind: "tool",
          server: member.server,
          tools: Object.freeze([
            Object.freeze({ name: member.name, fingerprint: version }),
          ]),
        }),
      );
    }
  }
  return Object.freeze({ items: Object.freeze(items) });
}

function makeEvidence({
  setting,
  operations,
  scopeId = BELT_SCOPE,
  itemId,
  approvedVersion,
  observedVersions,
  valid = true,
}) {
  return Object.freeze({
    valid,
    scope: "belt",
    scopeId,
    setting,
    operations: Object.freeze([...operations]),
    ...(itemId === undefined ? {} : { itemId }),
    ...(approvedVersion === undefined ? {} : { approvedVersion }),
    ...(observedVersions === undefined
      ? {}
      : {
          observedVersions: Object.freeze(
            observedVersions.map((entry) => Object.freeze({ ...entry })),
          ),
        }),
  });
}

function memberEvidence(
  member,
  setting,
  version,
  operations = ITEM_OPERATIONS,
) {
  if (setting === "never-ask") {
    return makeEvidence({
      setting,
      operations,
      observedVersions: [{ itemId: member.itemId, version }],
    });
  }
  return makeEvidence({
    setting,
    operations,
    itemId: member.itemId,
    approvedVersion: version,
  });
}

function skillFact(member, commit, options = {}) {
  return {
    repo: member.repo,
    path: member.path,
    commit,
    ...(Object.hasOwn(options, "isNewItem")
      ? options.isNewItem === undefined
        ? {}
        : { isNewItem: options.isNewItem }
      : { isNewItem: false }),
    ...(Object.hasOwn(options, "scan")
      ? options.scan === undefined
        ? {}
        : { scan: options.scan }
      : { scan: "passed" }),
    ...(Object.hasOwn(options, "evidence")
      ? { evidence: options.evidence }
      : {}),
  };
}

function toolFact(member, fingerprint, options = {}) {
  return {
    server: member.server,
    name: member.name,
    fingerprint,
    ...(Object.hasOwn(options, "isNewItem")
      ? options.isNewItem === undefined
        ? {}
        : { isNewItem: options.isNewItem }
      : { isNewItem: false }),
    ...(Object.hasOwn(options, "scan")
      ? options.scan === undefined
        ? {}
        : { scan: options.scan }
      : { scan: "passed" }),
    ...(Object.hasOwn(options, "evidence")
      ? { evidence: options.evidence }
      : {}),
  };
}

function buildFacts(members, versionMap, overrides = new Map()) {
  const skillFacts = [];
  const toolFacts = [];
  for (const member of members) {
    const version = versionMap.get(member.itemId);
    const option = overrides.get(member.itemId) ?? {};
    if (member.kind === "skill") {
      skillFacts.push(skillFact(member, version, option));
    } else {
      toolFacts.push(toolFact(member, version, option));
    }
  }
  return { skillFacts, toolFacts };
}

function disclosureStatus(outcome) {
  switch (outcome) {
    case "allowed":
      return "allowed";
    case "approval-required":
      return "approval-required";
    case "paused":
      return "paused";
    case "soft-warning":
      return "update-warning";
    case "unverified":
      return "uncertain";
    default:
      throw new Error(`Unexpected outcome: ${outcome}`);
  }
}

function humanReviewFor(outcome) {
  return (
    outcome === "approval-required" ||
    outcome === "paused" ||
    outcome === "unverified"
  );
}

function assertDecision(row, outcome, label) {
  assert.equal(row.outcome, outcome, `${label}: outcome`);
  assert.equal(
    row.requiresHumanApproval,
    humanReviewFor(outcome),
    `${label}: requiresHumanApproval`,
  );
}

function rowById(rows, itemId) {
  const match = rows.find((row) => row.itemId === itemId);
  assert.ok(match, `expected decision row for ${itemId}`);
  return match;
}

function disclosureInputFor(
  member,
  setting,
  version,
  operations,
  options = {},
) {
  const input = {};
  for (const operation of operations) {
    const scan = Object.hasOwn(options, "scan") ? options.scan : "passed";
    const isNewItem = Object.hasOwn(options, "isNewItem")
      ? options.isNewItem
      : false;
    input[operation] = {
      operation,
      scope: "belt",
      scopeId: BELT_SCOPE,
      setting,
      itemId: member.itemId,
      currentVersion: version,
      isNewItem,
      scan,
      ...(Object.hasOwn(options, "evidence")
        ? { evidence: options.evidence }
        : {}),
    };
  }
  return input;
}

function crossCheckDisclosure(
  belt,
  members,
  versionMap,
  setting,
  overrides,
  expectedOutcomes,
  label,
) {
  const { skillFacts, toolFacts } = buildFacts(members, versionMap, overrides);
  for (const operation of ITEM_OPERATIONS) {
    const rows = decideMixedBelt({
      belt,
      operation,
      scope: "belt",
      scopeId: BELT_SCOPE,
      setting,
      skillFacts,
      toolFacts,
    });
    assert.equal(rows.length, members.length, `${label} (${operation}) count`);
    for (const member of members) {
      const expected = expectedOutcomes.get(member.itemId)[operation];
      assertDecision(
        rowById(rows, member.itemId),
        expected,
        `${label} ${setting} ${operation} ${member.itemId}`,
      );
    }
  }

  for (const member of members) {
    const option = overrides.get(member.itemId) ?? {};
    const disclosure = discloseApprovalOperations(
      disclosureInputFor(
        member,
        setting,
        versionMap.get(member.itemId),
        ITEM_OPERATIONS,
        option,
      ),
    );
    const searchRow = disclosure.find((row) => row.operation === "search");
    assert.equal(
      searchRow.status,
      "not-assessed",
      `${label} ${setting} ${member.itemId}: search stays unassessed`,
    );
    for (const operation of ITEM_OPERATIONS) {
      const row = disclosure.find((entry) => entry.operation === operation);
      assert.equal(
        row.status,
        disclosureStatus(expectedOutcomes.get(member.itemId)[operation]),
        `${label} ${setting} ${member.itemId} disclosure ${operation}`,
      );
    }
  }
}

test("new members sharing an exact version stay isolated through initial review, addition, update, and removal", async (t) => {
  for (const setting of SETTINGS) {
    await t.test(setting, () => {
      // Stage 1: Initial review of original skill and original tool at V1.
      const stage1Members = [ORIGINAL_SKILL, ORIGINAL_TOOL];
      const stage1Versions = new Map([
        [ORIGINAL_SKILL.itemId, versionFor(ORIGINAL_SKILL, "v1")],
        [ORIGINAL_TOOL.itemId, versionFor(ORIGINAL_TOOL, "v1")],
      ]);
      const stage1Belt = makeBelt(stage1Members, stage1Versions);
      const stage1Overrides = new Map([
        [
          ORIGINAL_SKILL.itemId,
          {
            isNewItem: false,
            evidence: memberEvidence(ORIGINAL_SKILL, setting, COMMIT_V1),
          },
        ],
        [
          ORIGINAL_TOOL.itemId,
          {
            isNewItem: false,
            evidence: memberEvidence(ORIGINAL_TOOL, setting, FP_V1),
          },
        ],
      ]);
      const stage1Expected = new Map([
        [
          ORIGINAL_SKILL.itemId,
          { download: "allowed", load: "allowed", unload: "allowed" },
        ],
        [
          ORIGINAL_TOOL.itemId,
          { download: "allowed", load: "allowed", unload: "allowed" },
        ],
      ]);
      crossCheckDisclosure(
        stage1Belt,
        stage1Members,
        stage1Versions,
        setting,
        stage1Overrides,
        stage1Expected,
        "initial-review",
      );

      // Stage 2: Addition of sibling folder and distinct tool with the exact same V1 version.
      const stage2Members = [
        ORIGINAL_SKILL,
        ADDED_SKILL,
        ORIGINAL_TOOL,
        ADDED_TOOL,
      ];
      const stage2Versions = new Map([
        [ORIGINAL_SKILL.itemId, COMMIT_V1],
        [ADDED_SKILL.itemId, COMMIT_V1],
        [ORIGINAL_TOOL.itemId, FP_V1],
        [ADDED_TOOL.itemId, FP_V1],
      ]);
      const stage2Belt = makeBelt(stage2Members, stage2Versions);
      const siblingSkillEvidence = memberEvidence(
        ORIGINAL_SKILL,
        setting,
        COMMIT_V1,
      );
      const siblingToolEvidence = memberEvidence(ORIGINAL_TOOL, setting, FP_V1);
      const stage2Overrides = new Map([
        [
          ORIGINAL_SKILL.itemId,
          { isNewItem: false, evidence: siblingSkillEvidence },
        ],
        [
          ADDED_SKILL.itemId,
          { isNewItem: true, evidence: siblingSkillEvidence },
        ],
        [
          ORIGINAL_TOOL.itemId,
          { isNewItem: false, evidence: siblingToolEvidence },
        ],
        [ADDED_TOOL.itemId, { isNewItem: true, evidence: siblingToolEvidence }],
      ]);
      const newMemberOutcome =
        setting === "never-ask" ? "allowed" : "approval-required";
      const stage2Expected = new Map([
        [
          ORIGINAL_SKILL.itemId,
          { download: "allowed", load: "allowed", unload: "allowed" },
        ],
        [
          ADDED_SKILL.itemId,
          {
            download: newMemberOutcome,
            load: newMemberOutcome,
            unload: newMemberOutcome,
          },
        ],
        [
          ORIGINAL_TOOL.itemId,
          { download: "allowed", load: "allowed", unload: "allowed" },
        ],
        [
          ADDED_TOOL.itemId,
          {
            download: newMemberOutcome,
            load: newMemberOutcome,
            unload: newMemberOutcome,
          },
        ],
      ]);
      crossCheckDisclosure(
        stage2Belt,
        stage2Members,
        stage2Versions,
        setting,
        stage2Overrides,
        stage2Expected,
        "addition-same-version",
      );

      // Without any matching evidence, new members require approval under every setting.
      const unapprovedOverrides = new Map([
        [
          ORIGINAL_SKILL.itemId,
          { isNewItem: false, evidence: siblingSkillEvidence },
        ],
        [ADDED_SKILL.itemId, { isNewItem: true, evidence: undefined }],
        [
          ORIGINAL_TOOL.itemId,
          { isNewItem: false, evidence: siblingToolEvidence },
        ],
        [ADDED_TOOL.itemId, { isNewItem: true, evidence: undefined }],
      ]);
      const unapprovedExpected = new Map([
        [
          ORIGINAL_SKILL.itemId,
          { download: "allowed", load: "allowed", unload: "allowed" },
        ],
        [
          ADDED_SKILL.itemId,
          {
            download: "approval-required",
            load: "approval-required",
            unload: "approval-required",
          },
        ],
        [
          ORIGINAL_TOOL.itemId,
          { download: "allowed", load: "allowed", unload: "allowed" },
        ],
        [
          ADDED_TOOL.itemId,
          {
            download: "approval-required",
            load: "approval-required",
            unload: "approval-required",
          },
        ],
      ]);
      crossCheckDisclosure(
        stage2Belt,
        stage2Members,
        stage2Versions,
        setting,
        unapprovedOverrides,
        unapprovedExpected,
        "addition-no-evidence",
      );

      // Stage 3: Subsequent update from V1 to V2 after both siblings have V1 evidence.
      const stage3Versions = new Map([
        [ORIGINAL_SKILL.itemId, COMMIT_V2],
        [ADDED_SKILL.itemId, COMMIT_V2],
        [ORIGINAL_TOOL.itemId, FP_V2],
        [ADDED_TOOL.itemId, FP_V2],
      ]);
      const stage3Belt = makeBelt(stage2Members, stage3Versions);
      const stage3Overrides = new Map([
        [
          ORIGINAL_SKILL.itemId,
          {
            isNewItem: false,
            evidence: memberEvidence(ORIGINAL_SKILL, setting, COMMIT_V1),
          },
        ],
        [
          ADDED_SKILL.itemId,
          {
            isNewItem: false,
            evidence: memberEvidence(ADDED_SKILL, setting, COMMIT_V1),
          },
        ],
        [
          ORIGINAL_TOOL.itemId,
          {
            isNewItem: false,
            evidence: memberEvidence(ORIGINAL_TOOL, setting, FP_V1),
          },
        ],
        [
          ADDED_TOOL.itemId,
          {
            isNewItem: false,
            evidence: memberEvidence(ADDED_TOOL, setting, FP_V1),
          },
        ],
      ]);
      const updateOutcome =
        setting === "one-time" ? "approval-required" : "soft-warning";
      const stage3Expected = new Map([
        [
          ORIGINAL_SKILL.itemId,
          { download: updateOutcome, load: updateOutcome, unload: "allowed" },
        ],
        [
          ADDED_SKILL.itemId,
          { download: updateOutcome, load: updateOutcome, unload: "allowed" },
        ],
        [
          ORIGINAL_TOOL.itemId,
          { download: updateOutcome, load: updateOutcome, unload: "allowed" },
        ],
        [
          ADDED_TOOL.itemId,
          { download: updateOutcome, load: updateOutcome, unload: "allowed" },
        ],
      ]);
      crossCheckDisclosure(
        stage3Belt,
        stage2Members,
        stage3Versions,
        setting,
        stage3Overrides,
        stage3Expected,
        "subsequent-update",
      );

      // Stage 4a: Remove original members from belt and facts; added members stand on their own V1 evidence.
      const stage4Members = [ADDED_SKILL, ADDED_TOOL];
      const stage4Versions = new Map([
        [ADDED_SKILL.itemId, COMMIT_V1],
        [ADDED_TOOL.itemId, FP_V1],
      ]);
      const stage4Belt = makeBelt(stage4Members, stage4Versions);
      const stage4OwnOverrides = new Map([
        [
          ADDED_SKILL.itemId,
          {
            isNewItem: false,
            evidence: memberEvidence(ADDED_SKILL, setting, COMMIT_V1),
          },
        ],
        [
          ADDED_TOOL.itemId,
          {
            isNewItem: false,
            evidence: memberEvidence(ADDED_TOOL, setting, FP_V1),
          },
        ],
      ]);
      const stage4OwnExpected = new Map([
        [
          ADDED_SKILL.itemId,
          { download: "allowed", load: "allowed", unload: "allowed" },
        ],
        [
          ADDED_TOOL.itemId,
          { download: "allowed", load: "allowed", unload: "allowed" },
        ],
      ]);
      crossCheckDisclosure(
        stage4Belt,
        stage4Members,
        stage4Versions,
        setting,
        stage4OwnOverrides,
        stage4OwnExpected,
        "after-original-removal-own-evidence",
      );

      // Stage 4b: After original removal, added members still holding only the removed sibling's evidence fail closed.
      const stage4SiblingOverrides = new Map([
        [
          ADDED_SKILL.itemId,
          { isNewItem: false, evidence: siblingSkillEvidence },
        ],
        [
          ADDED_TOOL.itemId,
          { isNewItem: false, evidence: siblingToolEvidence },
        ],
      ]);
      const staleSiblingOutcome =
        setting === "never-ask" ? "unverified" : "approval-required";
      const staleSiblingUnload =
        setting === "never-ask" ? "allowed" : "approval-required";
      const stage4SiblingExpected = new Map([
        [
          ADDED_SKILL.itemId,
          {
            download: staleSiblingOutcome,
            load: staleSiblingOutcome,
            unload: staleSiblingUnload,
          },
        ],
        [
          ADDED_TOOL.itemId,
          {
            download: staleSiblingOutcome,
            load: staleSiblingOutcome,
            unload: staleSiblingUnload,
          },
        ],
      ]);
      crossCheckDisclosure(
        stage4Belt,
        stage4Members,
        stage4Versions,
        setting,
        stage4SiblingOverrides,
        stage4SiblingExpected,
        "after-original-removal-sibling-evidence",
      );

      // Stage 4c: Original members remain in belt, omitted from supplied facts.
      for (const operation of ITEM_OPERATIONS) {
        const { skillFacts, toolFacts } = buildFacts(
          stage4Members,
          stage4Versions,
          stage4OwnOverrides,
        );
        const partialRows = decideMixedBelt({
          belt: stage2Belt,
          operation,
          scope: "belt",
          scopeId: BELT_SCOPE,
          setting,
          skillFacts,
          toolFacts,
        });
        assertDecision(
          rowById(partialRows, ORIGINAL_SKILL.itemId),
          "unverified",
          `omitted-original ${setting} ${operation} original-skill`,
        );
        assertDecision(
          rowById(partialRows, ORIGINAL_TOOL.itemId),
          "unverified",
          `omitted-original ${setting} ${operation} original-tool`,
        );
        assertDecision(
          rowById(partialRows, ADDED_SKILL.itemId),
          "allowed",
          `omitted-original ${setting} ${operation} added-skill`,
        );
        assertDecision(
          rowById(partialRows, ADDED_TOOL.itemId),
          "allowed",
          `omitted-original ${setting} ${operation} added-tool`,
        );
      }
    });
  }
});

test("download, load, and unload remain independent and search evidence stays separate", async (t) => {
  const members = [ORIGINAL_SKILL, ADDED_SKILL, ORIGINAL_TOOL, ADDED_TOOL];
  const versions = new Map([
    [ORIGINAL_SKILL.itemId, COMMIT_V1],
    [ADDED_SKILL.itemId, COMMIT_V1],
    [ORIGINAL_TOOL.itemId, FP_V1],
    [ADDED_TOOL.itemId, FP_V1],
  ]);
  const belt = makeBelt(members, versions);

  for (const setting of SETTINGS) {
    await t.test(setting, () => {
      for (const grantedOp of ITEM_OPERATIONS) {
        const overrides = new Map(
          members.map((member) => [
            member.itemId,
            {
              isNewItem: false,
              evidence: memberEvidence(
                member,
                setting,
                versions.get(member.itemId),
                [grantedOp],
              ),
            },
          ]),
        );
        const expected = new Map(
          members.map((member) => {
            const download =
              grantedOp === "download" ||
              (setting === "never-ask" && grantedOp === "load")
                ? "allowed"
                : "approval-required";
            const load = grantedOp === "load" ? "allowed" : "approval-required";
            const unload =
              grantedOp === "unload" ? "allowed" : "approval-required";
            return [member.itemId, { download, load, unload }];
          }),
        );
        crossCheckDisclosure(
          belt,
          members,
          versions,
          setting,
          overrides,
          expected,
          `single-op-${grantedOp}`,
        );
      }

      // Search evidence only allows search and never covers download, load, or unload.
      const searchEvidence = makeEvidence({ setting, operations: ["search"] });
      const baseFacts = buildFacts(members, versions);
      const searchRows = decideMixedBelt({
        belt,
        operation: "search",
        scope: "belt",
        scopeId: BELT_SCOPE,
        setting,
        evidence: searchEvidence,
        ...baseFacts,
      });
      for (const member of members) {
        assertDecision(
          rowById(searchRows, member.itemId),
          "allowed",
          `search-only ${setting} search ${member.itemId}`,
        );
      }

      for (const operation of ITEM_OPERATIONS) {
        const deniedRows = decideMixedBelt({
          belt,
          operation,
          scope: "belt",
          scopeId: BELT_SCOPE,
          setting,
          evidence: searchEvidence,
          ...baseFacts,
        });
        for (const member of members) {
          assertDecision(
            rowById(deniedRows, member.itemId),
            "approval-required",
            `search-only ${setting} ${operation} ${member.itemId}`,
          );
        }
      }

      // Item operation evidence never allows search.
      const itemOnlyEvidence = makeEvidence({
        setting,
        operations: ITEM_OPERATIONS,
      });
      const deniedSearch = decideMixedBelt({
        belt,
        operation: "search",
        scope: "belt",
        scopeId: BELT_SCOPE,
        setting,
        evidence: itemOnlyEvidence,
        ...baseFacts,
      });
      for (const member of members) {
        assertDecision(
          rowById(deniedSearch, member.itemId),
          "approval-required",
          `item-only ${setting} search ${member.itemId}`,
        );
      }

      // Disclosure keeps search row independent from item operations.
      const sample = disclosureInputFor(
        ADDED_SKILL,
        setting,
        COMMIT_V1,
        ITEM_OPERATIONS,
        {
          evidence: memberEvidence(
            ADDED_SKILL,
            setting,
            COMMIT_V1,
            ITEM_OPERATIONS,
          ),
        },
      );
      sample.search = {
        operation: "search",
        scope: "belt",
        scopeId: BELT_SCOPE,
        setting,
        evidence: searchEvidence,
      };
      const rows = discloseApprovalOperations(sample);
      assert.deepEqual(
        rows.map((row) => [row.operation, row.status]),
        [
          ["search", "allowed"],
          ["download", "allowed"],
          ["load", "allowed"],
          ["unload", "allowed"],
        ],
      );
      assert.equal(
        decideApproval({
          operation: "load",
          scope: "belt",
          scopeId: BELT_SCOPE,
          setting,
          itemId: ADDED_SKILL.itemId,
          currentVersion: COMMIT_V1,
          isNewItem: false,
          scan: "passed",
          evidence: searchEvidence,
        }).outcome,
        "approval-required",
      );
    });
  }
});

test("failed, missing, ambiguous, invalid, and disabled scan checks are enforced under every setting", async (t) => {
  const members = [ORIGINAL_SKILL, ADDED_SKILL, ORIGINAL_TOOL, ADDED_TOOL];
  const versions = new Map([
    [ORIGINAL_SKILL.itemId, COMMIT_V1],
    [ADDED_SKILL.itemId, COMMIT_V1],
    [ORIGINAL_TOOL.itemId, FP_V1],
    [ADDED_TOOL.itemId, FP_V1],
  ]);
  const belt = makeBelt(members, versions);

  for (const setting of SETTINGS) {
    await t.test(setting, () => {
      const baseOverrides = (scanValue) =>
        new Map([
          [
            ORIGINAL_SKILL.itemId,
            {
              isNewItem: false,
              scan: "passed",
              evidence: memberEvidence(ORIGINAL_SKILL, setting, COMMIT_V1),
            },
          ],
          [
            ADDED_SKILL.itemId,
            {
              isNewItem: false,
              scan: scanValue,
              evidence: memberEvidence(ADDED_SKILL, setting, COMMIT_V1),
            },
          ],
          [
            ORIGINAL_TOOL.itemId,
            {
              isNewItem: false,
              scan: "passed",
              evidence: memberEvidence(ORIGINAL_TOOL, setting, FP_V1),
            },
          ],
          [
            ADDED_TOOL.itemId,
            {
              isNewItem: false,
              scan: scanValue,
              evidence: memberEvidence(ADDED_TOOL, setting, FP_V1),
            },
          ],
        ]);

      // Failed scan pauses download and load under every setting, without pausing siblings or unload.
      crossCheckDisclosure(
        belt,
        members,
        versions,
        setting,
        baseOverrides("failed"),
        new Map([
          [
            ORIGINAL_SKILL.itemId,
            { download: "allowed", load: "allowed", unload: "allowed" },
          ],
          [
            ADDED_SKILL.itemId,
            { download: "paused", load: "paused", unload: "allowed" },
          ],
          [
            ORIGINAL_TOOL.itemId,
            { download: "allowed", load: "allowed", unload: "allowed" },
          ],
          [
            ADDED_TOOL.itemId,
            { download: "paused", load: "paused", unload: "allowed" },
          ],
        ]),
        "scan-failed",
      );

      // Missing scan is permitted before download, but unverified on load.
      crossCheckDisclosure(
        belt,
        members,
        versions,
        setting,
        baseOverrides("missing"),
        new Map([
          [
            ORIGINAL_SKILL.itemId,
            { download: "allowed", load: "allowed", unload: "allowed" },
          ],
          [
            ADDED_SKILL.itemId,
            { download: "allowed", load: "unverified", unload: "allowed" },
          ],
          [
            ORIGINAL_TOOL.itemId,
            { download: "allowed", load: "allowed", unload: "allowed" },
          ],
          [
            ADDED_TOOL.itemId,
            { download: "allowed", load: "unverified", unload: "allowed" },
          ],
        ]),
        "scan-missing",
      );

      // Ambiguous and invalid scan evidence are unverified on download and load.
      for (const scanValue of ["ambiguous", "invalid"]) {
        crossCheckDisclosure(
          belt,
          members,
          versions,
          setting,
          baseOverrides(scanValue),
          new Map([
            [
              ORIGINAL_SKILL.itemId,
              { download: "allowed", load: "allowed", unload: "allowed" },
            ],
            [
              ADDED_SKILL.itemId,
              { download: "unverified", load: "unverified", unload: "allowed" },
            ],
            [
              ORIGINAL_TOOL.itemId,
              { download: "allowed", load: "allowed", unload: "allowed" },
            ],
            [
              ADDED_TOOL.itemId,
              { download: "unverified", load: "unverified", unload: "allowed" },
            ],
          ]),
          `scan-${scanValue}`,
        );
      }

      // Omitted scan is unverified on download and load.
      const omittedFacts = buildFacts(
        members,
        versions,
        baseOverrides(undefined),
      );
      for (const operation of ["download", "load"]) {
        const rows = decideMixedBelt({
          belt,
          operation,
          scope: "belt",
          scopeId: BELT_SCOPE,
          setting,
          ...omittedFacts,
        });
        assertDecision(
          rowById(rows, ADDED_SKILL.itemId),
          "unverified",
          `scan-omitted ${setting} ${operation} added-skill`,
        );
        assertDecision(
          rowById(rows, ADDED_TOOL.itemId),
          "unverified",
          `scan-omitted ${setting} ${operation} added-tool`,
        );
        assertDecision(
          rowById(rows, ORIGINAL_SKILL.itemId),
          "allowed",
          `scan-omitted ${setting} ${operation} original-skill`,
        );
        assertDecision(
          rowById(rows, ORIGINAL_TOOL.itemId),
          "allowed",
          `scan-omitted ${setting} ${operation} original-tool`,
        );
      }

      // Disabled scan requires explicit item/version approval, even under never-ask.
      const disabledSiblingOverrides = new Map([
        [
          ORIGINAL_SKILL.itemId,
          {
            isNewItem: false,
            scan: "passed",
            evidence: memberEvidence(ORIGINAL_SKILL, setting, COMMIT_V1),
          },
        ],
        [
          ADDED_SKILL.itemId,
          {
            isNewItem: false,
            scan: "disabled",
            evidence: memberEvidence(ORIGINAL_SKILL, setting, COMMIT_V1),
          },
        ],
        [
          ORIGINAL_TOOL.itemId,
          {
            isNewItem: false,
            scan: "passed",
            evidence: memberEvidence(ORIGINAL_TOOL, setting, FP_V1),
          },
        ],
        [
          ADDED_TOOL.itemId,
          {
            isNewItem: false,
            scan: "disabled",
            evidence: memberEvidence(ORIGINAL_TOOL, setting, FP_V1),
          },
        ],
      ]);
      crossCheckDisclosure(
        belt,
        members,
        versions,
        setting,
        disabledSiblingOverrides,
        new Map([
          [
            ORIGINAL_SKILL.itemId,
            { download: "allowed", load: "allowed", unload: "allowed" },
          ],
          [
            ADDED_SKILL.itemId,
            {
              download: "approval-required",
              load: "approval-required",
              unload: setting === "never-ask" ? "allowed" : "approval-required",
            },
          ],
          [
            ORIGINAL_TOOL.itemId,
            { download: "allowed", load: "allowed", unload: "allowed" },
          ],
          [
            ADDED_TOOL.itemId,
            {
              download: "approval-required",
              load: "approval-required",
              unload: setting === "never-ask" ? "allowed" : "approval-required",
            },
          ],
        ]),
        "scan-disabled-sibling-evidence",
      );

      // Explicit item/version approval allows disabled-scan download and load.
      const disabledExplicitOverrides = new Map([
        [
          ORIGINAL_SKILL.itemId,
          {
            isNewItem: false,
            scan: "passed",
            evidence: memberEvidence(ORIGINAL_SKILL, setting, COMMIT_V1),
          },
        ],
        [
          ADDED_SKILL.itemId,
          {
            isNewItem: false,
            scan: "disabled",
            evidence: makeEvidence({
              setting,
              operations: ITEM_OPERATIONS,
              itemId: ADDED_SKILL.itemId,
              approvedVersion: COMMIT_V1,
            }),
          },
        ],
        [
          ORIGINAL_TOOL.itemId,
          {
            isNewItem: false,
            scan: "passed",
            evidence: memberEvidence(ORIGINAL_TOOL, setting, FP_V1),
          },
        ],
        [
          ADDED_TOOL.itemId,
          {
            isNewItem: false,
            scan: "disabled",
            evidence: makeEvidence({
              setting,
              operations: ITEM_OPERATIONS,
              itemId: ADDED_TOOL.itemId,
              approvedVersion: FP_V1,
            }),
          },
        ],
      ]);
      crossCheckDisclosure(
        belt,
        members,
        versions,
        setting,
        disabledExplicitOverrides,
        new Map([
          [
            ORIGINAL_SKILL.itemId,
            { download: "allowed", load: "allowed", unload: "allowed" },
          ],
          [
            ADDED_SKILL.itemId,
            { download: "allowed", load: "allowed", unload: "allowed" },
          ],
          [
            ORIGINAL_TOOL.itemId,
            { download: "allowed", load: "allowed", unload: "allowed" },
          ],
          [
            ADDED_TOOL.itemId,
            { download: "allowed", load: "allowed", unload: "allowed" },
          ],
        ]),
        "scan-disabled-explicit-evidence",
      );
    });
  }
});

test("contradictory membership evidence yields unverified except exact-version failed scans", async (t) => {
  const members = [ORIGINAL_SKILL, ADDED_SKILL, ORIGINAL_TOOL, ADDED_TOOL];
  const versions = new Map([
    [ORIGINAL_SKILL.itemId, COMMIT_V1],
    [ADDED_SKILL.itemId, COMMIT_V1],
    [ORIGINAL_TOOL.itemId, FP_V1],
    [ADDED_TOOL.itemId, FP_V1],
  ]);
  const belt = makeBelt(members, versions);

  for (const setting of SETTINGS) {
    await t.test(setting, () => {
      const overrides = new Map(
        members.map((member) => [
          member.itemId,
          {
            isNewItem: false,
            evidence: memberEvidence(
              member,
              setting,
              versions.get(member.itemId),
            ),
          },
        ]),
      );
      const base = buildFacts(members, versions, overrides);

      // Duplicate conflicting facts for added members -> unverified; originals unaffected.
      const duplicateFacts = {
        skillFacts: [
          ...base.skillFacts,
          skillFact(ADDED_SKILL, COMMIT_V2, {
            isNewItem: true,
            evidence: memberEvidence(ADDED_SKILL, setting, COMMIT_V2),
          }),
        ],
        toolFacts: [
          ...base.toolFacts,
          toolFact(ADDED_TOOL, FP_V2, {
            isNewItem: true,
            evidence: memberEvidence(ADDED_TOOL, setting, FP_V2),
          }),
        ],
      };
      for (const operation of ITEM_OPERATIONS) {
        const rows = decideMixedBelt({
          belt,
          operation,
          scope: "belt",
          scopeId: BELT_SCOPE,
          setting,
          ...duplicateFacts,
        });
        assertDecision(
          rowById(rows, ORIGINAL_SKILL.itemId),
          "allowed",
          `duplicate ${setting} ${operation} original-skill`,
        );
        assertDecision(
          rowById(rows, ORIGINAL_TOOL.itemId),
          "allowed",
          `duplicate ${setting} ${operation} original-tool`,
        );
        assertDecision(
          rowById(rows, ADDED_SKILL.itemId),
          "unverified",
          `duplicate ${setting} ${operation} added-skill`,
        );
        assertDecision(
          rowById(rows, ADDED_TOOL.itemId),
          "unverified",
          `duplicate ${setting} ${operation} added-tool`,
        );
      }

      // Duplicate facts where an exact-version entry reports a failed scan -> paused on download/load.
      const duplicateWithFailure = {
        skillFacts: [
          ...base.skillFacts,
          skillFact(ADDED_SKILL, COMMIT_V1, { scan: "failed" }),
        ],
        toolFacts: [
          ...base.toolFacts,
          toolFact(ADDED_TOOL, FP_V1, { scan: "failed" }),
        ],
      };
      for (const operation of ["download", "load"]) {
        const rows = decideMixedBelt({
          belt,
          operation,
          scope: "belt",
          scopeId: BELT_SCOPE,
          setting,
          ...duplicateWithFailure,
        });
        assertDecision(
          rowById(rows, ADDED_SKILL.itemId),
          "paused",
          `duplicate-failure ${setting} ${operation} added-skill`,
        );
        assertDecision(
          rowById(rows, ADDED_TOOL.itemId),
          "paused",
          `duplicate-failure ${setting} ${operation} added-tool`,
        );
      }

      // Wrong version evidence for added members -> unverified.
      const wrongVersionOverrides = new Map([
        ...overrides,
        [
          ADDED_SKILL.itemId,
          {
            isNewItem: false,
            evidence: memberEvidence(ADDED_SKILL, setting, COMMIT_V1),
          },
        ],
        [
          ADDED_TOOL.itemId,
          {
            isNewItem: false,
            evidence: memberEvidence(ADDED_TOOL, setting, FP_V1),
          },
        ],
      ]);
      const wrongVersions = new Map([
        [ORIGINAL_SKILL.itemId, COMMIT_V1],
        [ADDED_SKILL.itemId, COMMIT_V2],
        [ORIGINAL_TOOL.itemId, FP_V1],
        [ADDED_TOOL.itemId, FP_V2],
      ]);
      const wrongFacts = buildFacts(
        members,
        wrongVersions,
        wrongVersionOverrides,
      );
      for (const operation of ITEM_OPERATIONS) {
        const rows = decideMixedBelt({
          belt,
          operation,
          scope: "belt",
          scopeId: BELT_SCOPE,
          setting,
          ...wrongFacts,
        });
        assertDecision(
          rowById(rows, ADDED_SKILL.itemId),
          "unverified",
          `wrong-version ${setting} ${operation} added-skill`,
        );
        assertDecision(
          rowById(rows, ADDED_TOOL.itemId),
          "unverified",
          `wrong-version ${setting} ${operation} added-tool`,
        );
      }

      // Omitted isNewItem status -> unverified.
      const missingStatusOverrides = new Map([
        ...overrides,
        [
          ADDED_SKILL.itemId,
          {
            isNewItem: undefined,
            evidence: memberEvidence(ADDED_SKILL, setting, COMMIT_V1),
          },
        ],
        [
          ADDED_TOOL.itemId,
          {
            isNewItem: undefined,
            evidence: memberEvidence(ADDED_TOOL, setting, FP_V1),
          },
        ],
      ]);
      const missingStatusFacts = buildFacts(
        members,
        versions,
        missingStatusOverrides,
      );
      for (const operation of ITEM_OPERATIONS) {
        const rows = decideMixedBelt({
          belt,
          operation,
          scope: "belt",
          scopeId: BELT_SCOPE,
          setting,
          ...missingStatusFacts,
        });
        assertDecision(
          rowById(rows, ADDED_SKILL.itemId),
          "unverified",
          `missing-status ${setting} ${operation} added-skill`,
        );
        assertDecision(
          rowById(rows, ADDED_TOOL.itemId),
          "unverified",
          `missing-status ${setting} ${operation} added-tool`,
        );
      }

      // Ambiguous observedVersions under never-ask -> unverified on download and load.
      if (setting === "never-ask") {
        const ambiguousObservedOverrides = new Map([
          ...overrides,
          [
            ADDED_SKILL.itemId,
            {
              isNewItem: false,
              evidence: makeEvidence({
                setting,
                operations: ITEM_OPERATIONS,
                observedVersions: [
                  { itemId: ADDED_SKILL.itemId, version: COMMIT_V1 },
                  { itemId: ADDED_SKILL.itemId, version: COMMIT_V2 },
                ],
              }),
            },
          ],
          [
            ADDED_TOOL.itemId,
            {
              isNewItem: false,
              evidence: makeEvidence({
                setting,
                operations: ITEM_OPERATIONS,
                observedVersions: [
                  { itemId: ADDED_TOOL.itemId, version: FP_V1 },
                  { itemId: ADDED_TOOL.itemId, version: FP_V2 },
                ],
              }),
            },
          ],
        ]);
        crossCheckDisclosure(
          belt,
          members,
          versions,
          setting,
          ambiguousObservedOverrides,
          new Map([
            [
              ORIGINAL_SKILL.itemId,
              { download: "allowed", load: "allowed", unload: "allowed" },
            ],
            [
              ADDED_SKILL.itemId,
              { download: "unverified", load: "unverified", unload: "allowed" },
            ],
            [
              ORIGINAL_TOOL.itemId,
              { download: "allowed", load: "allowed", unload: "allowed" },
            ],
            [
              ADDED_TOOL.itemId,
              { download: "unverified", load: "unverified", unload: "allowed" },
            ],
          ]),
          "ambiguous-observed-versions",
        );
      }
    });
  }
});
