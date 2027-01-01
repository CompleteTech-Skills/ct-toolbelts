import test from "node:test";
import assert from "node:assert/strict";
import { reviewPublicPinnedSkillEvidence } from "../packages/core/src/public-pin-evidence-review.ts";

const COMMIT = "a".repeat(40);
const OTHER_REPO = "github.com/other-org/other-skills";
const REPO = "github.com/example-org/sample-skills";
const FINGERPRINT = `sha256:${"0".repeat(64)}`;

function skill(name, path, repo = REPO) {
  return [
    "  - kind: skill",
    `    name: ${name}`,
    `    repo: ${repo}`,
    `    path: ${path}`,
    `    commit: ${COMMIT}`,
  ].join("\n");
}

function belt(items) {
  return [
    "format_version: 1",
    "name: evidence-review",
    'version: "1.0.0"',
    "license: CC-BY-4.0",
    "items:",
    ...items,
    "",
  ].join("\n");
}

const tool = [
  "  - kind: tool",
  "    server: fixture-tools",
  "    url: https://example.org/mcp",
  "    tools:",
  "      - name: inspect",
  `        fingerprint: ${FINGERPRINT}`,
].join("\n");

test("reviews each pinned folder with correctly scoped shared evidence and accepts corrected resubmission", () => {
  const text = belt([
    skill("root-skill", "."),
    tool,
    skill("nested-skill", "skills/nested"),
    skill("other-repository", "skills/nested", OTHER_REPO),
  ]);
  const calls = [];
  const membership = (repo, commit) => {
    calls.push([repo, commit]);
    return "member";
  };
  const first = reviewPublicPinnedSkillEvidence(
    "evidence-review.yaml",
    text,
    [
      { repo: REPO, isPublic: true },
      { repo: OTHER_REPO, isPublic: true },
    ],
    [
      { repo: REPO, commit: COMMIT, path: ".", name: "wrong-root" },
      {
        repo: REPO,
        commit: COMMIT,
        path: "skills/nested",
        name: "nested-skill",
      },
      {
        repo: OTHER_REPO,
        commit: COMMIT,
        path: "skills/nested",
        name: "other-repository",
      },
    ],
    membership,
  );
  assert.equal(first.ok, false);
  assert.equal(first.complete, true);
  assert.equal(first.mismatchCount, 1);
  assert.deepEqual(
    first.checks.map((check) => check.path),
    [".", "skills/nested", "skills/nested"],
  );
  assert.equal(first.checks[0].skillName, "mismatch");
  assert.equal(first.checks[1].skillName, "match");
  assert.equal(first.checks[2].skillName, "match");
  assert.deepEqual(calls, [
    [REPO, COMMIT],
    [OTHER_REPO, COMMIT],
  ]);

  const corrected = reviewPublicPinnedSkillEvidence(
    "evidence-review.yaml",
    text,
    [
      { repo: REPO, isPublic: true },
      { repo: OTHER_REPO, isPublic: true },
    ],
    [
      { repo: REPO, commit: COMMIT, path: ".", name: "root-skill" },
      {
        repo: REPO,
        commit: COMMIT,
        path: "skills/nested",
        name: "nested-skill",
      },
      {
        repo: OTHER_REPO,
        commit: COMMIT,
        path: "skills/nested",
        name: "other-repository",
      },
    ],
    () => "member",
  );
  assert.equal(corrected.ok, true);
  assert.equal(corrected.complete, true);
  assert.equal(corrected.checks.length, 3);
});

test("separates missing and conflicting facts from confirmed mismatches and requires all evidence", () => {
  const text = belt([
    skill("expected", "skills/a"),
    skill("expected-b", "skills/b"),
  ]);
  const result = reviewPublicPinnedSkillEvidence(
    "evidence-review.yaml",
    text,
    [
      { repo: REPO, isPublic: false },
      { repo: REPO, isPublic: true },
    ],
    [{ repo: REPO, commit: COMMIT, path: "skills/a", name: "observed" }],
    () => "unknown",
  );
  assert.equal(result.ok, false);
  assert.equal(result.complete, false);
  assert.equal(result.conflictCount, 2);
  assert.equal(result.missingCount, 3);
  assert.equal(result.mismatchCount, 1);
  assert.equal(result.checks[0].visibility, "conflict");
  assert.equal(result.checks[0].skillName, "mismatch");
  assert.equal(result.checks[1].skillName, "missing");
  assert.equal(result.checks[1].defaultBranch, "missing");
});

test("does not process supplied evidence or call membership when the belt is structurally invalid", () => {
  let iterated = false;
  let membershipCalled = false;
  const facts = {
    *[Symbol.iterator]() {
      iterated = true;
      throw new Error("evidence should not be read");
    },
  };
  const result = reviewPublicPinnedSkillEvidence(
    "wrong-name.yaml",
    belt([skill("alpha", "skills/alpha")]),
    facts,
    facts,
    () => {
      membershipCalled = true;
      return "member";
    },
  );
  assert.equal(result.ok, false);
  assert.equal(result.stage, "belt");
  assert.equal(iterated, false);
  assert.equal(membershipCalled, false);
});
