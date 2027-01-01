import test from "node:test";
import assert from "node:assert/strict";
import { projectImportRows } from "../packages/core/src/import-preview.ts";
import { reviewImportProviderPinConcentration } from "../packages/core/src/import-provider-pin-concentration.ts";

const COMMIT_A = `${"a".repeat(12)}${"1".repeat(28)}`;
const COMMIT_B = `${"a".repeat(12)}${"2".repeat(28)}`;
const COMMIT_C = `${"c".repeat(20)}${"3".repeat(20)}`;
const COMMIT_D = `${"d".repeat(20)}${"4".repeat(20)}`;
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;

function makeBelt(items) {
  return {
    format_version: 1,
    name: "pin-concentration-fixture",
    version: "1.0.0",
    description: "Synthetic fixture for pin concentration review.",
    license: "CC-BY-4.0",
    tasks: ["review imported pins"],
    category: "testing-and-quality",
    items,
  };
}

function skillItem(name, repo, path, commit) {
  return { kind: "skill", name, repo, path, commit };
}

function toolItem(server, toolNames, address = "npm:@example/tools@1.0.0") {
  return {
    kind: "tool",
    server,
    package: address,
    tools: toolNames.map((name, index) => ({
      name,
      fingerprint: index % 2 === 0 ? FP_1 : FP_2,
    })),
  };
}

function collectAllLinks(review) {
  const links = [];
  for (const provider of review.providers) {
    for (const repo of provider.repositories) {
      for (const commit of repo.commits) {
        links.push(...commit.rows);
      }
    }
  }
  return links;
}

function assertCoversEachSkillOnce(rows, review) {
  const expectedSkillIndices = rows
    .map((row, index) => (row.kind === "skill" ? index : -1))
    .filter((index) => index >= 0);

  const links = collectAllLinks(review);
  const seenIndices = links.map((link) => link.rowIndex).sort((a, b) => a - b);

  assert.deepEqual(seenIndices, expectedSkillIndices);
  assert.equal(review.totalRows, rows.length);
  assert.equal(review.skillRowCount, expectedSkillIndices.length);
  assert.equal(review.toolRowCount, rows.length - expectedSkillIndices.length);

  for (const link of links) {
    const source = rows[link.rowIndex];
    assert.equal(source.kind, "skill");
    assert.equal(link.rowNumber, link.rowIndex + 1);
    assert.equal(link.name, source.name);
    assert.equal(link.repo, source.repo);
    assert.equal(link.path, source.path);
    assert.equal(link.commit, source.commit);
  }
}

function stripRowLinks(review) {
  return review.providers.map((provider) => ({
    provider: provider.provider,
    skillCount: provider.skillCount,
    repositoryCount: provider.repositoryCount,
    multipleRepositories: provider.multipleRepositories,
    hasMixedPinsWithinAnyRepository: provider.hasMixedPinsWithinAnyRepository,
    repositories: provider.repositories.map((repo) => ({
      repository: repo.repository,
      skillCount: repo.skillCount,
      distinctCommitCount: repo.distinctCommitCount,
      pinConsistency: repo.pinConsistency,
      commits: repo.commits.map((commit) => ({
        commit: commit.commit,
        skillCount: commit.skillCount,
        folders: commit.folders,
        skills: commit.rows.map((row) => ({
          name: row.name,
          repo: row.repo,
          path: row.path,
          commit: row.commit,
        })),
      })),
    })),
  }));
}

test("returns an empty read-only review for empty or tool-only rows", () => {
  const emptyReview = reviewImportProviderPinConcentration([]);
  assert.deepEqual(emptyReview, {
    totalRows: 0,
    skillRowCount: 0,
    toolRowCount: 0,
    providers: [],
  });

  const toolOnlyRows = projectImportRows(
    makeBelt([toolItem("alpha-tools", ["one", "two"])]),
  );
  const toolOnlyReview = reviewImportProviderPinConcentration(toolOnlyRows);
  assert.deepEqual(toolOnlyReview, {
    totalRows: 2,
    skillRowCount: 0,
    toolRowCount: 2,
    providers: [],
  });
  assertCoversEachSkillOnce(toolOnlyRows, toolOnlyReview);
});

test("distinguishes two folders at different commits in one repository from two repositories of the same provider", () => {
  const rows = projectImportRows(
    makeBelt([
      skillItem(
        "alpha-one",
        "github.com/acme/shared-repo",
        "skills/one",
        COMMIT_A,
      ),
      skillItem(
        "alpha-two",
        "github.com/acme/shared-repo",
        "skills/two",
        COMMIT_B,
      ),
      skillItem("beta-one", "github.com/beta/repo-one", "skills/one", COMMIT_C),
      skillItem("beta-two", "github.com/beta/repo-two", "skills/two", COMMIT_D),
    ]),
  );

  const review = reviewImportProviderPinConcentration(rows);
  assertCoversEachSkillOnce(rows, review);
  assert.equal(review.providers.length, 2);

  const acme = review.providers.find((entry) => entry.provider === "acme");
  assert.ok(acme);
  assert.equal(acme.repositoryCount, 1);
  assert.equal(acme.multipleRepositories, false);
  assert.equal(acme.hasMixedPinsWithinAnyRepository, true);
  assert.equal(acme.repositories[0].repository, "github.com/acme/shared-repo");
  assert.equal(acme.repositories[0].distinctCommitCount, 2);
  assert.equal(acme.repositories[0].pinConsistency, "multiple-commits");
  assert.deepEqual(
    acme.repositories[0].commits.map((entry) => entry.commit),
    [COMMIT_A, COMMIT_B],
  );
  assert.notEqual(
    acme.repositories[0].commits[0].commit,
    acme.repositories[0].commits[1].commit,
  );
  assert.equal(acme.repositories[0].commits[0].commit.length, 40);
  assert.equal(acme.repositories[0].commits[1].commit.length, 40);

  const beta = review.providers.find((entry) => entry.provider === "beta");
  assert.ok(beta);
  assert.equal(beta.repositoryCount, 2);
  assert.equal(beta.multipleRepositories, true);
  assert.equal(beta.hasMixedPinsWithinAnyRepository, false);
  assert.deepEqual(
    beta.repositories.map((entry) => ({
      repository: entry.repository,
      distinctCommitCount: entry.distinctCommitCount,
      pinConsistency: entry.pinConsistency,
      commit: entry.commits[0].commit,
    })),
    [
      {
        repository: "github.com/beta/repo-one",
        distinctCommitCount: 1,
        pinConsistency: "single-commit",
        commit: COMMIT_C,
      },
      {
        repository: "github.com/beta/repo-two",
        distinctCommitCount: 1,
        pinConsistency: "single-commit",
        commit: COMMIT_D,
      },
    ],
  );
});

test("keeps multiple providers sharing a repository basename separate", () => {
  const rows = projectImportRows(
    makeBelt([
      skillItem("first-skill", "github.com/alpha/skills", "skills/a", COMMIT_A),
      skillItem(
        "second-skill",
        "github.com/gamma/skills",
        "skills/b",
        COMMIT_A,
      ),
      skillItem("third-skill", "github.com/gamma/skills", "skills/c", COMMIT_B),
    ]),
  );

  const review = reviewImportProviderPinConcentration(rows);
  assertCoversEachSkillOnce(rows, review);
  assert.deepEqual(
    review.providers.map((entry) => ({
      provider: entry.provider,
      repositories: entry.repositories.map((repo) => ({
        repository: repo.repository,
        pinConsistency: repo.pinConsistency,
        skillCount: repo.skillCount,
      })),
    })),
    [
      {
        provider: "alpha",
        repositories: [
          {
            repository: "github.com/alpha/skills",
            pinConsistency: "single-commit",
            skillCount: 1,
          },
        ],
      },
      {
        provider: "gamma",
        repositories: [
          {
            repository: "github.com/gamma/skills",
            pinConsistency: "multiple-commits",
            skillCount: 2,
          },
        ],
      },
    ],
  );
});

test("preserves original row numbers with interleaved tools and stays stable when only tool order changes", () => {
  const beltA = makeBelt([
    toolItem("server-a", ["tool-one", "tool-two"]),
    skillItem("skill-one", "github.com/acme/skills", "skills/one", COMMIT_A),
    toolItem("server-b", ["tool-three"]),
    skillItem("skill-two", "github.com/acme/skills", "skills/two", COMMIT_A),
    toolItem("server-c", ["tool-four"]),
    skillItem(
      "skill-three",
      "github.com/acme/skills",
      "skills/three",
      COMMIT_B,
    ),
  ]);

  const beltB = makeBelt([
    skillItem("skill-one", "github.com/acme/skills", "skills/one", COMMIT_A),
    skillItem("skill-two", "github.com/acme/skills", "skills/two", COMMIT_A),
    toolItem("server-c", ["tool-four"]),
    toolItem("server-a", ["tool-two", "tool-one"]),
    skillItem(
      "skill-three",
      "github.com/acme/skills",
      "skills/three",
      COMMIT_B,
    ),
    toolItem("server-b", ["tool-three"]),
  ]);

  const beltC = makeBelt([
    toolItem("server-c", ["tool-four"]),
    toolItem("server-b", ["tool-three"]),
    skillItem("skill-one", "github.com/acme/skills", "skills/one", COMMIT_A),
    toolItem("server-a", ["tool-two"]),
    skillItem("skill-two", "github.com/acme/skills", "skills/two", COMMIT_A),
    toolItem("server-a", ["tool-one"]),
    skillItem(
      "skill-three",
      "github.com/acme/skills",
      "skills/three",
      COMMIT_B,
    ),
  ]);

  const rowsA = projectImportRows(beltA);
  const rowsB = projectImportRows(beltB);
  const rowsC = projectImportRows(beltC);

  const reviewA = reviewImportProviderPinConcentration(rowsA);
  const reviewB = reviewImportProviderPinConcentration(rowsB);
  const reviewC = reviewImportProviderPinConcentration(rowsC);

  assertCoversEachSkillOnce(rowsA, reviewA);
  assertCoversEachSkillOnce(rowsB, reviewB);
  assertCoversEachSkillOnce(rowsC, reviewC);

  const acmeRepo = reviewA.providers[0].repositories[0];
  assert.deepEqual(
    acmeRepo.commits.map((entry) => ({
      commit: entry.commit,
      rowNumbers: entry.rows.map((row) => row.rowNumber),
    })),
    [
      { commit: COMMIT_A, rowNumbers: [3, 5] },
      { commit: COMMIT_B, rowNumbers: [7] },
    ],
  );

  // Reordering tool rows around or between skills does not change groups or consistency.
  assert.deepEqual(stripRowLinks(reviewA), stripRowLinks(reviewB));
  assert.deepEqual(stripRowLinks(reviewA), stripRowLinks(reviewC));

  // Reordering tool rows strictly in-place leaves even exact row links identical.
  assert.deepEqual(reviewA, reviewC);
});

test("keeps duplicate skill rows at the same commit as distinct row links", () => {
  const rows = projectImportRows(
    makeBelt([
      skillItem("dup-skill", "github.com/acme/skills", "skills/dup", COMMIT_A),
      toolItem("srv", ["check"]),
      skillItem("dup-skill", "github.com/acme/skills", "skills/dup", COMMIT_A),
    ]),
  );

  const review = reviewImportProviderPinConcentration(rows);
  assertCoversEachSkillOnce(rows, review);

  const commitGroup = review.providers[0].repositories[0].commits[0];
  assert.equal(commitGroup.skillCount, 2);
  assert.deepEqual(commitGroup.folders, ["skills/dup"]);
  assert.deepEqual(
    commitGroup.rows.map((row) => row.rowNumber),
    [1, 3],
  );
});

test("keeps full exact commits distinct when case differs and does not mutate input or expose ranking/trust fields", () => {
  const upperCommit = COMMIT_A.toUpperCase();
  const rows = [
    {
      kind: "skill",
      name: "lower",
      provider: "acme",
      repo: "github.com/acme/skills",
      path: "skills/lower",
      commit: COMMIT_A,
    },
    {
      kind: "skill",
      name: "upper",
      provider: "acme",
      repo: "github.com/acme/skills",
      path: "skills/upper",
      commit: upperCommit,
    },
  ];
  const snapshot = structuredClone(rows);

  const review = reviewImportProviderPinConcentration(rows);
  assert.deepEqual(rows, snapshot);
  assertCoversEachSkillOnce(rows, review);

  const repo = review.providers[0].repositories[0];
  assert.equal(repo.distinctCommitCount, 2);
  assert.equal(repo.pinConsistency, "multiple-commits");
  assert.deepEqual(
    repo.commits.map((entry) => entry.commit),
    [upperCommit, COMMIT_A],
  );

  // Result is frozen and carries no ranking, trust, or chosen-revision fields.
  assert.equal(Object.isFrozen(review), true);
  assert.equal(Object.isFrozen(review.providers), true);
  assert.equal(Object.isFrozen(review.providers[0]), true);
  assert.equal(Object.isFrozen(repo), true);
  assert.equal(Object.isFrozen(repo.commits), true);
  assert.equal(Object.isFrozen(repo.commits[0]), true);
  assert.equal(Object.isFrozen(repo.commits[0].folders), true);
  assert.equal(Object.isFrozen(repo.commits[0].rows), true);
  assert.equal(Object.isFrozen(repo.commits[0].rows[0]), true);

  const serializedKeys = JSON.stringify(review);
  for (const forbidden of [
    "trust",
    "rank",
    "score",
    "recommended",
    "preferred",
    "selected",
    "chosen",
  ]) {
    assert.equal(
      serializedKeys.toLowerCase().includes(forbidden),
      false,
      `unexpected field matching ${forbidden}`,
    );
  }
});

test("remains stable across provider and repository input order without ranking providers", () => {
  const beltOne = makeBelt([
    skillItem("z-skill", "github.com/zeta/skills", "skills/z", COMMIT_C),
    skillItem("a-skill", "github.com/alpha/skills", "skills/a", COMMIT_A),
    skillItem("a-two", "github.com/alpha/skills", "skills/a2", COMMIT_B),
  ]);
  const beltTwo = makeBelt([
    skillItem("a-two", "github.com/alpha/skills", "skills/a2", COMMIT_B),
    skillItem("z-skill", "github.com/zeta/skills", "skills/z", COMMIT_C),
    skillItem("a-skill", "github.com/alpha/skills", "skills/a", COMMIT_A),
  ]);

  const reviewOne = reviewImportProviderPinConcentration(
    projectImportRows(beltOne),
  );
  const reviewTwo = reviewImportProviderPinConcentration(
    projectImportRows(beltTwo),
  );

  assert.deepEqual(
    reviewOne.providers.map((entry) => entry.provider),
    ["alpha", "zeta"],
  );
  assert.deepEqual(stripRowLinks(reviewOne), stripRowLinks(reviewTwo));
});
