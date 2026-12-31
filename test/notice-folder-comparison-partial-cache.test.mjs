import assert from "node:assert/strict";
import test from "node:test";
import { joinGroupedNoticesWithComparisons } from "../packages/core/src/notice-folder-comparison-partial-cache.ts";

const REPO = "github.com/example-org/sample-skills";
const OTHER_REPO = "github.com/other-org/other-skills";
const COMMIT_A = "1111111111111111111111111111111111111111";
const COMMIT_B = "2222222222222222222222222222222222222222";
const COMPARE_URL = `https://github.com/example-org/sample-skills/compare/${COMMIT_A}...${COMMIT_B}`;

function makeComplete(
  repository,
  folder,
  fromCommit,
  toCommit,
  overrides = {},
) {
  return {
    complete: true,
    identities: {
      from: { repository, folder, commit: fromCommit },
      to: { repository, folder, commit: toCommit },
    },
    added: [],
    removed: [],
    byteChanged: [],
    executableOnly: [],
    executableChanged: [],
    ...overrides,
  };
}

function makeIncomplete(repository, folder, fromCommit, toCommit, missing) {
  return {
    complete: false,
    identities: {
      from: { repository, folder, commit: fromCommit },
      to: { repository, folder, commit: toCommit },
    },
    missing,
  };
}

function makeGroupedNotice(overrides = {}) {
  return {
    groupKey: "example-org/sample-skills@1",
    repository: REPO,
    previousCommit: COMMIT_A,
    currentCommit: COMMIT_B,
    previousVersion: "111111111111",
    currentVersion: "222222222222",
    changesUrl: COMPARE_URL,
    folders: [
      { name: "alpha-skill", folder: "skills/alpha" },
      { name: "beta-skill", folder: "skills/beta" },
      { name: "gamma-skill", folder: "skills/gamma" },
    ],
    ...overrides,
  };
}

test("joins changed, unchanged, and missing folders sharing one repository link", () => {
  const notice = makeGroupedNotice();
  const comparisons = [
    makeComplete(REPO, "skills/alpha", COMMIT_A, COMMIT_B, {
      added: ["references/new.md"],
      byteChanged: ["SKILL.md"],
    }),
    makeComplete(REPO, "skills/beta", COMMIT_A, COMMIT_B),
  ];

  const [joined] = joinGroupedNoticesWithComparisons([notice], comparisons);

  assert.equal(joined.status, "partial");
  assert.equal(joined.changesUrl, COMPARE_URL);
  assert.equal(joined.previousVersion, "111111111111");
  assert.equal(joined.currentVersion, "222222222222");
  assert.deepEqual(joined.counts, {
    changed: 1,
    unchanged: 1,
    missing: 1,
    total: 3,
  });

  const [alpha, beta, gamma] = joined.folders;
  assert.equal(alpha.status, "changed");
  assert.equal(alpha.comparisonReason, "matched");
  assert.equal(alpha.changesUrl, COMPARE_URL);
  assert.equal(alpha.previousVersion, "111111111111");
  assert.equal(alpha.currentVersion, "222222222222");
  assert.deepEqual(alpha.counts, {
    added: 1,
    removed: 0,
    byteChanged: 1,
    executableOnly: 0,
    executableChanged: 0,
    total: 2,
  });
  assert.match(alpha.summary, /1 added/);
  assert.match(alpha.summary, /1 byte-changed/);

  assert.equal(beta.status, "unchanged");
  assert.equal(beta.comparisonReason, "matched");
  assert.equal(beta.changesUrl, COMPARE_URL);
  assert.equal(beta.counts.total, 0);
  assert.equal(beta.summary, "No file changes in cached comparison.");

  assert.equal(gamma.status, "missing");
  assert.equal(gamma.comparisonReason, "missing");
  assert.equal(gamma.changesUrl, COMPARE_URL);
  assert.equal(gamma.counts, null);
  assert.equal(gamma.changes, null);
  assert.match(gamma.summary, /missing/i);
  assert.doesNotMatch(gamma.summary, /No file changes/i);
});

test("keeps original per-folder version labels and comparison links verbatim", () => {
  const customUrl = `${COMPARE_URL}?folder=alpha`;
  const notice = makeGroupedNotice({
    folders: [
      {
        name: "alpha-skill",
        folder: "skills/alpha",
        previousVersion: "v1.0.0-alpha",
        currentVersion: "v1.1.0-alpha",
        changesUrl: customUrl,
      },
    ],
  });
  const comparisons = [makeComplete(REPO, "skills/alpha", COMMIT_A, COMMIT_B)];

  const [joined] = joinGroupedNoticesWithComparisons([notice], comparisons);
  const [row] = joined.folders;
  assert.equal(row.previousVersion, "v1.0.0-alpha");
  assert.equal(row.currentVersion, "v1.1.0-alpha");
  assert.equal(row.changesUrl, customUrl);
  assert.equal(joined.changesUrl, COMPARE_URL);
  assert.equal(joined.previousVersion, "111111111111");
  assert.equal(joined.currentVersion, "222222222222");
});

test("absent, incomplete, and reversed evidence never imply unchanged files", () => {
  const notice = makeGroupedNotice({
    folders: [
      { name: "absent-skill", folder: "skills/absent" },
      { name: "incomplete-skill", folder: "skills/incomplete" },
      { name: "reversed-skill", folder: "skills/reversed" },
    ],
  });
  const comparisons = [
    makeIncomplete(REPO, "skills/incomplete", COMMIT_A, COMMIT_B, [
      { repository: REPO, folder: "skills/incomplete", commit: COMMIT_B },
    ]),
    // Reversed commit order (B -> A instead of A -> B), even with empty diff.
    makeComplete(REPO, "skills/reversed", COMMIT_B, COMMIT_A),
  ];

  const [joined] = joinGroupedNoticesWithComparisons([notice], comparisons);
  assert.equal(joined.status, "missing");
  assert.deepEqual(joined.counts, {
    changed: 0,
    unchanged: 0,
    missing: 3,
    total: 3,
  });

  const [absent, incomplete, reversed] = joined.folders;
  assert.equal(absent.status, "missing");
  assert.equal(absent.comparisonReason, "missing");
  assert.equal(absent.counts, null);
  assert.equal(absent.changes, null);

  assert.equal(incomplete.status, "missing");
  assert.equal(incomplete.comparisonReason, "incomplete");
  assert.equal(incomplete.counts, null);
  assert.equal(incomplete.changes, null);
  assert.match(incomplete.summary, /incomplete/i);

  assert.equal(reversed.status, "missing");
  assert.equal(reversed.comparisonReason, "reversed");
  assert.equal(reversed.counts, null);
  assert.equal(reversed.changes, null);
  assert.match(reversed.summary, /reversed/i);
});

test("treats a mode-only change as changed, not unchanged", () => {
  const notice = makeGroupedNotice({
    folders: [{ name: "script-skill", folder: "skills/script" }],
  });
  const comparisons = [
    makeComplete(REPO, "skills/script", COMMIT_A, COMMIT_B, {
      executableOnly: ["scripts/run.sh"],
    }),
  ];

  const [joined] = joinGroupedNoticesWithComparisons([notice], comparisons);
  assert.equal(joined.status, "changed");
  const [row] = joined.folders;
  assert.equal(row.status, "changed");
  assert.equal(row.comparisonReason, "matched");
  assert.deepEqual(row.counts, {
    added: 0,
    removed: 0,
    byteChanged: 0,
    executableOnly: 1,
    executableChanged: 0,
    total: 1,
  });
  assert.deepEqual(row.changes.executableOnly, ["scripts/run.sh"]);
  assert.match(row.summary, /1 mode-only changed/);
});

test("counts a byte-and-mode changed file once in totals and summaries", () => {
  const notice = makeGroupedNotice({
    folders: [{ name: "script-skill", folder: "skills/script" }],
  });
  // compareCachedSkillFolderRevisions reports this path in both lists when
  // the file bytes and executable bit both change.
  const comparisons = [
    makeComplete(REPO, "skills/script", COMMIT_A, COMMIT_B, {
      byteChanged: ["scripts/run.sh"],
      executableChanged: ["scripts/run.sh"],
    }),
  ];

  const [joined] = joinGroupedNoticesWithComparisons([notice], comparisons);
  const [row] = joined.folders;
  assert.equal(joined.status, "changed");
  assert.deepEqual(row.counts, {
    added: 0,
    removed: 0,
    byteChanged: 1,
    executableOnly: 0,
    executableChanged: 1,
    total: 1,
  });
  assert.equal(row.summary, "1 byte-and-mode changed");
});

test("keeps byte-only and byte-and-mode paths distinct in the summary", () => {
  const notice = makeGroupedNotice({
    folders: [{ name: "script-skill", folder: "skills/script" }],
  });
  const comparisons = [
    makeComplete(REPO, "skills/script", COMMIT_A, COMMIT_B, {
      byteChanged: ["README.md", "scripts/run.sh"],
      executableChanged: ["scripts/run.sh"],
    }),
  ];

  const [joined] = joinGroupedNoticesWithComparisons([notice], comparisons);
  const [row] = joined.folders;
  assert.equal(row.counts.total, 2);
  assert.equal(row.summary, "1 byte-changed, 1 byte-and-mode changed");
});

test("does not match an unrelated repository with identical commits and folder", () => {
  const notice = makeGroupedNotice({
    folders: [{ name: "alpha-skill", folder: "skills/alpha" }],
  });
  const comparisons = [
    makeComplete(OTHER_REPO, "skills/alpha", COMMIT_A, COMMIT_B, {
      byteChanged: ["SKILL.md"],
    }),
  ];

  const [joined] = joinGroupedNoticesWithComparisons([notice], comparisons);
  assert.equal(joined.status, "missing");
  assert.equal(joined.folders[0].status, "missing");
  assert.equal(joined.folders[0].comparisonReason, "missing");
  assert.equal(joined.folders[0].counts, null);
  assert.equal(joined.folders[0].changes, null);
});

test("completing one missing comparison leaves other rows intact", () => {
  const notice = makeGroupedNotice();
  const initialComparisons = [
    makeComplete(REPO, "skills/alpha", COMMIT_A, COMMIT_B, {
      added: ["references/a.md"],
    }),
    makeComplete(REPO, "skills/beta", COMMIT_A, COMMIT_B),
  ];
  const before = joinGroupedNoticesWithComparisons(
    [notice],
    initialComparisons,
  );

  const completedComparisons = [
    ...initialComparisons,
    makeComplete(REPO, "skills/gamma", COMMIT_A, COMMIT_B, {
      executableOnly: ["bin/tool.sh"],
    }),
  ];
  const after = joinGroupedNoticesWithComparisons(
    [notice],
    completedComparisons,
  );

  assert.deepEqual(after[0].folders[0], before[0].folders[0]);
  assert.deepEqual(after[0].folders[1], before[0].folders[1]);
  assert.equal(before[0].folders[2].status, "missing");
  assert.equal(after[0].folders[2].status, "changed");
  assert.deepEqual(after[0].folders[2].changes.executableOnly, ["bin/tool.sh"]);
  assert.equal(after[0].status, "partial");
  assert.deepEqual(after[0].counts, {
    changed: 2,
    unchanged: 1,
    missing: 0,
    total: 3,
  });
});

test("folds GitHub repository spelling but keeps folder paths case-sensitive", () => {
  const notice = makeGroupedNotice({
    folders: [
      { name: "lower-skill", folder: "skills/alpha" },
      { name: "upper-skill", folder: "skills/Alpha" },
    ],
  });
  const comparisons = [
    makeComplete(
      "Example-Org/Sample-Skills",
      "skills/alpha",
      COMMIT_A,
      COMMIT_B,
      {
        removed: ["old.txt"],
      },
    ),
  ];

  const [joined] = joinGroupedNoticesWithComparisons([notice], comparisons);
  assert.equal(joined.folders[0].status, "changed");
  assert.equal(joined.folders[1].status, "missing");
  assert.equal(joined.folders[1].comparisonReason, "missing");
});

test("marks conflicting duplicate comparisons as missing/ambiguous", () => {
  const notice = makeGroupedNotice({
    folders: [{ name: "alpha-skill", folder: "skills/alpha" }],
  });
  const comparisons = [
    makeComplete(REPO, "skills/alpha", COMMIT_A, COMMIT_B, {
      byteChanged: ["SKILL.md"],
    }),
    makeComplete(REPO, "skills/alpha", COMMIT_A, COMMIT_B),
  ];

  const [joined] = joinGroupedNoticesWithComparisons([notice], comparisons);
  const [row] = joined.folders;
  assert.equal(row.status, "missing");
  assert.equal(row.comparisonReason, "ambiguous");
  assert.equal(row.counts, null);
  assert.equal(row.changes, null);
  assert.match(row.summary, /Conflicting/i);
});

test("marks complete and incomplete duplicates as ambiguous in either order", () => {
  const notice = makeGroupedNotice({
    folders: [{ name: "alpha-skill", folder: "skills/alpha" }],
  });
  const complete = makeComplete(REPO, "skills/alpha", COMMIT_A, COMMIT_B);
  const incomplete = makeIncomplete(REPO, "skills/alpha", COMMIT_A, COMMIT_B, [
    { repository: REPO, folder: "skills/alpha", commit: COMMIT_B },
  ]);

  for (const comparisons of [
    [complete, incomplete],
    [incomplete, complete],
  ]) {
    const [joined] = joinGroupedNoticesWithComparisons([notice], comparisons);
    const [row] = joined.folders;
    assert.equal(joined.status, "missing");
    assert.deepEqual(joined.counts, {
      changed: 0,
      unchanged: 0,
      missing: 1,
      total: 1,
    });
    assert.equal(row.status, "missing");
    assert.equal(row.comparisonReason, "ambiguous");
    assert.equal(row.counts, null);
    assert.equal(row.changes, null);
    assert.match(row.summary, /Conflicting/i);
  }
});

test("ignores cross-folder and malformed comparisons without mutating inputs", () => {
  const notice = makeGroupedNotice({
    folders: [{ name: "alpha-skill", folder: "skills/alpha" }],
  });
  const addedList = ["z.md", "a.md", "a.md"];
  const comparisons = [
    // Cross-folder mismatch inside one comparison record.
    {
      complete: true,
      identities: {
        from: { repository: REPO, folder: "skills/alpha", commit: COMMIT_A },
        to: { repository: REPO, folder: "skills/beta", commit: COMMIT_B },
      },
      added: ["bad.md"],
      removed: [],
      byteChanged: [],
      executableOnly: [],
      executableChanged: [],
    },
    // Short commit must never match.
    makeComplete(REPO, "skills/alpha", COMMIT_A.slice(0, 12), COMMIT_B),
    // Valid match with unsorted duplicate paths.
    makeComplete(REPO, "skills/alpha", COMMIT_A, COMMIT_B, {
      added: addedList,
    }),
  ];

  const [joined] = joinGroupedNoticesWithComparisons([notice], comparisons);
  assert.deepEqual(addedList, ["z.md", "a.md", "a.md"]);
  assert.deepEqual(joined.folders[0].changes.added, ["a.md", "z.md"]);
  assert.equal(Object.isFrozen(joined), true);
  assert.equal(Object.isFrozen(joined.folders), true);
  assert.equal(Object.isFrozen(joined.folders[0]), true);
  assert.equal(Object.isFrozen(joined.folders[0].changes.added), true);
});

test("rejects malformed notice inputs with TypeError", () => {
  assert.throws(
    () =>
      joinGroupedNoticesWithComparisons(
        [makeGroupedNotice({ previousCommit: "111111111111" })],
        [],
      ),
    TypeError,
  );
  assert.throws(
    () =>
      joinGroupedNoticesWithComparisons(
        [makeGroupedNotice({ repository: "https://evil.example/a/b" })],
        [],
      ),
    TypeError,
  );
  assert.throws(
    () =>
      joinGroupedNoticesWithComparisons(
        [
          makeGroupedNotice({
            folders: [{ name: "bad", folder: "../escape" }],
          }),
        ],
        [],
      ),
    TypeError,
  );
});
