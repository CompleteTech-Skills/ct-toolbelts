import test from "node:test";
import assert from "node:assert/strict";
import { checkPublicBeltWithSkillNameEvidence } from "../packages/core/src/public-skill-name-evidence.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FINGERPRINT = `sha256:${"0".repeat(64)}`;
const REPO = "github.com/example-org/sample-skills";

function beltYaml(items, extra = "") {
  return [
    "format_version: 1",
    "name: sample-belt",
    'version: "1.0.0"',
    "license: CC-BY-4.0",
    ...(extra ? [extra] : []),
    "items:",
    ...items,
    "",
  ].join("\n");
}

function skillYaml(name, path, commit = COMMIT_A, repo = REPO) {
  return [
    "  - kind: skill",
    `    name: ${name}`,
    `    repo: ${repo}`,
    `    path: ${path}`,
    `    commit: ${commit}`,
  ].join("\n");
}

function toolYaml(server = "site-tools") {
  return [
    "  - kind: tool",
    `    server: ${server}`,
    "    url: https://example.org/mcp",
    "    tools:",
    "      - name: inspect",
    `        fingerprint: ${FINGERPRINT}`,
  ].join("\n");
}

test("passes a valid mixed belt when all skill names match pinned facts", () => {
  const text = beltYaml([
    skillYaml("alpha", "skills/alpha"),
    toolYaml(),
    skillYaml("beta", "."),
  ]);
  const result = checkPublicBeltWithSkillNameEvidence(
    "sample-belt.yaml",
    text,
    [
      { repo: REPO, commit: COMMIT_A, path: "skills/alpha", name: "alpha" },
      { repo: REPO, commit: COMMIT_A, path: ".", name: "beta" },
    ],
  );

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.belt.name, "sample-belt");
    assert.equal(result.checkedSkills, 2);
    assert.equal(result.matchedSkills, 2);
    assert.deepEqual(result.discrepancies, []);
    assert.deepEqual(result.problems, []);
  }
});

test("passes a valid tool-only belt without requiring skill facts", () => {
  const text = beltYaml([toolYaml()]);
  const result = checkPublicBeltWithSkillNameEvidence(
    "sample-belt.yaml",
    text,
    [],
  );

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.checkedSkills, 0);
    assert.equal(result.matchedSkills, 0);
  }
});

test("reports both sibling skills when their names are exchanged", () => {
  const text = beltYaml([
    skillYaml("alpha", "skills/alpha"),
    skillYaml("beta", "skills/beta"),
  ]);
  const result = checkPublicBeltWithSkillNameEvidence(
    "sample-belt.yaml",
    text,
    [
      { repo: REPO, commit: COMMIT_A, path: "skills/alpha", name: "beta" },
      { repo: REPO, commit: COMMIT_A, path: "skills/beta", name: "alpha" },
    ],
  );

  assert.equal(result.ok, false);
  if (!result.ok && result.stage === "skill-names") {
    assert.equal(result.checkedSkills, 2);
    assert.equal(result.matchedSkills, 0);
    assert.equal(result.mismatchCount, 2);
    assert.equal(result.missingCount, 0);
    assert.equal(result.conflictCount, 0);
    assert.deepEqual(
      result.discrepancies.map((d) => ({
        kind: d.kind,
        field: d.field,
        path: d.path,
        expectedName: d.expectedName,
        observedName: d.observedName,
      })),
      [
        {
          kind: "mismatch",
          field: "items[0].name",
          path: "skills/alpha",
          expectedName: "alpha",
          observedName: "beta",
        },
        {
          kind: "mismatch",
          field: "items[1].name",
          path: "skills/beta",
          expectedName: "beta",
          observedName: "alpha",
        },
      ],
    );
    assert.deepEqual(
      result.problems.map((p) => p.field),
      ["items[0].name", "items[1].name"],
    );
  } else {
    assert.fail("expected skill-names failure");
  }
});

test("matches the same folder separately across two commits", () => {
  const beltAtA = beltYaml([
    skillYaml("site-check-v1", "skills/site-check", COMMIT_A),
  ]);
  const beltAtB = beltYaml([
    skillYaml("site-check-v2", "skills/site-check", COMMIT_B),
  ]);
  const sharedFacts = [
    {
      repo: REPO,
      commit: COMMIT_A,
      path: "skills/site-check",
      name: "site-check-v1",
    },
    {
      repo: REPO,
      commit: COMMIT_B,
      path: "skills/site-check",
      name: "site-check-v2",
    },
  ];

  assert.equal(
    checkPublicBeltWithSkillNameEvidence(
      "sample-belt.yaml",
      beltAtA,
      sharedFacts,
    ).ok,
    true,
  );
  assert.equal(
    checkPublicBeltWithSkillNameEvidence(
      "sample-belt.yaml",
      beltAtB,
      sharedFacts,
    ).ok,
    true,
  );

  // Only commit A's fact is supplied; commit B must report missing, not reuse A.
  const onlyCommitA = sharedFacts.slice(0, 1);
  const missingB = checkPublicBeltWithSkillNameEvidence(
    "sample-belt.yaml",
    beltAtB,
    onlyCommitA,
  );
  assert.equal(missingB.ok, false);
  if (!missingB.ok && missingB.stage === "skill-names") {
    assert.equal(missingB.missingCount, 1);
    assert.equal(missingB.discrepancies[0].kind, "missing");
    assert.equal(missingB.discrepancies[0].commit, COMMIT_B);
    assert.equal(missingB.discrepancies[0].field, "items[0].name");
  } else {
    assert.fail("expected skill-names missing failure");
  }

  // Wrong name recorded at commit B must report mismatch even though A matches.
  const wrongAtB = checkPublicBeltWithSkillNameEvidence(
    "sample-belt.yaml",
    beltAtB,
    [
      sharedFacts[0],
      {
        repo: REPO,
        commit: COMMIT_B,
        path: "skills/site-check",
        name: "site-check-v1",
      },
    ],
  );
  assert.equal(wrongAtB.ok, false);
  if (!wrongAtB.ok && wrongAtB.stage === "skill-names") {
    assert.equal(wrongAtB.mismatchCount, 1);
    assert.equal(wrongAtB.discrepancies[0].field, "items[0].name");
    assert.equal(wrongAtB.discrepancies[0].commit, COMMIT_B);
    assert.equal(wrongAtB.discrepancies[0].expectedName, "site-check-v2");
    assert.equal(wrongAtB.discrepancies[0].observedName, "site-check-v1");
  } else {
    assert.fail("expected skill-names mismatch failure");
  }
});

test("matches root and nested folders separately and preserves path case", () => {
  const text = beltYaml([
    skillYaml("root-skill", "."),
    skillYaml("nested-skill", "skills/Alpha"),
  ]);

  const wrongCaseAndRoot = checkPublicBeltWithSkillNameEvidence(
    "sample-belt.yaml",
    text,
    [
      { repo: REPO, commit: COMMIT_A, path: "./", name: "root-skill" },
      {
        repo: REPO,
        commit: COMMIT_A,
        path: "skills/alpha",
        name: "nested-skill",
      },
    ],
  );
  assert.equal(wrongCaseAndRoot.ok, false);
  if (!wrongCaseAndRoot.ok && wrongCaseAndRoot.stage === "skill-names") {
    assert.equal(wrongCaseAndRoot.missingCount, 2);
    assert.equal(wrongCaseAndRoot.mismatchCount, 0);
    assert.deepEqual(
      wrongCaseAndRoot.discrepancies.map((d) => [d.kind, d.field, d.path]),
      [
        ["missing", "items[0].name", "."],
        ["missing", "items[1].name", "skills/Alpha"],
      ],
    );
  } else {
    assert.fail("expected skill-names failure");
  }

  const exact = checkPublicBeltWithSkillNameEvidence("sample-belt.yaml", text, [
    { repo: REPO, commit: COMMIT_A, path: ".", name: "root-skill" },
    {
      repo: REPO,
      commit: COMMIT_A,
      path: "skills/Alpha",
      name: "nested-skill",
    },
  ]);
  assert.equal(exact.ok, true);
});

test("distinguishes missing names and missing evidence from mismatches", () => {
  const text = beltYaml([
    skillYaml("matched", "skills/matched"),
    skillYaml("no-fact", "skills/no-fact"),
    skillYaml("blank-name", "skills/blank-name"),
    skillYaml("null-name", "skills/null-name"),
    skillYaml("wrong-name", "skills/wrong-name"),
  ]);

  const result = checkPublicBeltWithSkillNameEvidence(
    "sample-belt.yaml",
    text,
    [
      { repo: REPO, commit: COMMIT_A, path: "skills/matched", name: "matched" },
      { repo: REPO, commit: COMMIT_A, path: "skills/blank-name", name: "   " },
      { repo: REPO, commit: COMMIT_A, path: "skills/null-name", name: null },
      {
        repo: REPO,
        commit: COMMIT_A,
        path: "skills/wrong-name",
        name: "other",
      },
    ],
  );

  assert.equal(result.ok, false);
  if (!result.ok && result.stage === "skill-names") {
    assert.equal(result.checkedSkills, 5);
    assert.equal(result.matchedSkills, 1);
    assert.equal(result.missingCount, 3);
    assert.equal(result.mismatchCount, 1);
    assert.equal(result.conflictCount, 0);
    assert.deepEqual(
      result.discrepancies.map((d) => ({
        kind: d.kind,
        field: d.field,
        expectedName: d.expectedName,
        observedName: d.observedName,
      })),
      [
        {
          kind: "missing",
          field: "items[1].name",
          expectedName: "no-fact",
          observedName: null,
        },
        {
          kind: "missing",
          field: "items[2].name",
          expectedName: "blank-name",
          observedName: null,
        },
        {
          kind: "missing",
          field: "items[3].name",
          expectedName: "null-name",
          observedName: null,
        },
        {
          kind: "mismatch",
          field: "items[4].name",
          expectedName: "wrong-name",
          observedName: "other",
        },
      ],
    );
  } else {
    assert.fail("expected skill-names failure");
  }
});

test("flags conflicting facts for the same key and allows identical duplicates", () => {
  const text = beltYaml([
    skillYaml("dup", "skills/dup"),
    skillYaml("conflict", "skills/conflict"),
  ]);

  const result = checkPublicBeltWithSkillNameEvidence(
    "sample-belt.yaml",
    text,
    [
      { repo: REPO, commit: COMMIT_A, path: "skills/dup", name: "dup" },
      { repo: REPO, commit: COMMIT_A, path: "skills/dup", name: "dup" },
      {
        repo: REPO,
        commit: COMMIT_A,
        path: "skills/conflict",
        name: "conflict",
      },
      { repo: REPO, commit: COMMIT_A, path: "skills/conflict", name: "other" },
    ],
  );

  assert.equal(result.ok, false);
  if (!result.ok && result.stage === "skill-names") {
    assert.equal(result.matchedSkills, 1);
    assert.equal(result.conflictCount, 1);
    assert.equal(result.discrepancies.length, 1);
    assert.equal(result.discrepancies[0].kind, "conflict");
    assert.equal(result.discrepancies[0].field, "items[1].name");
    assert.equal(result.discrepancies[0].observedName, null);
  } else {
    assert.fail("expected skill-names failure");
  }
});

test("rejects invalid portable belt files before checking skill name facts", () => {
  const badLicense = beltYaml([skillYaml("alpha", "skills/alpha")]).replace(
    "CC-BY-4.0",
    "MIT",
  );
  const badName = beltYaml([skillYaml("alpha", "skills/alpha")]);
  const nonPortableTool = beltYaml([
    "  - kind: tool",
    "    server: local-only",
    "    tools:",
    "      - name: inspect",
    `        fingerprint: ${FINGERPRINT}`,
  ]);

  for (const [fileName, text] of [
    ["sample-belt.yaml", badLicense],
    ["other-name.yaml", badName],
    ["sample-belt.yaml", nonPortableTool],
    ["sample-belt.yaml", "format_version: [unterminated"],
  ]) {
    const result = checkPublicBeltWithSkillNameEvidence(fileName, text, [
      { repo: REPO, commit: COMMIT_A, path: "skills/alpha", name: "alpha" },
    ]);
    assert.equal(result.ok, false, fileName);
    if (!result.ok) {
      assert.equal(result.stage, "belt");
      assert.equal(result.belt, null);
      assert.ok(result.problems.length > 0);
      assert.deepEqual(result.discrepancies, []);
    }
  }
});
