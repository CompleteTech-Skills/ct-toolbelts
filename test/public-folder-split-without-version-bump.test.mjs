import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import {
  comparePublicListFolderVersionSplits,
  formatPublicListFolderVersionSplits,
} from "../packages/core/src/public-list-folder-version-split.ts";
import { locatePublicListVersionReusePins } from "../packages/core/src/public-list-version-reuse-pins.ts";

const SHARED_REPO = "github.com/example-org/shared-skills";
const ALT_REPO = "github.com/other-org/alt-skills";
const SHARED_PATH = "skills/site-check";
const SKILL_NAME = "site-check";

const COMMIT_A = "1111111111111111111111111111111111111111";
const COMMIT_B = "2222222222222222222222222222222222222222";
const COMMIT_C = "3333333333333333333333333333333333333333";
const COMMIT_ALT = "4444444444444444444444444444444444444444";

function makeBeltYaml({ name, version, skills }) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: Synthetic ${name} belt for split and version-reuse checks.`,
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
      `    commit: "${skill.commit}"`,
    ]),
  ];
  return `${lines.join("\n")}\n`;
}

function buildOrThrow(files) {
  const built = buildBeltList(files);
  assert.equal(
    built.ok,
    true,
    built.ok
      ? ""
      : built.problems.map((p) => `${p.file}: ${p.message}`).join("\n"),
  );
  return built;
}

function makeFixtureFiles({
  alphaVersion,
  alphaCommit,
  betaVersion,
  betaCommit,
  gammaVersion,
  gammaCommit,
  altCommit = COMMIT_ALT,
  order = [0, 1, 2],
}) {
  const entries = [
    {
      name: "alpha.yaml",
      text: makeBeltYaml({
        name: "alpha",
        version: alphaVersion,
        skills: [
          {
            name: SKILL_NAME,
            repo: SHARED_REPO,
            path: SHARED_PATH,
            commit: alphaCommit,
          },
          {
            name: SKILL_NAME,
            repo: ALT_REPO,
            path: SHARED_PATH,
            commit: altCommit,
          },
        ],
      }),
    },
    {
      name: "beta.yaml",
      text: makeBeltYaml({
        name: "beta",
        version: betaVersion,
        skills: [
          {
            name: SKILL_NAME,
            repo: SHARED_REPO,
            path: SHARED_PATH,
            commit: betaCommit,
          },
        ],
      }),
    },
    {
      name: "gamma.yaml",
      text: makeBeltYaml({
        name: "gamma",
        version: gammaVersion,
        skills: [
          {
            name: SKILL_NAME,
            repo: SHARED_REPO,
            path: SHARED_PATH,
            commit: gammaCommit,
          },
        ],
      }),
    },
  ];
  return order.map((index) => entries[index]);
}

const ALL_PERMUTATIONS = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0],
];

const REVISIONS = {
  aligned: {
    alphaVersion: "1.0.0",
    alphaCommit: COMMIT_A,
    betaVersion: "1.0.0",
    betaCommit: COMMIT_A,
    gammaVersion: "1.0.0",
    gammaCommit: COMMIT_A,
  },
  silentSplit: {
    alphaVersion: "1.0.0",
    alphaCommit: COMMIT_B,
    betaVersion: "1.0.0",
    betaCommit: COMMIT_A,
    gammaVersion: "1.0.0",
    gammaCommit: COMMIT_C,
  },
  oneBumpedStillSplit: {
    alphaVersion: "1.1.0",
    alphaCommit: COMMIT_B,
    betaVersion: "1.0.0",
    betaCommit: COMMIT_A,
    gammaVersion: "1.0.0",
    gammaCommit: COMMIT_C,
  },
  reunitedWithoutBumps: {
    alphaVersion: "1.1.0",
    alphaCommit: COMMIT_B,
    betaVersion: "1.0.0",
    betaCommit: COMMIT_B,
    gammaVersion: "1.0.0",
    gammaCommit: COMMIT_B,
  },
  reunitedAndBumped: {
    alphaVersion: "1.1.0",
    alphaCommit: COMMIT_B,
    betaVersion: "1.1.0",
    betaCommit: COMMIT_B,
    gammaVersion: "1.1.0",
    gammaCommit: COMMIT_B,
  },
};

function entrySha(built, file) {
  const entry = built.list.belts.find((candidate) => candidate.file === file);
  assert.ok(entry, `expected entry ${file}`);
  return entry.sha256;
}

function emptyEvidence(file) {
  return {
    file,
    skills: {
      added: [],
      removed: [],
      replaced: [],
    },
    tools: {
      added: [],
      removed: [],
      fingerprintChanged: [],
      originChanged: [],
    },
    fileOnlyDriftReasons: [],
  };
}

test("detects silent folder split across three belts and reports exact per-file reuse evidence", () => {
  const aligned = buildOrThrow(makeFixtureFiles(REVISIONS.aligned));
  const silentSplit = buildOrThrow(makeFixtureFiles(REVISIONS.silentSplit));

  const splitReport = comparePublicListFolderVersionSplits(
    aligned.text,
    silentSplit.text,
  );
  assert.deepEqual(splitReport, {
    newlySplit: [
      {
        repo: SHARED_REPO,
        path: SHARED_PATH,
        beforeCommits: [COMMIT_A],
        afterCommits: [COMMIT_A, COMMIT_B, COMMIT_C],
        before: [
          { file: "belts/alpha.yaml", commit: COMMIT_A },
          { file: "belts/beta.yaml", commit: COMMIT_A },
          { file: "belts/gamma.yaml", commit: COMMIT_A },
        ],
        after: [
          { file: "belts/alpha.yaml", commit: COMMIT_B },
          { file: "belts/beta.yaml", commit: COMMIT_A },
          { file: "belts/gamma.yaml", commit: COMMIT_C },
        ],
      },
    ],
    stillSplit: [],
    reunited: [],
  });

  const reuseReport = locatePublicListVersionReusePins(
    aligned.text,
    silentSplit,
  );
  assert.deepEqual(reuseReport, {
    status: "ok",
    isCurrent: false,
    reusedVersions: [
      {
        finding: {
          file: "belts/alpha.yaml",
          previousFile: "belts/alpha.yaml",
          name: "alpha",
          version: "1.0.0",
          changedGroups: ["member_pins"],
          previousSha256: entrySha(aligned, "belts/alpha.yaml"),
          nextSha256: entrySha(silentSplit, "belts/alpha.yaml"),
        },
        pinEvidence: {
          ...emptyEvidence("belts/alpha.yaml"),
          skills: {
            added: [],
            removed: [],
            replaced: [
              {
                repo: SHARED_REPO,
                folder: SHARED_PATH,
                previousCommit: COMMIT_A,
                currentCommit: COMMIT_B,
                previousName: SKILL_NAME,
                currentName: SKILL_NAME,
              },
            ],
          },
        },
      },
      {
        finding: {
          file: "belts/gamma.yaml",
          previousFile: "belts/gamma.yaml",
          name: "gamma",
          version: "1.0.0",
          changedGroups: ["member_pins"],
          previousSha256: entrySha(aligned, "belts/gamma.yaml"),
          nextSha256: entrySha(silentSplit, "belts/gamma.yaml"),
        },
        pinEvidence: {
          ...emptyEvidence("belts/gamma.yaml"),
          skills: {
            added: [],
            removed: [],
            replaced: [
              {
                repo: SHARED_REPO,
                folder: SHARED_PATH,
                previousCommit: COMMIT_A,
                currentCommit: COMMIT_C,
                previousName: SKILL_NAME,
                currentName: SKILL_NAME,
              },
            ],
          },
        },
      },
    ],
    sourceOnlyChanges: [],
  });

  // Same-path skill in a different repository is kept distinct from the split.
  const formatted = formatPublicListFolderVersionSplits(splitReport);
  assert.match(formatted, /Newly split \(1\):/);
  assert.ok(!formatted.includes(ALT_REPO));
});

test("version reuse and folder disagreement clear independently across bump and reunion steps", () => {
  const aligned = buildOrThrow(makeFixtureFiles(REVISIONS.aligned));
  const silentSplit = buildOrThrow(makeFixtureFiles(REVISIONS.silentSplit));
  const oneBumpedStillSplit = buildOrThrow(
    makeFixtureFiles(REVISIONS.oneBumpedStillSplit),
  );
  const reunitedWithoutBumps = buildOrThrow(
    makeFixtureFiles(REVISIONS.reunitedWithoutBumps),
  );
  const reunitedAndBumped = buildOrThrow(
    makeFixtureFiles(REVISIONS.reunitedAndBumped),
  );

  // Step 1: bump only alpha (1.0.0 -> 1.1.0) while gamma stays at 1.0.0 on COMMIT_C.
  // Relative to silentSplit, version reuse clears while the folder stays split.
  assert.deepEqual(
    comparePublicListFolderVersionSplits(
      silentSplit.text,
      oneBumpedStillSplit.text,
    ),
    {
      newlySplit: [],
      stillSplit: [
        {
          repo: SHARED_REPO,
          path: SHARED_PATH,
          beforeCommits: [COMMIT_A, COMMIT_B, COMMIT_C],
          afterCommits: [COMMIT_A, COMMIT_B, COMMIT_C],
          before: [
            { file: "belts/alpha.yaml", commit: COMMIT_B },
            { file: "belts/beta.yaml", commit: COMMIT_A },
            { file: "belts/gamma.yaml", commit: COMMIT_C },
          ],
          after: [
            { file: "belts/alpha.yaml", commit: COMMIT_B },
            { file: "belts/beta.yaml", commit: COMMIT_A },
            { file: "belts/gamma.yaml", commit: COMMIT_C },
          ],
        },
      ],
      reunited: [],
    },
  );
  assert.deepEqual(
    locatePublicListVersionReusePins(silentSplit.text, oneBumpedStillSplit),
    {
      status: "ok",
      isCurrent: false,
      reusedVersions: [],
      sourceOnlyChanges: [],
    },
  );

  // Relative to aligned, alpha's bump clears alpha's reuse finding while gamma remains flagged.
  const alignedToOneBumped = locatePublicListVersionReusePins(
    aligned.text,
    oneBumpedStillSplit,
  );
  assert.equal(alignedToOneBumped.status, "ok");
  assert.equal(alignedToOneBumped.isCurrent, false);
  assert.deepEqual(
    alignedToOneBumped.reusedVersions.map((entry) => entry.finding.file),
    ["belts/gamma.yaml"],
  );
  assert.deepEqual(
    alignedToOneBumped.reusedVersions[0].pinEvidence.skills.replaced,
    [
      {
        repo: SHARED_REPO,
        folder: SHARED_PATH,
        previousCommit: COMMIT_A,
        currentCommit: COMMIT_C,
        previousName: SKILL_NAME,
        currentName: SKILL_NAME,
      },
    ],
  );

  // Step 2: reunite all pins on COMMIT_B without bumping beta or gamma.
  // Folder disagreement clears (reunited), while version reuse stays active for beta and gamma.
  assert.deepEqual(
    comparePublicListFolderVersionSplits(
      oneBumpedStillSplit.text,
      reunitedWithoutBumps.text,
    ),
    {
      newlySplit: [],
      stillSplit: [],
      reunited: [
        {
          repo: SHARED_REPO,
          path: SHARED_PATH,
          beforeCommits: [COMMIT_A, COMMIT_B, COMMIT_C],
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
      ],
    },
  );
  assert.deepEqual(
    locatePublicListVersionReusePins(
      oneBumpedStillSplit.text,
      reunitedWithoutBumps,
    ),
    {
      status: "ok",
      isCurrent: false,
      reusedVersions: [
        {
          finding: {
            file: "belts/beta.yaml",
            previousFile: "belts/beta.yaml",
            name: "beta",
            version: "1.0.0",
            changedGroups: ["member_pins"],
            previousSha256: entrySha(oneBumpedStillSplit, "belts/beta.yaml"),
            nextSha256: entrySha(reunitedWithoutBumps, "belts/beta.yaml"),
          },
          pinEvidence: {
            ...emptyEvidence("belts/beta.yaml"),
            skills: {
              added: [],
              removed: [],
              replaced: [
                {
                  repo: SHARED_REPO,
                  folder: SHARED_PATH,
                  previousCommit: COMMIT_A,
                  currentCommit: COMMIT_B,
                  previousName: SKILL_NAME,
                  currentName: SKILL_NAME,
                },
              ],
            },
          },
        },
        {
          finding: {
            file: "belts/gamma.yaml",
            previousFile: "belts/gamma.yaml",
            name: "gamma",
            version: "1.0.0",
            changedGroups: ["member_pins"],
            previousSha256: entrySha(oneBumpedStillSplit, "belts/gamma.yaml"),
            nextSha256: entrySha(reunitedWithoutBumps, "belts/gamma.yaml"),
          },
          pinEvidence: {
            ...emptyEvidence("belts/gamma.yaml"),
            skills: {
              added: [],
              removed: [],
              replaced: [
                {
                  repo: SHARED_REPO,
                  folder: SHARED_PATH,
                  previousCommit: COMMIT_C,
                  currentCommit: COMMIT_B,
                  previousName: SKILL_NAME,
                  currentName: SKILL_NAME,
                },
              ],
            },
          },
        },
      ],
      sourceOnlyChanges: [],
    },
  );

  // Step 3: once beta and gamma bump to 1.1.0, both checks clear against aligned.
  assert.deepEqual(
    comparePublicListFolderVersionSplits(aligned.text, reunitedAndBumped.text),
    {
      newlySplit: [],
      stillSplit: [],
      reunited: [],
    },
  );
  assert.deepEqual(
    locatePublicListVersionReusePins(aligned.text, reunitedAndBumped),
    {
      status: "ok",
      isCurrent: false,
      reusedVersions: [],
      sourceOnlyChanges: [],
    },
  );
});

test("produces identical split and reuse reports across all input file permutations", () => {
  const baselinePrev = buildOrThrow(makeFixtureFiles(REVISIONS.aligned));
  const baselineNext = buildOrThrow(makeFixtureFiles(REVISIONS.silentSplit));
  const expectedSplit = comparePublicListFolderVersionSplits(
    baselinePrev.text,
    baselineNext.text,
  );
  const expectedReuse = locatePublicListVersionReusePins(
    baselinePrev.text,
    baselineNext,
  );
  const expectedFormatted = formatPublicListFolderVersionSplits(expectedSplit);

  for (const prevOrder of ALL_PERMUTATIONS) {
    const prev = buildOrThrow(
      makeFixtureFiles({ ...REVISIONS.aligned, order: prevOrder }),
    );
    for (const nextOrder of ALL_PERMUTATIONS) {
      const next = buildOrThrow(
        makeFixtureFiles({ ...REVISIONS.silentSplit, order: nextOrder }),
      );
      const splitReport = comparePublicListFolderVersionSplits(
        prev.text,
        next.text,
      );
      const reuseReport = locatePublicListVersionReusePins(prev.text, next);

      assert.deepEqual(splitReport, expectedSplit);
      assert.deepEqual(reuseReport, expectedReuse);
      assert.equal(
        formatPublicListFolderVersionSplits(splitReport),
        expectedFormatted,
      );
    }
  }
});

test("keeps a same-path skill from a different repository independent even when its pin changes", () => {
  const before = buildOrThrow(
    makeFixtureFiles({ ...REVISIONS.aligned, altCommit: COMMIT_ALT }),
  );
  const after = buildOrThrow(
    makeFixtureFiles({ ...REVISIONS.aligned, altCommit: COMMIT_C }),
  );

  // Only ALT_REPO changed, and only alpha.yaml references ALT_REPO.
  // No folder split should appear for either repository.
  assert.deepEqual(
    comparePublicListFolderVersionSplits(before.text, after.text),
    {
      newlySplit: [],
      stillSplit: [],
      reunited: [],
    },
  );

  const reuseReport = locatePublicListVersionReusePins(before.text, after);
  assert.deepEqual(reuseReport, {
    status: "ok",
    isCurrent: false,
    reusedVersions: [
      {
        finding: {
          file: "belts/alpha.yaml",
          previousFile: "belts/alpha.yaml",
          name: "alpha",
          version: "1.0.0",
          changedGroups: ["member_pins"],
          previousSha256: entrySha(before, "belts/alpha.yaml"),
          nextSha256: entrySha(after, "belts/alpha.yaml"),
        },
        pinEvidence: {
          ...emptyEvidence("belts/alpha.yaml"),
          skills: {
            added: [],
            removed: [],
            replaced: [
              {
                repo: ALT_REPO,
                folder: SHARED_PATH,
                previousCommit: COMMIT_ALT,
                currentCommit: COMMIT_C,
                previousName: SKILL_NAME,
                currentName: SKILL_NAME,
              },
            ],
          },
        },
      },
    ],
    sourceOnlyChanges: [],
  });
});
