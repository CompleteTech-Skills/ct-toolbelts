import assert from "node:assert/strict";
import test from "node:test";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { compareImportReviewFolderMoves } from "../packages/picker/src/import-review-folder-moves.ts";

const repository = "github.com/example-org/skills";
const continuingPath = "skills/review";
const movedPreviousPath = "skills/review-helper-old";
const movedCurrentPath = "skills/review-helper";
const unchangedPath = "skills/unchanged";
const previousCommit = "1".repeat(40);
const currentCommit = "2".repeat(40);
const movedCommit = "3".repeat(40);
const unchangedCommit = "4".repeat(40);

function skill(path, name, commit) {
  return { kind: "skill", name, repo: repository, path, commit };
}

async function preview(items) {
  const belt = { format_version: 1, name: "review", version: "1.0.0", items };
  const result = await previewImport(
    { kind: "file", path: "review.json" },
    {
      async openFile() {
        return {
          isFile: true,
          chunks: (async function* () {
            yield new TextEncoder().encode(JSON.stringify(belt));
          })(),
        };
      },
      async fetch() {
        throw new Error("Unexpected download");
      },
    },
  );
  assert.equal(result.status, "preview");
  return result;
}

function approvalFacts({ path, commit, approvedCommit, isNewItem }) {
  const itemId = `skill:${repository}:${path}`;
  return {
    operation: "load",
    scope: "skill",
    scopeId: itemId,
    setting: "one-time-plus-updates",
    itemId,
    currentVersion: commit,
    isNewItem,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "skill",
      scopeId: itemId,
      setting: "one-time-plus-updates",
      operations: ["download", "load"],
      itemId,
      approvedVersion: approvedCommit,
    },
  };
}

test("an in-place repin keeps its notice separate from a similarly named folder move", async () => {
  const continuing = (commit) => skill(continuingPath, "review", commit);
  const moving = (path) => skill(path, "review-helper", movedCommit);
  const unchanged = skill(unchangedPath, "unchanged", unchangedCommit);

  for (const reverse of [false, true]) {
    const previousItems = [
      continuing(previousCommit),
      moving(movedPreviousPath),
      unchanged,
    ];
    const currentItems = [
      continuing(currentCommit),
      moving(movedCurrentPath),
      unchanged,
    ];
    if (reverse) {
      previousItems.reverse();
      currentItems.reverse();
    }

    const previous = await preview(previousItems);
    const current = await preview(currentItems);
    const { comparison, possibleMoves } = compareImportReviewFolderMoves(
      previous,
      current,
    );

    assert.equal(comparison.status, "compared");
    assert.equal(comparison.changed.length, 1);
    assert.equal(comparison.changed[0].repo, repository);
    assert.equal(comparison.changed[0].path, continuingPath);
    assert.equal(comparison.changed[0].previousCommit, previousCommit);
    assert.equal(comparison.changed[0].currentCommit, currentCommit);
    assert.equal(comparison.unchangedCount, 1);
    assert.deepEqual(
      possibleMoves.map(
        ({ repo, name, commit, previousPath, currentPath }) => ({
          repo,
          name,
          commit,
          previousPath,
          currentPath,
        }),
      ),
      [
        {
          repo: repository,
          name: "review-helper",
          commit: movedCommit,
          previousPath: movedPreviousPath,
          currentPath: movedCurrentPath,
        },
      ],
    );

    const continuingFacts = approvalFacts({
      path: continuingPath,
      commit: currentCommit,
      approvedCommit: previousCommit,
      isNewItem: false,
    });
    const continuingDecision = decideApproval(continuingFacts);
    assert.equal(continuingDecision.outcome, "soft-warning");
    const changed = comparison.changed.find(
      (row) => row.repo === repository && row.path === continuingPath,
    );
    assert.ok(changed);
    const notice = createUpdateNotice(continuingDecision, {
      kind: "skill",
      name: changed.currentName,
      repository: changed.repo,
      previousCommit: changed.previousCommit,
      currentCommit: changed.currentCommit,
    });
    assert.equal(notice.previousVersion, previousCommit);
    assert.equal(notice.currentVersion, currentCommit);
    assert.equal(
      notice.changesUrl,
      `https://github.com/example-org/skills/compare/${previousCommit}...${currentCommit}`,
    );

    const movedFacts = approvalFacts({
      path: movedCurrentPath,
      commit: movedCommit,
      approvedCommit: movedCommit,
      isNewItem: true,
    });
    const movedDecision = decideApproval(movedFacts);
    assert.equal(movedDecision.outcome, "allowed");
    assert.equal(
      createUpdateNotice(movedDecision, {
        kind: "skill",
        name: "review-helper",
        repository,
        previousCommit: previousCommit,
        currentCommit: movedCommit,
      }),
      null,
    );
  }
});
