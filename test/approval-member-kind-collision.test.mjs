import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const REPO = "github.com/example/shared-skills";
const PATH = "skills/shared";
const SKILL_ID = `${REPO}/${PATH}`;
const SHARED_TOOL_ID = "shared/shared";
const SECOND_TOOL_ID = "other/shared";
const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;
const SETTINGS = ["one-time", "one-time-plus-updates", "never-ask"];
const OPERATIONS = ["search", "download", "load", "unload"];
const SCOPE_ID = "belt:member-kind-collision";

function freeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
}

function makeBelt({ skillCommit = COMMIT_A, sharedFingerprint = FP_A } = {}) {
  const parsed = readBelt(
    JSON.stringify({
      format_version: 1,
      name: "member-kind-collision",
      version: "1.0.0",
      description: "Synthetic approval identity collision.",
      license: "MIT",
      tasks: ["check approval identity"],
      category: "testing-and-quality",
      items: [
        {
          kind: "skill",
          name: "shared",
          repo: REPO,
          path: PATH,
          commit: skillCommit,
        },
        {
          kind: "tool",
          server: "shared",
          package: "npm:@example/shared@1.0.0",
          tools: [{ name: "shared", fingerprint: sharedFingerprint }],
        },
        {
          kind: "tool",
          server: "other",
          package: "npm:@example/other@1.0.0",
          tools: [{ name: "shared", fingerprint: FP_B }],
        },
      ],
    }),
    "portable",
  );
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  return freeze(parsed.belt);
}

function evidence(setting, operation, versions, itemId, version) {
  return freeze({
    valid: true,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting,
    operations: [operation],
    ...(setting === "never-ask"
      ? {
          observedVersions: versions.map(([observedId, observedVersion]) => ({
            itemId: observedId,
            version: observedVersion,
          })),
        }
      : itemId === undefined
        ? {}
        : { itemId, approvedVersion: version }),
  });
}

function skillFact({ commit = COMMIT_A, scan = "passed", approval }) {
  return freeze({
    repo: REPO,
    path: PATH,
    commit,
    isNewItem: false,
    scan,
    evidence: approval,
  });
}

function toolFact({ server, fingerprint, scan = "passed", approval }) {
  return freeze({
    server,
    name: "shared",
    fingerprint,
    isNewItem: false,
    scan,
    evidence: approval,
  });
}

function decide(belt, operation, setting, skillFacts, toolFacts) {
  return decideMixedBelt({
    belt,
    operation,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting,
    ...(skillFacts[0]?.evidence === undefined
      ? toolFacts[0]?.evidence === undefined
        ? {}
        : { evidence: toolFacts[0].evidence }
      : { evidence: skillFacts[0].evidence }),
    skillFacts,
    toolFacts,
  });
}

function byId(rows) {
  return new Map(rows.map((row) => [row.itemId, row]));
}

function comparable(row) {
  return {
    outcome: row.outcome,
    reason: row.reason,
    requiresHumanApproval: row.requiresHumanApproval,
  };
}

test("same leaf, server, and tool name keep mixed decisions equal to isolated decisions", () => {
  const belt = makeBelt();
  assert.deepEqual(
    belt.items.map((item) =>
      item.kind === "skill" ? item.name : item.tools[0].name,
    ),
    ["shared", "shared", "shared"],
  );

  for (const setting of SETTINGS) {
    for (const operation of OPERATIONS) {
      const history = [
        [SKILL_ID, COMMIT_A],
        [SHARED_TOOL_ID, FP_A],
        [SECOND_TOOL_ID, FP_B],
      ];
      const skillApproval = evidence(
        setting,
        operation,
        history,
        SKILL_ID,
        COMMIT_A,
      );
      const sharedApproval = evidence(
        setting,
        operation,
        history,
        SHARED_TOOL_ID,
        FP_A,
      );
      const otherApproval = evidence(
        setting,
        operation,
        history,
        SECOND_TOOL_ID,
        FP_B,
      );
      const skillFacts = [skillFact({ approval: skillApproval })];
      const toolFacts = [
        toolFact({
          server: "shared",
          fingerprint: FP_A,
          approval: sharedApproval,
        }),
        toolFact({
          server: "other",
          fingerprint: FP_B,
          approval: otherApproval,
        }),
      ];
      const skillOnly = byId(decide(belt, operation, setting, skillFacts, []));
      const toolsOnly = byId(decide(belt, operation, setting, [], toolFacts));
      const both = byId(
        decide(belt, operation, setting, skillFacts, toolFacts),
      );

      for (const id of [SKILL_ID, SHARED_TOOL_ID, SECOND_TOOL_ID]) {
        const isolated =
          id === SKILL_ID ? skillOnly.get(id) : toolsOnly.get(id);
        assert.ok(isolated, `${setting}/${operation}: isolated ${id}`);
        assert.deepEqual(
          comparable(both.get(id)),
          comparable(isolated),
          `${setting}/${operation}: combined ${id} matches its isolated decision`,
        );
      }
      assert.equal(both.get(SKILL_ID).kind, "skill");
      assert.equal(both.get(SHARED_TOOL_ID).kind, "tool");
      assert.equal(both.get(SKILL_ID).outcome, "allowed");
      assert.equal(both.get(SHARED_TOOL_ID).outcome, "allowed");
      assert.equal(both.get(SECOND_TOOL_ID).outcome, "allowed");
      assert.equal(both.get(SKILL_ID).requiresHumanApproval, false);
      assert.equal(both.get(SHARED_TOOL_ID).requiresHumanApproval, false);
    }
  }
});

test("missing or incompatible version evidence cannot cover another member", () => {
  const belt = makeBelt();
  const setting = "never-ask";
  const approval = evidence(setting, "load", [
    [SKILL_ID, COMMIT_A],
    [SHARED_TOOL_ID, FP_A],
    [SECOND_TOOL_ID, FP_B],
  ]);
  const completeSkills = [skillFact({ approval })];
  const completeTools = [
    toolFact({ server: "shared", fingerprint: FP_A, approval }),
    toolFact({ server: "other", fingerprint: FP_B, approval }),
  ];

  for (const [skills, tools, missingId] of [
    [[], completeTools, SKILL_ID],
    [completeSkills, [completeTools[1]], SHARED_TOOL_ID],
    [completeSkills, [completeTools[0]], SECOND_TOOL_ID],
  ]) {
    const rows = byId(decide(belt, "load", setting, skills, tools));
    assert.equal(rows.get(missingId).outcome, "unverified");
    assert.equal(rows.get(missingId).requiresHumanApproval, true);
    assert.match(rows.get(missingId).reason, /evidence is missing/);
  }

  const badHistory = evidence(setting, "load", [[SKILL_ID, COMMIT_B]]);
  const incompatible = byId(
    decide(
      belt,
      "load",
      setting,
      [skillFact({ approval: badHistory })],
      [toolFact({ server: "shared", fingerprint: FP_A, approval: badHistory })],
    ),
  );
  assert.equal(incompatible.get(SKILL_ID).outcome, "soft-warning");
  assert.equal(incompatible.get(SHARED_TOOL_ID).outcome, "unverified");
  assert.equal(incompatible.get(SECOND_TOOL_ID).outcome, "unverified");
  assert.match(
    incompatible.get(SHARED_TOOL_ID).reason,
    /version is missing or blank/i,
  );
  assert.equal(incompatible.get(SHARED_TOOL_ID).requiresHumanApproval, true);
});

test("failed scan pauses the affected load and changed tool facts leave the skill decision intact", () => {
  const belt = makeBelt();
  const approval = evidence("never-ask", "load", [
    [SKILL_ID, COMMIT_A],
    [SHARED_TOOL_ID, FP_A],
    [SECOND_TOOL_ID, FP_B],
  ]);
  const skills = [skillFact({ approval })];
  const tools = [
    toolFact({ server: "shared", fingerprint: FP_A, approval }),
    toolFact({ server: "other", fingerprint: FP_B, approval }),
  ];
  const failed = byId(
    decide(belt, "load", "never-ask", skills, [
      toolFact({
        server: "shared",
        fingerprint: FP_A,
        scan: "failed",
        approval,
      }),
      tools[1],
    ]),
  );
  assert.equal(failed.get(SHARED_TOOL_ID).outcome, "paused");
  assert.equal(failed.get(SHARED_TOOL_ID).requiresHumanApproval, true);
  assert.match(failed.get(SHARED_TOOL_ID).reason, /scan failed/i);
  assert.equal(failed.get(SKILL_ID).outcome, "allowed");

  const changedTool = byId(
    decide(belt, "load", "never-ask", skills, [
      toolFact({ server: "shared", fingerprint: FP_B, approval }),
      tools[1],
    ]),
  );
  const unchangedSkill = byId(decide(belt, "load", "never-ask", skills, tools));
  assert.deepEqual(
    comparable(changedTool.get(SKILL_ID)),
    comparable(unchangedSkill.get(SKILL_ID)),
  );
  assert.equal(changedTool.get(SHARED_TOOL_ID).outcome, "unverified");
  assert.equal(changedTool.get(SHARED_TOOL_ID).requiresHumanApproval, true);
});
