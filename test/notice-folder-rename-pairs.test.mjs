import test from "node:test";
import assert from "node:assert/strict";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { buildNoticeFolderChangeEvidence } from "../packages/picker/src/notice-folder-change-evidence.ts";
import {
  noticeFolderRenamePairsView,
  pairNoticeFolderRenames,
} from "../packages/picker/src/notice-folder-rename-pairs.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const repository = "github.com/example-org/sample-skills";
const folder = "skills/nested/helper";
const oldCommit = "a".repeat(40);
const newCommit = "b".repeat(40);
const decision = {
  outcome: "soft-warning",
  reason: "An approved item changed",
  requiresHumanApproval: false,
};

function noticeFor(targetFolder = folder) {
  return createUpdateNotice(decision, {
    kind: "skill",
    name: "helper",
    repository,
    previousCommit: oldCommit,
    currentCommit: newCommit,
    folder: targetFolder,
  });
}

async function evidenceFor(diff, targetFolder = folder) {
  const notice = noticeFor(targetFolder);
  return buildNoticeFolderChangeEvidence({
    notice,
    repository,
    folder: targetFolder,
    cacheRoot: "/synthetic/cache",
    compareRevisions: async ({ from, to }) => ({
      complete: true,
      identities: { from, to },
      ...diff,
    }),
  });
}

function bytes(text) {
  return new TextEncoder().encode(text);
}

test("pairs a unique nested path move and retains versions, warning, link, and separate mode changes", async (t) => {
  const evidence = await evidenceFor({
    added: ["docs/guides/renamed.md", "bin/tool.sh"],
    removed: ["guides/old.md"],
    byteChanged: [],
    executableOnly: ["bin/tool.sh"],
    executableChanged: [],
  });
  const result = pairNoticeFolderRenames({
    evidence,
    previousFiles: new Map([["guides/old.md", bytes("guide bytes")]]),
    currentFiles: new Map([
      ["docs/guides/renamed.md", bytes("guide bytes")],
      ["bin/tool.sh", bytes("script")],
    ]),
  });

  assert.deepEqual(result.possibleMoves, [
    { from: "guides/old.md", to: "docs/guides/renamed.md" },
  ]);
  assert.deepEqual(result.added, ["bin/tool.sh"]);
  assert.deepEqual(result.removed, []);
  assert.deepEqual(result.modeOnly, ["bin/tool.sh"]);
  assert.equal(result.previousVersion, oldCommit);
  assert.equal(result.currentVersion, newCommit);
  assert.equal(result.warningText, evidence.warningText);
  assert.equal(result.changesUrl, evidence.changesUrl);
  assert.equal(
    result.summaryText,
    `Cached folder comparison for ${folder} (${oldCommit} to ${newCommit}): 1 added, 1 mode-only. File contents are not shown.`,
  );

  const html = renderNodes([noticeFolderRenamePairsView(result)]);
  assert.match(html, /Possible moves/);
  assert.match(html, /may have moved to/);
  assert.ok(html.includes(evidence.changesUrl));
  assert.ok(html.includes(evidence.warningText));
});

test("leaves identical candidate copies as additions and removals", async (t) => {
  const evidence = await evidenceFor({
    added: ["new/one.md", "new/two.md"],
    removed: ["old/source.md"],
    byteChanged: [],
    executableOnly: [],
    executableChanged: [],
  });
  const identical = bytes("same cached content");
  const result = pairNoticeFolderRenames({
    evidence,
    previousFiles: new Map([["old/source.md", identical]]),
    currentFiles: new Map([
      ["new/one.md", identical],
      ["new/two.md", identical],
    ]),
  });
  assert.deepEqual(result.possibleMoves, []);
  assert.deepEqual(result.added, ["new/one.md", "new/two.md"]);
  assert.deepEqual(result.removed, ["old/source.md"]);
});

test("unchanged identical files make candidate bytes ambiguous", async () => {
  const evidence = await evidenceFor({
    added: ["c.md"],
    removed: ["a.md"],
    byteChanged: [],
    executableOnly: [],
    executableChanged: [],
  });
  const same = bytes("same");
  const result = pairNoticeFolderRenames({
    evidence,
    previousFiles: new Map([
      ["a.md", same],
      ["b.md", same],
    ]),
    currentFiles: new Map([
      ["b.md", same],
      ["c.md", same],
    ]),
  });
  assert.deepEqual(result.possibleMoves, []);
  assert.deepEqual(result.added, ["c.md"]);
  assert.deepEqual(result.removed, ["a.md"]);
});

test("does not pair an edited replacement or paths without supplied cache bytes", async (t) => {
  const evidence = await evidenceFor({
    added: ["replacement.md", "uncached-new.md"],
    removed: ["original.md", "uncached-old.md"],
    byteChanged: [],
    executableOnly: [],
    executableChanged: [],
  });
  const result = pairNoticeFolderRenames({
    evidence,
    previousFiles: new Map([["original.md", bytes("before")]]),
    currentFiles: new Map([["replacement.md", bytes("after")]]),
  });
  assert.deepEqual(result.possibleMoves, []);
  assert.deepEqual(result.added, ["replacement.md", "uncached-new.md"]);
  assert.deepEqual(result.removed, ["original.md", "uncached-old.md"]);
});

test("missing candidate bytes cannot make an ambiguous duplicate look unique", async () => {
  const evidence = await evidenceFor({
    added: ["new.md"],
    removed: ["old1.md", "old2.md"],
    byteChanged: [],
    executableOnly: [],
    executableChanged: [],
  });
  const same = bytes("same");
  const result = pairNoticeFolderRenames({
    evidence,
    previousFiles: new Map([["old1.md", same]]),
    currentFiles: new Map([["new.md", same]]),
  });
  assert.deepEqual(result.possibleMoves, []);
  assert.deepEqual(result.added, ["new.md"]);
  assert.deepEqual(result.removed, ["old1.md", "old2.md"]);
});

test("unavailable cached comparison yields no move suggestions", async (t) => {
  const notice = noticeFor();
  const evidence = await buildNoticeFolderChangeEvidence({
    notice,
    repository,
    folder,
    cacheRoot: "/synthetic/cache",
    compareRevisions: async ({ from, to }) => ({
      complete: false,
      identities: { from, to },
      missing: [to],
    }),
  });
  const result = pairNoticeFolderRenames({
    evidence,
    previousFiles: new Map([["old.md", bytes("same")]]),
    currentFiles: new Map([["new.md", bytes("same")]]),
  });
  assert.equal(result.status, "unavailable");
  assert.deepEqual(result.possibleMoves, []);
  assert.equal(result.changesUrl, notice.changesUrl);
  assert.equal(result.previousVersion, oldCommit);
  assert.equal(result.currentVersion, newCommit);
});

test("same commits in unrelated folders remain isolated by exact folder identity", async (t) => {
  const alpha = await evidenceFor(
    {
      added: ["new.md"],
      removed: ["old.md"],
      byteChanged: [],
      executableOnly: [],
      executableChanged: [],
    },
    "skills/alpha/helper",
  );
  const beta = await evidenceFor(
    {
      added: [],
      removed: [],
      byteChanged: [],
      executableOnly: [],
      executableChanged: [],
    },
    "skills/beta/helper",
  );
  const alphaResult = pairNoticeFolderRenames({
    evidence: alpha,
    previousFiles: new Map([["old.md", bytes("folder alpha")]]),
    currentFiles: new Map([["new.md", bytes("folder alpha")]]),
  });
  const betaResult = pairNoticeFolderRenames({
    evidence: beta,
    previousFiles: new Map([["old.md", bytes("folder alpha")]]),
    currentFiles: new Map([["new.md", bytes("folder alpha")]]),
  });
  assert.deepEqual(alphaResult.possibleMoves, [
    { from: "old.md", to: "new.md" },
  ]);
  assert.deepEqual(betaResult.possibleMoves, []);
});
