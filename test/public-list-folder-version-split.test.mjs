import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import {
  comparePublicListFolderVersionSplits,
  formatPublicListFolderVersionSplits,
} from "../packages/core/src/public-list-folder-version-split.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const COMMIT_C =
  "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";

function makeBeltYaml({
  name,
  version = "1.0.0",
  comment,
  skills = [],
  tools = [],
  eol = "\n",
}) {
  const lines = [
    ...(comment ? [`# ${comment}`] : []),
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    "license: CC-BY-4.0",
    "tasks:",
    "  - check a website",
    "category: testing-and-quality",
    "items:",
    ...skills.flatMap((skill) => [
      "  - kind: skill",
      `    name: ${skill.name}`,
      `    repo: ${skill.repo}`,
      `    path: ${skill.path}`,
      `    commit: ${skill.commit}`,
    ]),
    ...tools.flatMap((tool) => [
      "  - kind: tool",
      `    server: ${tool.server}`,
      `    package: ${tool.package}`,
      "    tools:",
      `      - name: ${tool.toolName}`,
      `        fingerprint: ${tool.fingerprint}`,
    ]),
  ];
  return `${lines.join(eol)}${eol}`;
}

function buildListOrThrow(files) {
  const built = buildBeltList(files);
  assert.equal(
    built.ok,
    true,
    built.ok
      ? ""
      : built.problems.map((p) => `${p.file}: ${p.message}`).join("\n"),
  );
  return built.text;
}

test("tracks partial update through newly split, still split, and reunited convergence", () => {
  const repo = "github.com/example-org/shared-skills";
  const folder = "skills/site-check";

  const alignedV1 = buildListOrThrow([
    {
      name: "alpha.yaml",
      text: makeBeltYaml({
        name: "alpha",
        skills: [{ name: "site-check", repo, path: folder, commit: COMMIT_A }],
      }),
    },
    {
      name: "beta.yaml",
      text: makeBeltYaml({
        name: "beta",
        skills: [{ name: "site-check", repo, path: folder, commit: COMMIT_A }],
      }),
    },
  ]);

  const partialUpdate = buildListOrThrow([
    {
      name: "alpha.yaml",
      text: makeBeltYaml({
        name: "alpha",
        skills: [{ name: "site-check", repo, path: folder, commit: COMMIT_B }],
      }),
    },
    {
      name: "beta.yaml",
      text: makeBeltYaml({
        name: "beta",
        skills: [{ name: "site-check", repo, path: folder, commit: COMMIT_A }],
      }),
    },
  ]);

  const stillSplit = buildListOrThrow([
    {
      name: "alpha.yaml",
      text: makeBeltYaml({
        name: "alpha",
        skills: [{ name: "site-check", repo, path: folder, commit: COMMIT_B }],
      }),
    },
    {
      name: "beta.yaml",
      text: makeBeltYaml({
        name: "beta",
        skills: [{ name: "site-check", repo, path: folder, commit: COMMIT_A }],
      }),
    },
    {
      name: "gamma.yaml",
      text: makeBeltYaml({
        name: "gamma",
        skills: [{ name: "site-check", repo, path: folder, commit: COMMIT_C }],
      }),
    },
  ]);

  const converged = buildListOrThrow([
    {
      name: "alpha.yaml",
      text: makeBeltYaml({
        name: "alpha",
        skills: [{ name: "site-check", repo, path: folder, commit: COMMIT_B }],
      }),
    },
    {
      name: "beta.yaml",
      text: makeBeltYaml({
        name: "beta",
        skills: [{ name: "site-check", repo, path: folder, commit: COMMIT_B }],
      }),
    },
    {
      name: "gamma.yaml",
      text: makeBeltYaml({
        name: "gamma",
        skills: [{ name: "site-check", repo, path: folder, commit: COMMIT_B }],
      }),
    },
  ]);

  const step1 = comparePublicListFolderVersionSplits(alignedV1, partialUpdate);
  assert.deepEqual(step1, {
    newlySplit: [
      {
        repo,
        path: folder,
        beforeCommits: [COMMIT_A],
        afterCommits: [COMMIT_A, COMMIT_B],
        before: [
          { file: "belts/alpha.yaml", commit: COMMIT_A },
          { file: "belts/beta.yaml", commit: COMMIT_A },
        ],
        after: [
          { file: "belts/alpha.yaml", commit: COMMIT_B },
          { file: "belts/beta.yaml", commit: COMMIT_A },
        ],
      },
    ],
    stillSplit: [],
    reunited: [],
  });

  const step2 = comparePublicListFolderVersionSplits(partialUpdate, stillSplit);
  assert.equal(step2.newlySplit.length, 0);
  assert.equal(step2.reunited.length, 0);
  assert.deepEqual(step2.stillSplit, [
    {
      repo,
      path: folder,
      beforeCommits: [COMMIT_A, COMMIT_B],
      afterCommits: [COMMIT_A, COMMIT_C, COMMIT_B],
      before: [
        { file: "belts/alpha.yaml", commit: COMMIT_B },
        { file: "belts/beta.yaml", commit: COMMIT_A },
      ],
      after: [
        { file: "belts/alpha.yaml", commit: COMMIT_B },
        { file: "belts/beta.yaml", commit: COMMIT_A },
        { file: "belts/gamma.yaml", commit: COMMIT_C },
      ],
    },
  ]);

  const step3 = comparePublicListFolderVersionSplits(stillSplit, converged);
  assert.equal(step3.newlySplit.length, 0);
  assert.equal(step3.stillSplit.length, 0);
  assert.deepEqual(step3.reunited, [
    {
      repo,
      path: folder,
      beforeCommits: [COMMIT_A, COMMIT_C, COMMIT_B],
      afterCommits: [COMMIT_B],
      before: [
        { file: "belts/alpha.yaml", commit: COMMIT_B },
        { file: "belts/beta.yaml", commit: COMMIT_A },
        { file: "belts/gamma.yaml", commit: COMMIT_C },
      ],
      after: [
        { file: "belts/alpha.yaml", commit: COMMIT_B },
        { file: "belts/beta.yaml", commit: COMMIT_B },
        { file: "belts/gamma.yaml", commit: COMMIT_B },
      ],
    },
  ]);

  const formatted = formatPublicListFolderVersionSplits(step1);
  assert.match(formatted, /Newly split \(1\):/);
  assert.ok(formatted.includes(repo));
  assert.ok(formatted.includes(folder));
  assert.ok(formatted.includes("belts/alpha.yaml"));
  assert.ok(formatted.includes(COMMIT_B));
  assert.ok(formatted.includes("belts/beta.yaml"));
  assert.ok(formatted.includes(COMMIT_A));
  assert.match(formatted, /informational/i);
  assert.match(formatted, /no preferred commit/i);
  assert.equal("preferred" in step1.newlySplit[0], false);
  assert.equal("recommended" in step1.newlySplit[0], false);
});

test("treats removing belts from a split group as reunited", () => {
  const repo = "github.com/example-org/shared-skills";
  const folder = "skills/audit";

  const split = buildListOrThrow([
    {
      name: "alpha.yaml",
      text: makeBeltYaml({
        name: "alpha",
        skills: [{ name: "audit", repo, path: folder, commit: COMMIT_A }],
      }),
    },
    {
      name: "beta.yaml",
      text: makeBeltYaml({
        name: "beta",
        skills: [{ name: "audit", repo, path: folder, commit: COMMIT_B }],
      }),
    },
  ]);

  const oneRemoved = buildListOrThrow([
    {
      name: "alpha.yaml",
      text: makeBeltYaml({
        name: "alpha",
        skills: [{ name: "audit", repo, path: folder, commit: COMMIT_A }],
      }),
    },
  ]);

  const oneRemovedReport = comparePublicListFolderVersionSplits(
    split,
    oneRemoved,
  );
  assert.deepEqual(oneRemovedReport, {
    newlySplit: [],
    stillSplit: [],
    reunited: [
      {
        repo,
        path: folder,
        beforeCommits: [COMMIT_A, COMMIT_B],
        afterCommits: [COMMIT_A],
        before: [
          { file: "belts/alpha.yaml", commit: COMMIT_A },
          { file: "belts/beta.yaml", commit: COMMIT_B },
        ],
        after: [{ file: "belts/alpha.yaml", commit: COMMIT_A }],
      },
    ],
  });

  const allRemoved = buildListOrThrow([
    {
      name: "unrelated.yaml",
      text: makeBeltYaml({
        name: "unrelated",
        tools: [
          {
            server: "helper",
            package: "npm:@example-org/helper@1.0.0",
            toolName: "ping",
            fingerprint:
              "sha256:0000000000000000000000000000000000000000000000000000000000000000",
          },
        ],
      }),
    },
  ]);

  const allRemovedReport = comparePublicListFolderVersionSplits(
    split,
    allRemoved,
  );
  assert.deepEqual(allRemovedReport, {
    newlySplit: [],
    stillSplit: [],
    reunited: [
      {
        repo,
        path: folder,
        beforeCommits: [COMMIT_A, COMMIT_B],
        afterCommits: [],
        before: [
          { file: "belts/alpha.yaml", commit: COMMIT_A },
          { file: "belts/beta.yaml", commit: COMMIT_B },
        ],
        after: [],
      },
    ],
  });
});

test("tracks root folder splits and keeps unrelated monorepo folders separate", () => {
  const repo = "github.com/example-org/monorepo";

  const before = buildListOrThrow([
    {
      name: "alpha.yaml",
      text: makeBeltYaml({
        name: "alpha",
        skills: [
          { name: "root-skill", repo, path: ".", commit: COMMIT_A },
          { name: "sub-a", repo, path: "skills/sub-a", commit: COMMIT_A },
          { name: "sub-upper", repo, path: "skills/Sub", commit: COMMIT_A },
        ],
      }),
    },
    {
      name: "beta.yaml",
      text: makeBeltYaml({
        name: "beta",
        skills: [
          { name: "root-skill", repo, path: ".", commit: COMMIT_A },
          { name: "sub-b", repo, path: "skills/sub-b", commit: COMMIT_B },
          { name: "sub-lower", repo, path: "skills/sub", commit: COMMIT_B },
        ],
      }),
    },
  ]);

  const after = buildListOrThrow([
    {
      name: "alpha.yaml",
      text: makeBeltYaml({
        name: "alpha",
        skills: [
          { name: "root-skill", repo, path: ".", commit: COMMIT_B },
          { name: "sub-a", repo, path: "skills/sub-a", commit: COMMIT_A },
          { name: "sub-upper", repo, path: "skills/Sub", commit: COMMIT_A },
        ],
      }),
    },
    {
      name: "beta.yaml",
      text: makeBeltYaml({
        name: "beta",
        skills: [
          { name: "root-skill", repo, path: ".", commit: COMMIT_A },
          { name: "sub-b", repo, path: "skills/sub-b", commit: COMMIT_B },
          { name: "sub-lower", repo, path: "skills/sub", commit: COMMIT_B },
        ],
      }),
    },
  ]);

  const report = comparePublicListFolderVersionSplits(before, after);
  assert.deepEqual(report, {
    newlySplit: [
      {
        repo,
        path: ".",
        beforeCommits: [COMMIT_A],
        afterCommits: [COMMIT_A, COMMIT_B],
        before: [
          { file: "belts/alpha.yaml", commit: COMMIT_A },
          { file: "belts/beta.yaml", commit: COMMIT_A },
        ],
        after: [
          { file: "belts/alpha.yaml", commit: COMMIT_B },
          { file: "belts/beta.yaml", commit: COMMIT_A },
        ],
      },
    ],
    stillSplit: [],
    reunited: [],
  });
});

test("keeps equal skill names from different repositories separate", () => {
  const before = buildListOrThrow([
    {
      name: "alpha.yaml",
      text: makeBeltYaml({
        name: "alpha",
        skills: [
          {
            name: "same-name",
            repo: "github.com/org-one/skills",
            path: "skills/same-name",
            commit: COMMIT_A,
          },
        ],
      }),
    },
    {
      name: "beta.yaml",
      text: makeBeltYaml({
        name: "beta",
        skills: [
          {
            name: "same-name",
            repo: "github.com/org-two/skills",
            path: "skills/same-name",
            commit: COMMIT_B,
          },
        ],
      }),
    },
  ]);

  const after = buildListOrThrow([
    {
      name: "alpha.yaml",
      text: makeBeltYaml({
        name: "alpha",
        skills: [
          {
            name: "same-name",
            repo: "github.com/org-one/skills",
            path: "skills/same-name",
            commit: COMMIT_C,
          },
        ],
      }),
    },
    {
      name: "beta.yaml",
      text: makeBeltYaml({
        name: "beta",
        skills: [
          {
            name: "same-name",
            repo: "github.com/org-two/skills",
            path: "skills/same-name",
            commit: COMMIT_B,
          },
        ],
      }),
    },
  ]);

  const report = comparePublicListFolderVersionSplits(before, after);
  assert.deepEqual(report, {
    newlySplit: [],
    stillSplit: [],
    reunited: [],
  });
  assert.match(
    formatPublicListFolderVersionSplits(report),
    /No folder version splits/i,
  );
});

test("reports no splits for a text-only rewrite", () => {
  const repo = "github.com/example-org/shared-skills";

  const before = buildListOrThrow([
    {
      name: "alpha.yaml",
      text: makeBeltYaml({
        name: "alpha",
        comment: "original comment",
        skills: [{ name: "lint", repo, path: "skills/lint", commit: COMMIT_A }],
      }),
    },
    {
      name: "beta.yaml",
      text: makeBeltYaml({
        name: "beta",
        skills: [{ name: "lint", repo, path: "skills/lint", commit: COMMIT_A }],
      }),
    },
  ]);

  const after = buildListOrThrow([
    {
      name: "alpha.yaml",
      text: makeBeltYaml({
        name: "alpha",
        comment: "rewritten comment with CRLF",
        eol: "\r\n",
        skills: [{ name: "lint", repo, path: "skills/lint", commit: COMMIT_A }],
      }),
    },
    {
      name: "beta.yaml",
      text: makeBeltYaml({
        name: "beta",
        skills: [{ name: "lint", repo, path: "skills/lint", commit: COMMIT_A }],
      }),
    },
  ]);

  assert.notEqual(before, after);
  assert.deepEqual(comparePublicListFolderVersionSplits(before, after), {
    newlySplit: [],
    stillSplit: [],
    reunited: [],
  });
});

test("produces deterministic output regardless of snapshot belt ordering", () => {
  const repoA = "github.com/example-org/repo-a";
  const repoB = "github.com/example-org/repo-b";

  const before = buildListOrThrow([
    {
      name: "alpha.yaml",
      text: makeBeltYaml({
        name: "alpha",
        skills: [
          { name: "one", repo: repoA, path: "skills/one", commit: COMMIT_A },
          { name: "two", repo: repoB, path: "skills/two", commit: COMMIT_A },
        ],
      }),
    },
    {
      name: "beta.yaml",
      text: makeBeltYaml({
        name: "beta",
        skills: [
          { name: "one", repo: repoA, path: "skills/one", commit: COMMIT_A },
          { name: "two", repo: repoB, path: "skills/two", commit: COMMIT_A },
        ],
      }),
    },
  ]);

  const after = buildListOrThrow([
    {
      name: "alpha.yaml",
      text: makeBeltYaml({
        name: "alpha",
        skills: [
          { name: "one", repo: repoA, path: "skills/one", commit: COMMIT_B },
          { name: "two", repo: repoB, path: "skills/two", commit: COMMIT_C },
        ],
      }),
    },
    {
      name: "beta.yaml",
      text: makeBeltYaml({
        name: "beta",
        skills: [
          { name: "one", repo: repoA, path: "skills/one", commit: COMMIT_A },
          { name: "two", repo: repoB, path: "skills/two", commit: COMMIT_A },
        ],
      }),
    },
  ]);

  const parsedAfter = JSON.parse(after);
  const reversedAfter = JSON.stringify({
    list_version: parsedAfter.list_version,
    belts: [...parsedAfter.belts].reverse(),
  });

  const report1 = comparePublicListFolderVersionSplits(before, after);
  const report2 = comparePublicListFolderVersionSplits(before, reversedAfter);

  assert.equal(JSON.stringify(report1), JSON.stringify(report2));
  assert.equal(
    formatPublicListFolderVersionSplits(report1),
    formatPublicListFolderVersionSplits(report2),
  );
  assert.deepEqual(
    report1.newlySplit.map((group) => [group.repo, group.path]),
    [
      [repoA, "skills/one"],
      [repoB, "skills/two"],
    ],
  );
});

test("rejects a snapshot with repeated skill folder inside a single belt file", () => {
  const repo = "github.com/example-org/shared-skills";
  const folder = "skills/dup";

  const valid = buildListOrThrow([
    {
      name: "alpha.yaml",
      text: makeBeltYaml({
        name: "alpha",
        skills: [{ name: "dup-one", repo, path: folder, commit: COMMIT_A }],
      }),
    },
  ]);

  const repeated = JSON.parse(valid);
  repeated.belts[0].belt.items.push({
    kind: "skill",
    name: "dup-two",
    repo,
    path: folder,
    commit: COMMIT_B,
  });

  assert.throws(
    () => comparePublicListFolderVersionSplits(valid, JSON.stringify(repeated)),
    /Skill repository and path are repeated/i,
  );
});

test("rejects invalid snapshots through parsePublicBeltList", () => {
  const valid = buildListOrThrow([
    {
      name: "alpha.yaml",
      text: makeBeltYaml({
        name: "alpha",
        skills: [
          {
            name: "site-check",
            repo: "github.com/example-org/shared-skills",
            path: "skills/site-check",
            commit: COMMIT_A,
          },
        ],
      }),
    },
  ]);

  assert.throws(
    () => comparePublicListFolderVersionSplits(null, valid),
    TypeError,
  );
  assert.throws(
    () => comparePublicListFolderVersionSplits(valid, undefined),
    TypeError,
  );
  assert.throws(
    () => comparePublicListFolderVersionSplits("{not json", valid),
    /not valid JSON/i,
  );
  assert.throws(
    () =>
      comparePublicListFolderVersionSplits(
        valid,
        JSON.stringify({ list_version: 2, belts: [] }),
      ),
    /unsupported public belt list version/i,
  );
  assert.throws(
    () =>
      comparePublicListFolderVersionSplits(
        JSON.stringify({ list_version: 1, belts: [], extra: true }),
        valid,
      ),
    /unknown key/i,
  );

  const badRepo = JSON.parse(valid);
  badRepo.belts[0].belt.items[0].repo = "github.com/Example-Org/shared-skills";
  assert.throws(
    () => comparePublicListFolderVersionSplits(JSON.stringify(badRepo), valid),
    /invalid/i,
  );

  const badPath = JSON.parse(valid);
  badPath.belts[0].belt.items[0].path = "../escape";
  assert.throws(
    () => comparePublicListFolderVersionSplits(valid, JSON.stringify(badPath)),
    /invalid/i,
  );

  const badCommit = JSON.parse(valid);
  badCommit.belts[0].belt.items[0].commit = "01234567";
  assert.throws(
    () =>
      comparePublicListFolderVersionSplits(JSON.stringify(badCommit), valid),
    /invalid/i,
  );

  const dupCase = JSON.parse(valid);
  dupCase.belts.push({
    ...structuredClone(dupCase.belts[0]),
    file: "belts/ALPHA.yaml",
  });
  assert.throws(
    () => comparePublicListFolderVersionSplits(valid, JSON.stringify(dupCase)),
    /duplicates another belt/i,
  );
});
