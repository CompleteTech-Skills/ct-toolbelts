import test from "node:test";
import assert from "node:assert/strict";
import { checkPublicBeltWithSkillHeaderBytes } from "../packages/core/src/public-skill-header-facts.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const REPO = "github.com/example-org/sample-skills";

function beltYaml(items) {
  return [
    "format_version: 1",
    "name: sample-belt",
    'version: "1.0.0"',
    "license: CC-BY-4.0",
    "items:",
    ...items,
    "",
  ].join("\n");
}

function skill(name, path, commit = COMMIT_A) {
  return [
    "  - kind: skill",
    `    name: ${name}`,
    `    repo: ${REPO}`,
    `    path: ${path}`,
    `    commit: ${commit}`,
  ].join("\n");
}

function supplied(path, text, commit = COMMIT_A, repo = REPO) {
  return { repo, path, commit, bytes: Buffer.from(text, "utf8") };
}

test("extracts quoted front matter names and ignores a different body name", () => {
  const result = checkPublicBeltWithSkillHeaderBytes(
    "sample-belt.yaml",
    beltYaml([skill("alpha", "skills/alpha")]),
    [
      supplied(
        "skills/alpha",
        '---\nname: "alpha"\ndescription: first\n---\nname: body-name\n',
      ),
    ],
  );

  assert.equal(result.ok, true);
});

test("accepts CRLF front matter", () => {
  const result = checkPublicBeltWithSkillHeaderBytes(
    "sample-belt.yaml",
    beltYaml([skill("alpha", "skills/alpha")]),
    [supplied("skills/alpha", "---\r\nname: alpha\r\n---\r\n")],
  );
  assert.equal(result.ok, true);
});

test("duplicate name keys are unreadable evidence, not a name mismatch", () => {
  const result = checkPublicBeltWithSkillHeaderBytes(
    "sample-belt.yaml",
    beltYaml([skill("alpha", "skills/alpha")]),
    [supplied("skills/alpha", "---\nname: alpha\nname: other\n---\n")],
  );
  assert.equal(result.ok, false);
  if (!result.ok && result.stage === "skill-names") {
    assert.equal(result.missingCount, 1);
    assert.equal(result.mismatchCount, 0);
    assert.equal(result.discrepancies[0].kind, "missing");
    assert.equal(result.discrepancies[0].field, "items[0].name");
  }
});

test("keeps sibling folders and revisions independently keyed", () => {
  const atA = checkPublicBeltWithSkillHeaderBytes(
    "sample-belt.yaml",
    beltYaml([skill("alpha", "skills/alpha"), skill("beta", "skills/beta")]),
    [
      supplied("skills/alpha", "---\nname: alpha\n---\n"),
      supplied("skills/beta", "---\nname: beta\n---\n"),
      supplied("skills/alpha", "---\nname: wrong-revision\n---\n", COMMIT_B),
    ],
  );
  assert.equal(atA.ok, true);
  if (atA.ok) assert.equal(atA.matchedSkills, 2);

  const atB = checkPublicBeltWithSkillHeaderBytes(
    "sample-belt.yaml",
    beltYaml([skill("alpha-v2", "skills/alpha", COMMIT_B)]),
    [
      supplied("skills/alpha", "---\nname: alpha\n---\n"),
      supplied("skills/alpha", "---\nname: alpha-v2\n---\n", COMMIT_B),
    ],
  );
  assert.equal(atB.ok, true);
  if (atB.ok) assert.equal(atB.matchedSkills, 1);
});

test("reports exact affected item positions and distinguishes missing from mismatch", () => {
  const result = checkPublicBeltWithSkillHeaderBytes(
    "sample-belt.yaml",
    beltYaml([
      skill("correct", "skills/correct"),
      skill("expected-wrong", "skills/wrong"),
      skill("no-evidence", "skills/missing"),
    ]),
    [
      supplied("skills/correct", "---\nname: correct\n---\n"),
      supplied("skills/wrong", "---\nname: actual-name\n---\n"),
    ],
  );
  assert.equal(result.ok, false);
  if (!result.ok && result.stage === "skill-names") {
    assert.equal(result.mismatchCount, 1);
    assert.equal(result.missingCount, 1);
    assert.deepEqual(
      result.discrepancies.map(({ kind, field }) => [kind, field]),
      [
        ["mismatch", "items[1].name"],
        ["missing", "items[2].name"],
      ],
    );
  }
});

test("non-string header names are unreadable evidence", () => {
  const result = checkPublicBeltWithSkillHeaderBytes(
    "sample-belt.yaml",
    beltYaml([skill("alpha", "skills/alpha")]),
    [supplied("skills/alpha", "---\nname: [alpha]\n---\n")],
  );
  assert.equal(result.ok, false);
  if (!result.ok && result.stage === "skill-names") {
    assert.equal(result.missingCount, 1);
    assert.equal(result.mismatchCount, 0);
  }
});
