import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const SCOPE = "belt";
const SCOPE_ID = "belt:cross-operation-history";
const SETTINGS = ["one-time", "one-time-plus-updates", "never-ask"];
const CURRENT = {
  folder: "b".repeat(40),
  alpha: `sha256:${"2".repeat(64)}`,
  beta: `sha256:${"3".repeat(64)}`,
};
const PRIOR = {
  folder: "a".repeat(40),
  alpha: `sha256:${"1".repeat(64)}`,
  beta: `sha256:${"4".repeat(64)}`,
};
const IDS = {
  folder: "github.com/example-org/synthetic/skills/notes",
  alpha: "server-alpha/inspect",
  beta: "server-beta/inspect",
};

function makeBelt() {
  const parsed = readBelt(
    JSON.stringify({
      format_version: 1,
      name: "cross-operation-history",
      version: "1.0.0",
      items: [
        {
          kind: "skill",
          name: "notes",
          repo: "github.com/example-org/synthetic",
          path: "skills/notes",
          commit: CURRENT.folder,
        },
        {
          kind: "tool",
          server: "server-alpha",
          package: "npm:@example/server-alpha@1.0.0",
          tools: [{ name: "inspect", fingerprint: CURRENT.alpha }],
        },
        {
          kind: "tool",
          server: "server-beta",
          package: "npm:@example/server-beta@1.0.0",
          tools: [{ name: "inspect", fingerprint: CURRENT.beta }],
        },
      ],
    }),
    "portable",
  );
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  return parsed.belt;
}

function evidence(setting, operation, itemId, version) {
  return {
    valid: true,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting,
    operations: [operation],
    ...(setting === "never-ask"
      ? { observedVersions: [{ itemId, version }] }
      : { itemId, approvedVersion: version }),
  };
}

function factFor(key, operation, setting, state, overrides = {}) {
  const version = state === "behind" ? PRIOR[key] : CURRENT[key];
  const isNewItem = overrides.isNewItem ?? false;
  return key === "folder"
    ? {
        repo: "github.com/example-org/synthetic",
        path: "skills/notes",
        commit: CURRENT.folder,
        isNewItem,
        scan: overrides.scan ?? "passed",
        ...(overrides.omitEvidence === true
          ? {}
          : overrides.evidence !== undefined
            ? { evidence: overrides.evidence }
            : state === "none"
              ? {}
              : {
                  evidence: evidence(setting, operation, IDS.folder, version),
                }),
      }
    : {
        server: key === "alpha" ? "server-alpha" : "server-beta",
        name: "inspect",
        fingerprint: CURRENT[key],
        isNewItem,
        scan: overrides.scan ?? "passed",
        ...(overrides.omitEvidence === true
          ? {}
          : overrides.evidence !== undefined
            ? { evidence: overrides.evidence }
            : state === "none"
              ? {}
              : { evidence: evidence(setting, operation, IDS[key], version) }),
      };
}

function stateFor(key, operation, rotation) {
  const states = ["current", "behind", "none"];
  const operations = ["download", "load", "unload"];
  const offset = (Object.keys(IDS).indexOf(key) + rotation) % 3;
  return states[(operations.indexOf(operation) + offset) % 3];
}

function expectedByIndividual(setting, operation, key, state, fact) {
  const itemId = IDS[key];
  const individual = decideApproval({
    operation,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting,
    itemId,
    currentVersion: CURRENT[key],
    isNewItem: fact.isNewItem,
    scan: fact.scan,
    evidence: fact.evidence,
  });
  const versioned = operation === "download" || operation === "load";
  if (versioned && state === "behind" && setting === "one-time") {
    assert.equal(individual.outcome, "approval-required");
  }
  if (
    versioned &&
    state === "behind" &&
    (setting === "one-time-plus-updates" || setting === "never-ask")
  ) {
    assert.equal(individual.outcome, "soft-warning");
  }
  return individual;
}

test("mixed rows use each operation's own version history across a folder and named tools", async (t) => {
  const belt = makeBelt();
  for (let rotation = 0; rotation < 3; rotation += 1) {
    for (const setting of SETTINGS) {
      await t.test(`rotation ${rotation} / ${setting}`, () => {
        for (const operation of ["download", "load", "unload"]) {
          const states = Object.fromEntries(
            Object.keys(IDS).map((key) => [
              key,
              stateFor(key, operation, rotation),
            ]),
          );
          const skillFacts = [
            factFor("folder", operation, setting, states.folder),
          ];
          const toolFacts = [
            factFor("alpha", operation, setting, states.alpha),
            factFor("beta", operation, setting, states.beta),
          ];
          const actual = decideMixedBelt({
            belt,
            operation,
            scope: SCOPE,
            scopeId: SCOPE_ID,
            setting,
            skillFacts,
            toolFacts,
          });
          const expected = ["folder", "alpha", "beta"].map((key) => {
            const fact =
              key === "folder"
                ? skillFacts[0]
                : toolFacts[key === "alpha" ? 0 : 1];
            return expectedByIndividual(
              setting,
              operation,
              key,
              states[key],
              fact,
            );
          });
          assert.deepEqual(
            actual.map(({ outcome, reason, requiresHumanApproval }) => ({
              outcome,
              reason,
              requiresHumanApproval,
            })),
            expected,
            `${setting}/${operation}/rotation-${rotation}`,
          );
          assert.deepEqual(
            actual.map((row) => row.itemId),
            [IDS.folder, IDS.alpha, IDS.beta],
          );
        }
      });
    }
  }
});

test("new members, failed scans, unanswered choices, and incomplete facts never gain permission", () => {
  const belt = makeBelt();
  for (const setting of ["one-time-plus-updates", "never-ask"]) {
    const isNeverAsk = setting === "never-ask";
    const newSkill = factFor("folder", "load", setting, "current", {
      isNewItem: true,
      omitEvidence: !isNeverAsk,
      evidence: isNeverAsk
        ? evidence(setting, "load", IDS.folder, CURRENT.folder)
        : undefined,
    });
    const newTools = ["alpha", "beta"].map((key) =>
      factFor(key, "load", setting, "current", {
        isNewItem: true,
        omitEvidence: !isNeverAsk,
        evidence: isNeverAsk
          ? evidence(setting, "load", IDS[key], CURRENT[key])
          : undefined,
      }),
    );
    const newRows = decideMixedBelt({
      belt,
      operation: "load",
      scope: SCOPE,
      scopeId: SCOPE_ID,
      setting,
      skillFacts: [newSkill],
      toolFacts: newTools,
    });
    assert.deepEqual(
      newRows.map((row) => row.outcome),
      isNeverAsk
        ? ["allowed", "allowed", "allowed"]
        : ["approval-required", "approval-required", "approval-required"],
    );
  }

  const failedFact = factFor("alpha", "load", "never-ask", "current", {
    scan: "failed",
  });
  const failed = decideMixedBelt({
    belt,
    operation: "load",
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting: "never-ask",
    skillFacts: [factFor("folder", "load", "never-ask", "current")],
    toolFacts: [failedFact, factFor("beta", "load", "never-ask", "current")],
  });
  assert.deepEqual(
    failed.map((row) => row.outcome),
    ["allowed", "paused", "allowed"],
  );

  const unansweredEvidence = evidence(
    "one-time-plus-updates",
    "load",
    IDS.alpha,
    CURRENT.alpha,
  );
  unansweredEvidence.valid = false;
  const unanswered = decideMixedBelt({
    belt,
    operation: "load",
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting: "one-time-plus-updates",
    skillFacts: [factFor("folder", "load", "one-time-plus-updates", "current")],
    toolFacts: [
      factFor("alpha", "load", "one-time-plus-updates", "current", {
        evidence: unansweredEvidence,
      }),
      factFor("beta", "load", "one-time-plus-updates", "current"),
    ],
  });
  assert.deepEqual(
    unanswered.map((row) => row.outcome),
    ["allowed", "approval-required", "allowed"],
  );

  const incomplete = decideMixedBelt({
    belt,
    operation: "load",
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting: "never-ask",
    skillFacts: [],
    toolFacts: [factFor("alpha", "load", "never-ask", "current")],
  });
  assert.deepEqual(
    incomplete.map((row) => row.outcome),
    ["unverified", "allowed", "unverified"],
  );
  assert.equal(incomplete[0].requiresHumanApproval, true);
  assert.equal(incomplete[2].requiresHumanApproval, true);
});
