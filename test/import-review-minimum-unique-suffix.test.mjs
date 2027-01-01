import assert from "node:assert/strict";
import test from "node:test";
import { projectImportRows } from "../packages/core/src/import-preview.ts";
import {
  ROOT_BOUNDARY_MARKER,
  buildImportReviewMinimumUniqueSuffixes,
  importReviewMinimumUniqueSuffixSection,
  importReviewMinimumUniqueSuffixView,
  locateMinimumUniqueSuffixesFromBelt,
  locateMinimumUniqueSuffixesFromRows,
} from "../packages/picker/src/import-review-minimum-unique-suffix.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "89abcdef0123456789abcdef0123456789abcdef";
const COMMIT_C = "fedcba9876543210fedcba9876543210fedcba98";
const FP_1 =
  "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const FP_2 =
  "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const FP_3 =
  "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";

function makeSkill(name, repo, path, commit = COMMIT_A) {
  return { kind: "skill", name, repo, path, commit };
}

function makeToolServer(server, toolNames) {
  const fps = [FP_1, FP_2, FP_3];
  return {
    kind: "tool",
    server,
    package: `npm:@example/${server}@1.0.0`,
    tools: toolNames.map((name, i) => ({
      name,
      fingerprint: fps[i % fps.length],
    })),
  };
}

function makeBelt(items, name = "mono-review", version = "1.0.0") {
  return {
    format_version: 1,
    name,
    version,
    items,
  };
}

function makePreview(belt) {
  return {
    status: "preview",
    belt,
    text: JSON.stringify(belt),
    description: null,
    rows: projectImportRows(belt),
  };
}

function collectText(node) {
  if (typeof node === "string") return node;
  if (!node || !Array.isArray(node.children)) return "";
  return node.children.map(collectText).join(" ");
}

test("nested namesakes compute shortest distinguishing trailing whole-segment suffixes", () => {
  const belt = makeBelt([
    makeSkill("check-a", "github.com/org/mono", "packages/a/skills/check"),
    makeSkill("check-b", "github.com/org/mono", "packages/b/skills/check"),
    makeSkill(
      "check-a-sub",
      "github.com/org/mono",
      "packages/a/sub/skills/check",
    ),
    makeSkill("unique", "github.com/org/mono", "packages/other/unique-tool"),
  ]);

  const preview = makePreview(belt);
  const summary = buildImportReviewMinimumUniqueSuffixes(preview);
  assert.ok(summary !== null);
  assert.equal(summary.approval, "none");
  assert.equal(summary.skillCount, 4);
  assert.equal(summary.repositoryCount, 1);

  assert.deepEqual(
    summary.skills.map((s) => ({
      name: s.name,
      suffix: s.suffix,
      locator: s.locator,
      rootBounded: s.rootBounded,
      fullPath: s.fullPath,
    })),
    [
      {
        name: "check-a",
        suffix: "a/skills/check",
        locator: "a/skills/check",
        rootBounded: false,
        fullPath: "packages/a/skills/check",
      },
      {
        name: "check-b",
        suffix: "b/skills/check",
        locator: "b/skills/check",
        rootBounded: false,
        fullPath: "packages/b/skills/check",
      },
      {
        name: "check-a-sub",
        suffix: "sub/skills/check",
        locator: "sub/skills/check",
        rootBounded: false,
        fullPath: "packages/a/sub/skills/check",
      },
      {
        name: "unique",
        suffix: "unique-tool",
        locator: "unique-tool",
        rootBounded: false,
        fullPath: "packages/other/unique-tool",
      },
    ],
  );
});

test("whole-segment comparison never matches partial segment names", () => {
  const belt = makeBelt([
    makeSkill("check", "github.com/org/mono", "packages/check"),
    makeSkill("my-check", "github.com/org/mono", "packages/my-check"),
  ]);

  const skills = locateMinimumUniqueSuffixesFromBelt(belt);
  assert.equal(skills[0].suffix, "check");
  assert.equal(skills[0].rootBounded, false);
  assert.equal(skills[1].suffix, "my-check");
  assert.equal(skills[1].rootBounded, false);
});

test("path that is itself a suffix marks the repository root boundary explicitly", () => {
  const belt = makeBelt([
    makeSkill("root-skill", "github.com/org/mono", "skills/lint"),
    makeSkill(
      "nested-skill",
      "github.com/org/mono",
      "packages/app/skills/lint",
    ),
    makeSkill("top-single", "github.com/org/mono", "format"),
    makeSkill("nested-single", "github.com/org/mono", "tools/format"),
    makeSkill("repo-root", "github.com/org/mono", "."),
  ]);

  const skills = locateMinimumUniqueSuffixesFromBelt(belt);

  assert.equal(skills[0].suffix, "skills/lint");
  assert.equal(skills[0].locator, `${ROOT_BOUNDARY_MARKER}skills/lint`);
  assert.equal(skills[0].rootBounded, true);
  assert.equal(skills[0].isSuffixOfAnotherPath, true);
  assert.equal(skills[0].isRepoRoot, false);
  assert.equal(skills[0].fullPath, "skills/lint");

  assert.equal(skills[1].suffix, "app/skills/lint");
  assert.equal(skills[1].locator, "app/skills/lint");
  assert.equal(skills[1].rootBounded, false);
  assert.equal(skills[1].isSuffixOfAnotherPath, false);

  assert.equal(skills[2].suffix, "format");
  assert.equal(skills[2].locator, `${ROOT_BOUNDARY_MARKER}format`);
  assert.equal(skills[2].rootBounded, true);
  assert.equal(skills[2].isSuffixOfAnotherPath, true);

  assert.equal(skills[3].suffix, "tools/format");
  assert.equal(skills[3].locator, "tools/format");
  assert.equal(skills[3].rootBounded, false);

  assert.equal(skills[4].suffix, ".");
  assert.equal(skills[4].locator, ROOT_BOUNDARY_MARKER);
  assert.equal(skills[4].rootBounded, true);
  assert.equal(skills[4].isRepoRoot, true);
  assert.deepEqual(skills[4].fullSegments, []);
});

test("case-sensitive folders remain distinct within the same repository", () => {
  const belt = makeBelt([
    makeSkill("docs-upper", "github.com/org/mono", "apps/Docs/check"),
    makeSkill("docs-lower", "github.com/org/mono", "apps/docs/check"),
  ]);

  const skills = locateMinimumUniqueSuffixesFromBelt(belt);
  assert.equal(skills[0].suffix, "Docs/check");
  assert.equal(skills[0].locator, "Docs/check");
  assert.equal(skills[1].suffix, "docs/check");
  assert.equal(skills[1].locator, "docs/check");
  assert.notEqual(skills[0].suffix, skills[1].suffix);
});

test("different repositories calculate suffixes independently", () => {
  const belt = makeBelt([
    makeSkill("alpha-check", "github.com/org-a/repo", "packages/app/check"),
    makeSkill("beta-check", "github.com/org-b/repo", "packages/app/check"),
  ]);

  const summary = buildImportReviewMinimumUniqueSuffixes(makePreview(belt));
  assert.ok(summary !== null);
  assert.equal(summary.repositoryCount, 2);
  assert.equal(summary.skills[0].suffix, "check");
  assert.equal(summary.skills[0].rootBounded, false);
  assert.equal(summary.skills[0].pathOccurrenceCount, 1);
  assert.equal(summary.skills[1].suffix, "check");
  assert.equal(summary.skills[1].rootBounded, false);
  assert.equal(summary.skills[1].pathOccurrenceCount, 1);
});

test("identical paths at different commits retain full revision details and occurrence positions", () => {
  const belt = makeBelt([
    makeSkill("check-old", "github.com/org/mono", "packages/a/check", COMMIT_A),
    makeSkill("check-new", "github.com/org/mono", "packages/a/check", COMMIT_B),
    makeSkill("check-b", "github.com/org/mono", "packages/b/check", COMMIT_C),
  ]);

  const skills = locateMinimumUniqueSuffixesFromBelt(belt);
  assert.equal(skills[0].suffix, "a/check");
  assert.equal(skills[0].commit, COMMIT_A);
  assert.equal(skills[0].fullPath, "packages/a/check");
  assert.equal(skills[0].hasMultipleCommits, true);
  assert.equal(skills[0].distinctCommitCount, 2);
  assert.equal(skills[0].pathOccurrencePosition, 1);
  assert.equal(skills[0].pathOccurrenceCount, 2);
  assert.equal(skills[0].identicalRowOccurrenceCount, 1);

  assert.equal(skills[1].suffix, "a/check");
  assert.equal(skills[1].commit, COMMIT_B);
  assert.equal(skills[1].fullPath, "packages/a/check");
  assert.equal(skills[1].hasMultipleCommits, true);
  assert.equal(skills[1].distinctCommitCount, 2);
  assert.equal(skills[1].pathOccurrencePosition, 2);
  assert.equal(skills[1].pathOccurrenceCount, 2);
  assert.equal(skills[1].identicalRowOccurrenceCount, 1);

  assert.equal(skills[2].suffix, "b/check");
  assert.equal(skills[2].commit, COMMIT_C);
  assert.equal(skills[2].hasMultipleCommits, false);
  assert.equal(skills[2].pathOccurrenceCount, 1);
});

test("repeated identical rows and interleaved multi-tool server retain exact row and occurrence positions", () => {
  const belt = makeBelt([
    makeSkill("check", "github.com/org/mono", "packages/a/check", COMMIT_A),
    makeToolServer("mono-tools", ["lint", "format", "verify"]),
    makeSkill("check", "github.com/org/mono", "packages/a/check", COMMIT_A),
    makeSkill("check", "github.com/org/mono", "packages/b/check", COMMIT_B),
  ]);

  const preview = makePreview(belt);
  const summary = buildImportReviewMinimumUniqueSuffixes(preview);
  assert.ok(summary !== null);
  assert.equal(summary.totalRows, 6);
  assert.equal(summary.skillCount, 3);

  assert.deepEqual(
    summary.skills.map((s) => ({
      rowIndex: s.rowIndex,
      rowPosition: s.rowPosition,
      suffix: s.suffix,
      pathOccurrencePosition: s.pathOccurrencePosition,
      pathOccurrenceCount: s.pathOccurrenceCount,
      identicalRowOccurrencePosition: s.identicalRowOccurrencePosition,
      identicalRowOccurrenceCount: s.identicalRowOccurrenceCount,
      hasMultipleCommits: s.hasMultipleCommits,
    })),
    [
      {
        rowIndex: 0,
        rowPosition: 1,
        suffix: "a/check",
        pathOccurrencePosition: 1,
        pathOccurrenceCount: 2,
        identicalRowOccurrencePosition: 1,
        identicalRowOccurrenceCount: 2,
        hasMultipleCommits: false,
      },
      {
        rowIndex: 4,
        rowPosition: 5,
        suffix: "a/check",
        pathOccurrencePosition: 2,
        pathOccurrenceCount: 2,
        identicalRowOccurrencePosition: 2,
        identicalRowOccurrenceCount: 2,
        hasMultipleCommits: false,
      },
      {
        rowIndex: 5,
        rowPosition: 6,
        suffix: "b/check",
        pathOccurrencePosition: 1,
        pathOccurrenceCount: 1,
        identicalRowOccurrencePosition: 1,
        identicalRowOccurrenceCount: 1,
        hasMultipleCommits: false,
      },
    ],
  );
});

test("review section and view keep full paths, full commits, root marker, and never alter input or call fetch", () => {
  const belt = makeBelt([
    makeSkill("root-lint", "github.com/org/mono", "skills/lint", COMMIT_A),
    makeSkill(
      "app-lint",
      "github.com/org/mono",
      "packages/app/skills/lint",
      COMMIT_B,
    ),
    makeSkill(
      "app-lint-dup",
      "github.com/org/mono",
      "packages/app/skills/lint",
      COMMIT_C,
    ),
  ]);
  const preview = makePreview(belt);
  const beforeSnapshot = structuredClone(preview);

  const originalFetch = globalThis.fetch;
  let fetchCalled = false;
  globalThis.fetch = async () => {
    fetchCalled = true;
    throw new Error("fetch must never be called");
  };

  try {
    const section = importReviewMinimumUniqueSuffixSection(preview);
    assert.ok(section !== null);
    const sectionText = collectText(section);

    assert.ok(sectionText.includes("/skills/lint"));
    assert.ok(sectionText.includes("root-bounded suffix"));
    assert.ok(sectionText.includes("app/skills/lint"));
    assert.ok(sectionText.includes("packages/app/skills/lint"));
    assert.ok(sectionText.includes(COMMIT_A));
    assert.ok(sectionText.includes(COMMIT_B));
    assert.ok(sectionText.includes(COMMIT_C));
    assert.ok(sectionText.includes("2 commits for this path"));

    const view = importReviewMinimumUniqueSuffixView(preview);
    assert.ok(view.body.length >= 3);
    assert.deepEqual(preview, beforeSnapshot);
    assert.equal(fetchCalled, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("invalid and failed results return null from builder and section", () => {
  const invalid = {
    status: "invalid",
    problems: [
      {
        line: 1,
        field: "items[0].path",
        message: "bad path",
        fix: "Use a relative skill folder.",
      },
    ],
  };
  const failed = {
    status: "failed",
    reason: "not-found",
    message: "missing",
  };

  assert.equal(buildImportReviewMinimumUniqueSuffixes(invalid), null);
  assert.equal(buildImportReviewMinimumUniqueSuffixes(failed), null);
  assert.equal(importReviewMinimumUniqueSuffixSection(invalid), null);
  assert.equal(importReviewMinimumUniqueSuffixSection(failed), null);

  const invalidView = importReviewMinimumUniqueSuffixView(invalid);
  assert.ok(invalidView.title.length > 0);
});

test("tampered preview rows mismatching projectImportRows are rejected", () => {
  const belt = makeBelt([
    makeSkill("check", "github.com/org/mono", "packages/a/check", COMMIT_A),
  ]);
  const preview = makePreview(belt);
  const tampered = {
    ...preview,
    rows: [
      {
        ...preview.rows[0],
        path: "packages/other/check",
      },
    ],
  };

  assert.throws(
    () => buildImportReviewMinimumUniqueSuffixes(tampered),
    TypeError,
  );
});

test("tool-only belt returns empty skill list cleanly", () => {
  const belt = makeBelt([makeToolServer("mono-tools", ["lint", "format"])]);
  const preview = makePreview(belt);
  const summary = buildImportReviewMinimumUniqueSuffixes(preview);
  assert.ok(summary !== null);
  assert.equal(summary.skillCount, 0);
  assert.equal(summary.totalRows, 2);
  assert.equal(summary.repositoryCount, 0);
  assert.deepEqual(locateMinimumUniqueSuffixesFromRows(preview.rows), []);

  const section = importReviewMinimumUniqueSuffixSection(preview);
  assert.ok(section !== null);
  assert.ok(collectText(section).includes("No skill items listed"));
});
