import assert from "node:assert/strict";
import test from "node:test";
import { reviewApprovalEvidenceConflicts } from "../packages/core/src/approval-evidence-conflict-review.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const SETTINGS = ["one-time", "one-time-plus-updates", "never-ask"];
const SCOPE_ID = "belt:repair-order-scope";
const REPO = "github.com/example/repair-order-skills";
const PATH_A = "skills/alpha";
const PATH_B = "skills/beta";
const SKILL_A_ID = `${REPO}/${PATH_A}`;
const SKILL_B_ID = `${REPO}/${PATH_B}`;
const TOOL_ALPHA_ID = "alpha/lookup";
const TOOL_BETA_ID = "beta/lookup";
const COMMIT_A = "1111111111111111111111111111111111111111";
const COMMIT_B = "2222222222222222222222222222222222222222";
const COMMIT_STALE = "3333333333333333333333333333333333333333";
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;
const FP_STALE = `sha256:${"c".repeat(64)}`;
const SECRET_MARKER = "SYNTHETIC_EVIDENCE_MARKER_731942";

function freeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
}

function makeBelt() {
  const parsed = readBelt(
    JSON.stringify({
      format_version: 1,
      name: "repair-order-belt",
      version: "1.0.0",
      description: "Synthetic belt for conflict repair order tests.",
      license: "MIT",
      tasks: ["verify conflict review across fact repair orders"],
      category: "testing-and-quality",
      items: [
        {
          kind: "skill",
          name: "alpha-skill",
          repo: REPO,
          path: PATH_A,
          commit: COMMIT_A,
        },
        {
          kind: "skill",
          name: "beta-skill",
          repo: REPO,
          path: PATH_B,
          commit: COMMIT_B,
        },
        {
          kind: "tool",
          server: "alpha",
          package: "npm:@example/alpha@1.0.0",
          tools: [{ name: "lookup", fingerprint: FP_A }],
        },
        {
          kind: "tool",
          server: "beta",
          package: "npm:@example/beta@1.0.0",
          tools: [{ name: "lookup", fingerprint: FP_B }],
        },
      ],
    }),
    "portable",
  );
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  return freeze(parsed.belt);
}

function makeEvidence({ setting, itemId, version, marker = SECRET_MARKER }) {
  return freeze({
    valid: true,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting,
    operations: ["load"],
    ...(setting === "never-ask"
      ? { observedVersions: [{ itemId, version }] }
      : { itemId, approvedVersion: version }),
    note: marker,
  });
}

function buildInitialState(setting) {
  const skillAFact1 = freeze({
    repo: REPO,
    path: PATH_A,
    commit: COMMIT_A,
    isNewItem: false,
    scan: "passed",
    evidence: makeEvidence({
      setting,
      itemId: SKILL_A_ID,
      version: COMMIT_A,
      marker: `${SECRET_MARKER}_SKILL_A`,
    }),
  });
  // Structurally identical copy with reordered keys on evidence.
  const skillAFact2 = freeze({
    scan: "passed",
    isNewItem: false,
    commit: COMMIT_A,
    path: PATH_A,
    repo: REPO,
    evidence: freeze(
      Object.fromEntries(Object.entries(skillAFact1.evidence).reverse()),
    ),
  });
  const skillBFactStale = freeze({
    repo: REPO,
    path: PATH_B,
    commit: COMMIT_STALE,
    isNewItem: false,
    scan: "passed",
    evidence: makeEvidence({
      setting,
      itemId: SKILL_B_ID,
      version: COMMIT_B,
      marker: `${SECRET_MARKER}_SKILL_B`,
    }),
  });
  const skillBFactValid = freeze({
    repo: REPO,
    path: PATH_B,
    commit: COMMIT_B,
    isNewItem: false,
    scan: "passed",
    evidence: makeEvidence({
      setting,
      itemId: SKILL_B_ID,
      version: COMMIT_B,
      marker: `${SECRET_MARKER}_SKILL_B`,
    }),
  });
  const toolAlphaFactValid = freeze({
    server: "alpha",
    name: "lookup",
    fingerprint: FP_A,
    isNewItem: false,
    scan: "passed",
    evidence: makeEvidence({
      setting,
      itemId: TOOL_ALPHA_ID,
      version: FP_A,
      marker: `${SECRET_MARKER}_TOOL_ALPHA_VALID`,
    }),
  });
  const toolAlphaFactContradictory = freeze({
    server: "alpha",
    name: "lookup",
    fingerprint: FP_A,
    isNewItem: false,
    scan: "passed",
    evidence: makeEvidence({
      setting,
      itemId: TOOL_ALPHA_ID,
      version: FP_STALE,
      marker: `${SECRET_MARKER}_TOOL_ALPHA_ALT`,
    }),
  });
  const toolBetaFactValid = freeze({
    server: "beta",
    name: "lookup",
    fingerprint: FP_B,
    isNewItem: false,
    scan: "passed",
    evidence: makeEvidence({
      setting,
      itemId: TOOL_BETA_ID,
      version: FP_B,
      marker: `${SECRET_MARKER}_TOOL_BETA`,
    }),
  });

  return {
    skillFacts: [skillAFact1, skillBFactStale, skillAFact2],
    toolFacts: [
      toolAlphaFactValid,
      toolBetaFactValid,
      toolAlphaFactContradictory,
    ],
    replacements: {
      skillBFactValid,
      toolAlphaFactValid,
    },
    tags: {
      skillA: SKILL_A_ID,
      skillB: SKILL_B_ID,
      toolAlpha: TOOL_ALPHA_ID,
      toolBeta: TOOL_BETA_ID,
    },
  };
}

function skillPositions(skillFacts, repo, path) {
  const positions = [];
  for (let i = 0; i < skillFacts.length; i += 1) {
    if (skillFacts[i].repo === repo && skillFacts[i].path === path) {
      positions.push(i);
    }
  }
  return positions;
}

function toolPositions(toolFacts, server, name) {
  const positions = [];
  for (let i = 0; i < toolFacts.length; i += 1) {
    if (toolFacts[i].server === server && toolFacts[i].name === name) {
      positions.push(i);
    }
  }
  return positions;
}

function decisionsById(decisions) {
  return new Map(decisions.map((decision) => [decision.itemId, decision]));
}

function unresolvedById(review) {
  return new Map(review.unresolved.map((entry) => [entry.itemId, entry]));
}

function assertNoEvidenceCopied(unresolved) {
  const serialized = JSON.stringify(unresolved);
  assert.equal(serialized.includes(SECRET_MARKER), false);
  assert.equal(serialized.includes(SCOPE_ID), false);
  for (const entry of unresolved) {
    assert.equal(Object.hasOwn(entry, "evidence"), false);
    assert.equal(Object.hasOwn(entry, "approvedVersion"), false);
    assert.equal(Object.hasOwn(entry, "observedVersions"), false);
    assert.equal(Object.hasOwn(entry, "scopeId"), false);
  }
}

function assertStateMatchesArrays(review, directDecisions, input, expected) {
  assert.deepStrictEqual(review.decisions, directDecisions);
  assertNoEvidenceCopied(review.unresolved);

  const byId = decisionsById(review.decisions);
  const unresolved = unresolvedById(review);

  // Every unresolved entry stays unverified and requires human approval.
  for (const entry of review.unresolved) {
    assert.equal(entry.outcome, "unverified");
    assert.equal(entry.requiresHumanApproval, true);
    assert.equal(byId.get(entry.itemId).outcome, "unverified");
    assert.equal(byId.get(entry.itemId).requiresHumanApproval, true);
  }

  // Same-named tool on beta server stays allowed throughout.
  assert.equal(byId.get(TOOL_BETA_ID).outcome, "allowed");
  assert.equal(byId.get(TOOL_BETA_ID).requiresHumanApproval, false);
  assert.equal(unresolved.has(TOOL_BETA_ID), false);

  const expectedIds = [];
  if (!expected.dedupSkillA) {
    expectedIds.push(SKILL_A_ID);
    const positions = skillPositions(input.skillFacts, REPO, PATH_A);
    const entry = unresolved.get(SKILL_A_ID);
    assert.ok(entry);
    assert.equal(entry.cause, "identical-duplicate-facts");
    assert.equal(entry.factSource, "skillFacts");
    assert.deepStrictEqual(entry.factPositions, positions);
    assert.equal(entry.competingFactCount, positions.length);
    assert.deepStrictEqual(entry.disagreeingFields, []);
    assert.equal(entry.hasIdenticalRepeats, true);
    assert.equal(entry.hasContradiction, false);
    assert.deepStrictEqual(entry.identicalRepeatGroups, [positions]);
  } else {
    assert.equal(byId.get(SKILL_A_ID).outcome, "allowed");
    assert.equal(byId.get(SKILL_A_ID).requiresHumanApproval, false);
    assert.equal(unresolved.has(SKILL_A_ID), false);
  }

  if (!expected.replaceSkillB) {
    expectedIds.push(SKILL_B_ID);
    const positions = skillPositions(input.skillFacts, REPO, PATH_B);
    const entry = unresolved.get(SKILL_B_ID);
    assert.ok(entry);
    assert.equal(entry.cause, "version-mismatch");
    assert.equal(entry.factSource, "skillFacts");
    assert.deepStrictEqual(entry.factPositions, positions);
    assert.equal(entry.competingFactCount, 1);
    assert.deepStrictEqual(entry.disagreeingFields, ["commit"]);
    assert.equal(entry.hasIdenticalRepeats, false);
    assert.equal(entry.hasContradiction, false);
  } else {
    assert.equal(byId.get(SKILL_B_ID).outcome, "allowed");
    assert.equal(byId.get(SKILL_B_ID).requiresHumanApproval, false);
    assert.equal(unresolved.has(SKILL_B_ID), false);
  }

  if (!expected.resolveToolAlpha) {
    expectedIds.push(TOOL_ALPHA_ID);
    const positions = toolPositions(input.toolFacts, "alpha", "lookup");
    const entry = unresolved.get(TOOL_ALPHA_ID);
    assert.ok(entry);
    assert.equal(entry.cause, "conflicting-facts");
    assert.equal(entry.factSource, "toolFacts");
    assert.deepStrictEqual(entry.factPositions, positions);
    assert.equal(entry.competingFactCount, positions.length);
    assert.deepStrictEqual(entry.disagreeingFields, ["evidence"]);
    assert.equal(entry.hasIdenticalRepeats, false);
    assert.equal(entry.hasContradiction, true);
  } else {
    assert.equal(byId.get(TOOL_ALPHA_ID).outcome, "allowed");
    assert.equal(byId.get(TOOL_ALPHA_ID).requiresHumanApproval, false);
    assert.equal(unresolved.has(TOOL_ALPHA_ID), false);
  }

  assert.equal(review.counts.totalMembers, 4);
  assert.equal(review.counts.unresolved, expectedIds.length);
  assert.equal(
    review.counts.identicalDuplicateFacts,
    expected.dedupSkillA ? 0 : 1,
  );
  assert.equal(review.counts.versionMismatch, expected.replaceSkillB ? 0 : 1);
  assert.equal(
    review.counts.conflictingFacts,
    expected.resolveToolAlpha ? 0 : 1,
  );
  assert.equal(review.counts.missingEvidence, 0);
  assert.equal(review.counts.unknown, 0);
}

function permutations(items) {
  if (items.length <= 1) return [items];
  const result = [];
  for (let i = 0; i < items.length; i += 1) {
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const tail of permutations(rest)) {
      result.push([items[i], ...tail]);
    }
  }
  return result;
}

function applyEdit(state, edit) {
  if (edit === "dedupSkillA") {
    let seenAlpha = false;
    state.skillFacts = state.skillFacts.filter((fact) => {
      if (fact.repo === REPO && fact.path === PATH_A) {
        if (seenAlpha) return false;
        seenAlpha = true;
      }
      return true;
    });
    return SKILL_A_ID;
  }
  if (edit === "replaceSkillB") {
    state.skillFacts = state.skillFacts.map((fact) =>
      fact.repo === REPO && fact.path === PATH_B
        ? state.replacements.skillBFactValid
        : fact,
    );
    return SKILL_B_ID;
  }
  if (edit === "resolveToolAlpha") {
    state.toolFacts = state.toolFacts.filter(
      (fact) =>
        !(fact.server === "alpha" && fact.name === "lookup") ||
        fact === state.replacements.toolAlphaFactValid,
    );
    return TOOL_ALPHA_ID;
  }
  throw new Error(`Unknown edit: ${edit}`);
}

const REPAIR_ORDERS = permutations([
  "dedupSkillA",
  "replaceSkillB",
  "resolveToolAlpha",
]);

test("mixed conflict review and decisions stay accurate across every repair order", async (t) => {
  const belt = makeBelt();

  for (const setting of SETTINGS) {
    await t.test(setting, () => {
      for (const order of REPAIR_ORDERS) {
        const state = buildInitialState(setting);
        const done = {
          dedupSkillA: false,
          replaceSkillB: false,
          resolveToolAlpha: false,
        };

        const evaluate = () => {
          const input = freeze({
            belt,
            operation: "load",
            scope: "belt",
            scopeId: SCOPE_ID,
            setting,
            skillFacts: [...state.skillFacts],
            toolFacts: [...state.toolFacts],
          });
          const direct = decideMixedBelt(input);
          const review = reviewApprovalEvidenceConflicts(input);
          return { input, direct, review };
        };

        let previous = evaluate();
        assertStateMatchesArrays(
          previous.review,
          previous.direct,
          previous.input,
          done,
        );

        for (const edit of order) {
          const touchedId = applyEdit(state, edit);
          done[edit] = true;

          const current = evaluate();
          assertStateMatchesArrays(
            current.review,
            current.direct,
            current.input,
            done,
          );

          // Compare unaffected decisions strictly by member identity.
          const prevById = decisionsById(previous.review.decisions);
          const currById = decisionsById(current.review.decisions);
          for (const [itemId, prevDecision] of prevById.entries()) {
            if (itemId === touchedId) continue;
            assert.deepStrictEqual(
              currById.get(itemId),
              prevDecision,
              `${setting} [${order.join(" -> ")}] after ${edit}: unaffected member ${itemId} changed`,
            );
          }

          previous = current;
        }

        assert.equal(previous.review.counts.unresolved, 0);
        for (const decision of previous.review.decisions) {
          assert.equal(decision.outcome, "allowed");
          assert.equal(decision.requiresHumanApproval, false);
        }
      }
    });
  }
});

test("partial correction leaving another independent conflict keeps the member unverified", () => {
  const belt = makeBelt();
  const setting = "one-time";

  const skillAFact = freeze({
    repo: REPO,
    path: PATH_A,
    commit: COMMIT_A,
    isNewItem: false,
    scan: "passed",
    evidence: makeEvidence({ setting, itemId: SKILL_A_ID, version: COMMIT_A }),
  });
  const skillBFact = freeze({
    repo: REPO,
    path: PATH_B,
    commit: COMMIT_B,
    isNewItem: false,
    scan: "passed",
    evidence: makeEvidence({ setting, itemId: SKILL_B_ID, version: COMMIT_B }),
  });
  const toolBetaFact = freeze({
    server: "beta",
    name: "lookup",
    fingerprint: FP_B,
    isNewItem: false,
    scan: "passed",
    evidence: makeEvidence({ setting, itemId: TOOL_BETA_ID, version: FP_B }),
  });

  const alphaValid = freeze({
    server: "alpha",
    name: "lookup",
    fingerprint: FP_A,
    isNewItem: false,
    scan: "passed",
    evidence: makeEvidence({
      setting,
      itemId: TOOL_ALPHA_ID,
      version: FP_A,
      marker: `${SECRET_MARKER}_ALPHA_VALID`,
    }),
  });
  const alphaStaleFingerprint = freeze({
    server: "alpha",
    name: "lookup",
    fingerprint: FP_STALE,
    isNewItem: false,
    scan: "passed",
    evidence: makeEvidence({
      setting,
      itemId: TOOL_ALPHA_ID,
      version: FP_A,
      marker: `${SECRET_MARKER}_ALPHA_VALID`,
    }),
  });
  const alphaAltEvidence = freeze({
    server: "alpha",
    name: "lookup",
    fingerprint: FP_A,
    isNewItem: false,
    scan: "passed",
    evidence: makeEvidence({
      setting,
      itemId: TOOL_ALPHA_ID,
      version: FP_STALE,
      marker: `${SECRET_MARKER}_ALPHA_ALT`,
    }),
  });

  const run = (toolFacts) => {
    const input = freeze({
      belt,
      operation: "load",
      scope: "belt",
      scopeId: SCOPE_ID,
      setting,
      skillFacts: [skillAFact, skillBFact],
      toolFacts,
    });
    const direct = decideMixedBelt(input);
    const review = reviewApprovalEvidenceConflicts(input);
    assert.deepStrictEqual(review.decisions, direct);
    assertNoEvidenceCopied(review.unresolved);
    return { input, review };
  };

  // Initial state: alpha/lookup has three facts with two independent conflicts:
  // stale fingerprint (pos 0) and contradictory evidence (pos 3).
  const step0 = run([
    alphaStaleFingerprint,
    toolBetaFact,
    alphaValid,
    alphaAltEvidence,
  ]);
  const entry0 = unresolvedById(step0.review).get(TOOL_ALPHA_ID);
  assert.ok(entry0);
  assert.equal(entry0.cause, "conflicting-facts");
  assert.equal(entry0.outcome, "unverified");
  assert.equal(entry0.requiresHumanApproval, true);
  assert.deepStrictEqual(
    entry0.factPositions,
    toolPositions(step0.input.toolFacts, "alpha", "lookup"),
  );
  assert.deepStrictEqual(entry0.disagreeingFields, ["evidence", "fingerprint"]);

  // Partial correction 1: remove the stale fingerprint record only.
  // The independent evidence conflict remains on alpha/lookup at updated positions.
  const step1 = run([toolBetaFact, alphaValid, alphaAltEvidence]);
  const entry1 = unresolvedById(step1.review).get(TOOL_ALPHA_ID);
  assert.ok(entry1);
  assert.equal(entry1.cause, "conflicting-facts");
  assert.equal(entry1.outcome, "unverified");
  assert.equal(entry1.requiresHumanApproval, true);
  assert.deepStrictEqual(
    entry1.factPositions,
    toolPositions(step1.input.toolFacts, "alpha", "lookup"),
  );
  assert.deepStrictEqual(entry1.factPositions, [1, 2]);
  assert.deepStrictEqual(entry1.disagreeingFields, ["evidence"]);
  assert.equal(step1.review.counts.unresolved, 1);

  // Unaffected members keep identical decisions by identity.
  const step0ById = decisionsById(step0.review.decisions);
  const step1ById = decisionsById(step1.review.decisions);
  for (const unaffectedId of [SKILL_A_ID, SKILL_B_ID, TOOL_BETA_ID]) {
    assert.deepStrictEqual(
      step1ById.get(unaffectedId),
      step0ById.get(unaffectedId),
    );
    assert.equal(step1ById.get(unaffectedId).outcome, "allowed");
  }

  // Final correction: remove the contradictory evidence record.
  const step2 = run([toolBetaFact, alphaValid]);
  assert.equal(step2.review.counts.unresolved, 0);
  const step2ById = decisionsById(step2.review.decisions);
  assert.equal(step2ById.get(TOOL_ALPHA_ID).outcome, "allowed");
  assert.equal(step2ById.get(TOOL_ALPHA_ID).requiresHumanApproval, false);
  for (const unaffectedId of [SKILL_A_ID, SKILL_B_ID, TOOL_BETA_ID]) {
    assert.deepStrictEqual(
      step2ById.get(unaffectedId),
      step1ById.get(unaffectedId),
    );
  }
});
