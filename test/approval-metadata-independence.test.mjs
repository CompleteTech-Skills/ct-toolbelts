import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const OPERATIONS = ["search", "download", "load", "unload"];
const SETTINGS = ["one-time", "one-time-plus-updates", "never-ask"];

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "1123456789abcdef0123456789abcdef01234567";
const COMMIT_C = "2123456789abcdef0123456789abcdef01234567";
const FP_A = `sha256:${"1".repeat(64)}`;
const FP_B = `sha256:${"2".repeat(64)}`;
const FP_C = `sha256:${"3".repeat(64)}`;

const ALPHA_ID = "github.com/acme/skills/alpha";
const BETA_ID = "github.com/acme/skills/nested/beta";
const RUN_ID = "server-a/run";
const READ_ID = "server-a/read";

function parseMixedBelt({
  name = "synthetic-mixed",
  version = "1.0.0",
  description = "Baseline synthetic description.",
  license = "CC-BY-4.0",
  tasks = ["verify baseline metadata"],
  category = "testing-and-quality",
  foundOnAlpha = ["skills.example"],
  foundOnBeta = ["catalog.example"],
  includeEditorial = true,
  commitAlpha = COMMIT_A,
  commitBeta = COMMIT_B,
  fpRun = FP_A,
  fpRead = FP_B,
  crlf = false,
} = {}) {
  const lines = ["format_version: 1", `name: ${name}`, `version: ${version}`];
  if (includeEditorial) {
    lines.push(
      `description: ${JSON.stringify(description)}`,
      `license: ${license}`,
      "tasks:",
      ...tasks.map((task) => `  - ${JSON.stringify(task)}`),
      `category: ${category}`,
    );
  }
  lines.push(
    "items:",
    "  - kind: skill",
    "    name: alpha",
    "    repo: github.com/acme/skills",
    "    path: alpha",
    `    commit: ${commitAlpha}`,
  );
  if (includeEditorial && foundOnAlpha.length > 0) {
    lines.push(
      "    found_on:",
      ...foundOnAlpha.map((site) => `      - ${site}`),
    );
  }
  lines.push(
    "  - kind: tool",
    "    server: server-a",
    "    package: npm:@example/server-a@1.0.0",
    "    tools:",
    "      - name: run",
    `        fingerprint: ${fpRun}`,
    "      - name: read",
    `        fingerprint: ${fpRead}`,
    "  - kind: skill",
    "    name: beta",
    "    repo: github.com/acme/skills",
    "    path: nested/beta",
    `    commit: ${commitBeta}`,
  );
  if (includeEditorial && foundOnBeta.length > 0) {
    lines.push(
      "    found_on:",
      ...foundOnBeta.map((site) => `      - ${site}`),
    );
  }
  const text = lines.join(crlf ? "\r\n" : "\n") + (crlf ? "\r\n" : "\n");
  const parsed = readBelt(text, "portable");
  assert.equal(
    parsed.ok,
    true,
    parsed.ok ? "" : JSON.stringify(parsed.problems),
  );
  return parsed.belt;
}

function scopeEvidence(setting, overrides = {}) {
  return Object.freeze({
    valid: true,
    scope: "belt",
    scopeId: "belt:synthetic-mixed",
    setting,
    operations: Object.freeze([...OPERATIONS]),
    ...overrides,
  });
}

function syntheticFacts(setting, overrides = {}) {
  const alphaEv = scopeEvidence(setting, {
    itemId: ALPHA_ID,
    approvedVersion: COMMIT_A,
  });
  const betaEv = scopeEvidence(setting, {
    itemId: BETA_ID,
    approvedVersion: COMMIT_A,
  });
  const runEv = scopeEvidence(setting, {
    itemId: RUN_ID,
    approvedVersion: FP_A,
  });
  const readEv = scopeEvidence(setting, {
    itemId: READ_ID,
    approvedVersion: FP_B,
  });
  const skillFacts = [
    {
      repo: "github.com/acme/skills",
      path: "alpha",
      commit: COMMIT_A,
      isNewItem: false,
      scan: "passed",
      ...(setting === "never-ask" ? {} : { evidence: alphaEv }),
    },
    {
      repo: "github.com/acme/skills",
      path: "nested/beta",
      commit: COMMIT_B,
      isNewItem: false,
      scan: "passed",
      ...(setting === "never-ask" ? {} : { evidence: betaEv }),
    },
  ];
  const toolFacts = [
    {
      server: "server-a",
      name: "run",
      fingerprint: FP_A,
      isNewItem: false,
      scan: "passed",
      ...(setting === "never-ask" ? {} : { evidence: runEv }),
    },
    {
      server: "server-a",
      name: "read",
      fingerprint: FP_B,
      isNewItem: false,
      scan: "passed",
      ...(setting === "never-ask" ? {} : { evidence: readEv }),
    },
  ];
  return {
    evidence: scopeEvidence(setting, {
      observedVersions: Object.freeze([
        Object.freeze({ itemId: ALPHA_ID, version: COMMIT_A }),
        Object.freeze({ itemId: BETA_ID, version: COMMIT_A }),
        Object.freeze({ itemId: RUN_ID, version: FP_A }),
        Object.freeze({ itemId: READ_ID, version: FP_B }),
      ]),
    }),
    skillFacts,
    toolFacts,
    ...overrides,
  };
}

function byIdentity(decisions) {
  assert.equal(Object.isFrozen(decisions), true);
  assert.ok(decisions.every(Object.isFrozen));
  const map = new Map();
  for (const decision of decisions) {
    assert.equal(
      map.has(decision.itemId),
      false,
      `duplicate ${decision.itemId}`,
    );
    map.set(decision.itemId, {
      kind: decision.kind,
      itemId: decision.itemId,
      name: decision.name,
      version: decision.version,
      repo: decision.repo,
      path: decision.path,
      server: decision.server,
      outcome: decision.outcome,
      reason: decision.reason,
      requiresHumanApproval: decision.requiresHumanApproval,
    });
  }
  return Object.fromEntries(
    [...map.entries()].sort(([a], [b]) => a.localeCompare(b)),
  );
}

test("editorial metadata and belt version do not change decisions for any operation or setting", () => {
  const baseline = parseMixedBelt();
  const edited = parseMixedBelt({
    version: "9.4.2-beta.1+build.42",
    description: "Completely rewritten editorial copy for reviewers.",
    license: "Apache-2.0",
    tasks: ["different task one", "different task two"],
    category: "code-review",
    foundOnAlpha: ["alt-index.example", "secondary.example"],
    foundOnBeta: ["third-party.example"],
  });
  const minimal = parseMixedBelt({
    version: "2.0.0",
    includeEditorial: false,
  });
  const crlfVariant = parseMixedBelt({
    version: "3.1.4",
    description: "CRLF editorial variant.",
    tasks: ["cross-platform line endings"],
    category: "documentation",
    foundOnAlpha: ["win-index.example"],
    foundOnBeta: ["mac-index.example"],
    crlf: true,
  });

  // Confirm the parsed belts actually differ in editorial fields and version.
  assert.notEqual(baseline.version, edited.version);
  assert.notEqual(baseline.description, edited.description);
  assert.notDeepEqual(baseline.tasks, edited.tasks);
  assert.notEqual(baseline.category, edited.category);
  assert.notDeepEqual(baseline.items[0].found_on, edited.items[0].found_on);
  assert.equal(minimal.description, undefined);
  assert.equal(minimal.tasks, undefined);
  assert.equal(minimal.category, undefined);
  assert.equal(minimal.items[0].found_on, undefined);

  for (const operation of OPERATIONS) {
    for (const setting of SETTINGS) {
      const facts = syntheticFacts(setting);
      const snapshot = structuredClone({
        evidence: facts.evidence,
        skillFacts: facts.skillFacts,
        toolFacts: facts.toolFacts,
      });

      const baseDecisions = byIdentity(
        decideMixedBelt({
          belt: baseline,
          operation,
          scope: "belt",
          scopeId: "belt:synthetic-mixed",
          setting,
          ...facts,
        }),
      );

      for (const [label, variant] of [
        ["edited", edited],
        ["minimal", minimal],
        ["crlf", crlfVariant],
      ]) {
        const variantDecisions = byIdentity(
          decideMixedBelt({
            belt: variant,
            operation,
            scope: "belt",
            scopeId: "belt:synthetic-mixed",
            setting,
            ...facts,
          }),
        );
        assert.deepEqual(
          variantDecisions,
          baseDecisions,
          `${label} ${operation}/${setting}`,
        );
      }

      // Check expected mixed outcomes for versioned operations.
      if (operation === "download" || operation === "load") {
        assert.equal(baseDecisions[ALPHA_ID].outcome, "allowed");
        assert.equal(baseDecisions[RUN_ID].outcome, "allowed");
        assert.equal(baseDecisions[READ_ID].outcome, "allowed");
        assert.equal(
          baseDecisions[BETA_ID].outcome,
          setting === "one-time" ? "approval-required" : "soft-warning",
        );
      } else {
        for (const id of [ALPHA_ID, BETA_ID, RUN_ID, READ_ID]) {
          assert.equal(baseDecisions[id].outcome, "allowed");
        }
      }

      // Pure evaluation must not mutate supplied evidence or facts.
      assert.deepEqual(
        {
          evidence: facts.evidence,
          skillFacts: facts.skillFacts,
          toolFacts: facts.toolFacts,
        },
        snapshot,
      );
    }
  }
});

test("editorial changes preserve new-item and failed-scan outcomes across settings", () => {
  const baseline = parseMixedBelt();
  const edited = parseMixedBelt({
    version: "4.0.0",
    description: "Updated blurb.",
    tasks: ["rewritten task"],
    category: "security",
    foundOnAlpha: ["other.example"],
    foundOnBeta: ["another.example"],
  });

  for (const operation of ["download", "load"]) {
    for (const setting of SETTINGS) {
      const baseFacts = syntheticFacts(setting);
      const skillFacts = [
        {
          repo: "github.com/acme/skills",
          path: "alpha",
          commit: COMMIT_A,
          isNewItem: true,
          scan: "passed",
        },
        {
          repo: "github.com/acme/skills",
          path: "nested/beta",
          commit: COMMIT_B,
          isNewItem: false,
          scan: "failed",
        },
      ];
      const toolFacts = baseFacts.toolFacts;
      const expectedNew =
        setting === "never-ask" ? "allowed" : "approval-required";

      const baseMap = byIdentity(
        decideMixedBelt({
          belt: baseline,
          operation,
          scope: "belt",
          scopeId: "belt:synthetic-mixed",
          setting,
          evidence: baseFacts.evidence,
          skillFacts,
          toolFacts,
        }),
      );
      const editedMap = byIdentity(
        decideMixedBelt({
          belt: edited,
          operation,
          scope: "belt",
          scopeId: "belt:synthetic-mixed",
          setting,
          evidence: baseFacts.evidence,
          skillFacts,
          toolFacts,
        }),
      );

      assert.deepEqual(editedMap, baseMap, `${operation}/${setting}`);
      assert.equal(editedMap[ALPHA_ID].outcome, expectedNew);
      assert.equal(editedMap[BETA_ID].outcome, "paused");
      assert.equal(editedMap[RUN_ID].outcome, "allowed");
      assert.equal(editedMap[READ_ID].outcome, "allowed");
    }
  }
});

test("control: changing one skill commit changes only that skill and leaves siblings unchanged", () => {
  const baseline = parseMixedBelt();
  const changedSkill = parseMixedBelt({
    version: "1.0.1",
    description: "Skill alpha moved to a new commit.",
    commitAlpha: COMMIT_C,
  });

  for (const operation of ["download", "load"]) {
    for (const setting of SETTINGS) {
      const facts = syntheticFacts(setting);
      const baseMap = byIdentity(
        decideMixedBelt({
          belt: baseline,
          operation,
          scope: "belt",
          scopeId: "belt:synthetic-mixed",
          setting,
          ...facts,
        }),
      );

      // Fixed facts still report COMMIT_A while the belt requires COMMIT_C.
      const mismatchMap = byIdentity(
        decideMixedBelt({
          belt: changedSkill,
          operation,
          scope: "belt",
          scopeId: "belt:synthetic-mixed",
          setting,
          ...facts,
        }),
      );
      assert.equal(mismatchMap[ALPHA_ID].outcome, "unverified");
      assert.equal(mismatchMap[ALPHA_ID].requiresHumanApproval, true);
      for (const sibling of [BETA_ID, RUN_ID, READ_ID]) {
        assert.deepEqual(
          mismatchMap[sibling],
          baseMap[sibling],
          `mismatch sibling ${sibling} (${operation}/${setting})`,
        );
      }

      // Matching updated facts follow the approval setting for COMMIT_C only.
      const updatedSkillFacts = facts.skillFacts.map((fact) =>
        fact.path === "alpha" ? { ...fact, commit: COMMIT_C } : fact,
      );
      const updatedMap = byIdentity(
        decideMixedBelt({
          belt: changedSkill,
          operation,
          scope: "belt",
          scopeId: "belt:synthetic-mixed",
          setting,
          evidence: facts.evidence,
          skillFacts: updatedSkillFacts,
          toolFacts: facts.toolFacts,
        }),
      );
      assert.equal(
        updatedMap[ALPHA_ID].outcome,
        setting === "one-time" ? "approval-required" : "soft-warning",
      );
      for (const sibling of [BETA_ID, RUN_ID, READ_ID]) {
        assert.deepEqual(
          updatedMap[sibling],
          baseMap[sibling],
          `updated sibling ${sibling} (${operation}/${setting})`,
        );
      }
    }
  }
});

test("control: changing one tool fingerprint changes only that tool and leaves siblings unchanged", () => {
  const baseline = parseMixedBelt();
  const changedTool = parseMixedBelt({
    version: "1.0.2",
    description: "Tool run moved to a new fingerprint.",
    fpRun: FP_C,
  });

  for (const operation of ["download", "load"]) {
    for (const setting of SETTINGS) {
      const facts = syntheticFacts(setting);
      const baseMap = byIdentity(
        decideMixedBelt({
          belt: baseline,
          operation,
          scope: "belt",
          scopeId: "belt:synthetic-mixed",
          setting,
          ...facts,
        }),
      );

      const mismatchMap = byIdentity(
        decideMixedBelt({
          belt: changedTool,
          operation,
          scope: "belt",
          scopeId: "belt:synthetic-mixed",
          setting,
          ...facts,
        }),
      );
      assert.equal(mismatchMap[RUN_ID].outcome, "unverified");
      assert.equal(mismatchMap[RUN_ID].requiresHumanApproval, true);
      for (const sibling of [ALPHA_ID, BETA_ID, READ_ID]) {
        assert.deepEqual(
          mismatchMap[sibling],
          baseMap[sibling],
          `mismatch sibling ${sibling} (${operation}/${setting})`,
        );
      }

      const updatedToolFacts = facts.toolFacts.map((fact) =>
        fact.name === "run" ? { ...fact, fingerprint: FP_C } : fact,
      );
      const updatedMap = byIdentity(
        decideMixedBelt({
          belt: changedTool,
          operation,
          scope: "belt",
          scopeId: "belt:synthetic-mixed",
          setting,
          evidence: facts.evidence,
          skillFacts: facts.skillFacts,
          toolFacts: updatedToolFacts,
        }),
      );
      assert.equal(
        updatedMap[RUN_ID].outcome,
        setting === "one-time" ? "approval-required" : "soft-warning",
      );
      for (const sibling of [ALPHA_ID, BETA_ID, READ_ID]) {
        assert.deepEqual(
          updatedMap[sibling],
          baseMap[sibling],
          `updated sibling ${sibling} (${operation}/${setting})`,
        );
      }
    }
  }
});

test("control: missing facts affect only the missing member while siblings keep their decisions", () => {
  const baseline = parseMixedBelt();

  for (const operation of ["download", "load"]) {
    for (const setting of SETTINGS) {
      const facts = syntheticFacts(setting);
      const baseMap = byIdentity(
        decideMixedBelt({
          belt: baseline,
          operation,
          scope: "belt",
          scopeId: "belt:synthetic-mixed",
          setting,
          ...facts,
        }),
      );

      const missingSkillMap = byIdentity(
        decideMixedBelt({
          belt: baseline,
          operation,
          scope: "belt",
          scopeId: "belt:synthetic-mixed",
          setting,
          evidence: facts.evidence,
          skillFacts: facts.skillFacts.filter((fact) => fact.path !== "alpha"),
          toolFacts: facts.toolFacts,
        }),
      );
      assert.equal(missingSkillMap[ALPHA_ID].outcome, "unverified");
      assert.equal(missingSkillMap[ALPHA_ID].requiresHumanApproval, true);
      for (const sibling of [BETA_ID, RUN_ID, READ_ID]) {
        assert.deepEqual(missingSkillMap[sibling], baseMap[sibling]);
      }

      const missingToolMap = byIdentity(
        decideMixedBelt({
          belt: baseline,
          operation,
          scope: "belt",
          scopeId: "belt:synthetic-mixed",
          setting,
          evidence: facts.evidence,
          skillFacts: facts.skillFacts,
          toolFacts: facts.toolFacts.filter((fact) => fact.name !== "read"),
        }),
      );
      assert.equal(missingToolMap[READ_ID].outcome, "unverified");
      assert.equal(missingToolMap[READ_ID].requiresHumanApproval, true);
      for (const sibling of [ALPHA_ID, BETA_ID, RUN_ID]) {
        assert.deepEqual(missingToolMap[sibling], baseMap[sibling]);
      }
    }
  }
});

test("search outcomes remain independent of editorial changes with and without approval evidence", () => {
  const baseline = parseMixedBelt();
  const edited = parseMixedBelt({
    version: "5.6.7",
    description: "Search metadata rewrite.",
    tasks: ["search only task"],
    category: "research",
    foundOnAlpha: ["search-a.example"],
    foundOnBeta: ["search-b.example"],
  });

  for (const setting of SETTINGS) {
    for (const [label, evidence] of [
      ["approved", scopeEvidence(setting, { operations: ["search"] })],
      ["missing", undefined],
    ]) {
      const baseMap = byIdentity(
        decideMixedBelt({
          belt: baseline,
          operation: "search",
          scope: "belt",
          scopeId: "belt:synthetic-mixed",
          setting,
          ...(evidence === undefined ? {} : { evidence }),
          skillFacts: [],
          toolFacts: [],
        }),
      );
      const editedMap = byIdentity(
        decideMixedBelt({
          belt: edited,
          operation: "search",
          scope: "belt",
          scopeId: "belt:synthetic-mixed",
          setting,
          ...(evidence === undefined ? {} : { evidence }),
          skillFacts: [],
          toolFacts: [],
        }),
      );
      assert.deepEqual(editedMap, baseMap, `${setting}/${label}`);
      const expected = label === "approved" ? "allowed" : "approval-required";
      for (const id of [ALPHA_ID, BETA_ID, RUN_ID, READ_ID]) {
        assert.equal(editedMap[id].outcome, expected);
      }
    }
  }
});
