import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareCachedSkillFolderRevisions } from "../packages/core/src/folder-offline-revision-diff.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import {
  noticeFolderRenamePairsView,
  pairNoticeFolderRenames,
} from "../packages/picker/src/notice-folder-rename-pairs.ts";
import { buildNoticeSharedLinkFolderStatus } from "../packages/picker/src/notice-shared-link-folder-status.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const repository = "github.com/acme/shared-mode-skills";
const modeFlipFolder = "skills/mode-flip";
const unchangedFolder = "skills/unchanged";
const missingOldFolder = "skills/missing-old";

const softWarningTemplate = Object.freeze({
  outcome: "soft-warning",
  reason:
    "The approved item changed; updates remain covered with a soft warning.",
  requiresHumanApproval: false,
});

function compareGitNames(a, b) {
  const keyA = a.isDir ? `${a.name}/` : a.name;
  const keyB = b.isDir ? `${b.name}/` : b.name;
  return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
}

function gitObjectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function buildRepoCommit(folderFiles, message) {
  const trees = {};
  const writeTree = (items) => {
    const sorted = [...items].sort(compareGitNames);
    const body = Buffer.concat(
      sorted.flatMap(({ mode, name, id }) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = gitObjectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const root = new Map();
  for (const [folder, files] of folderFiles) {
    for (const file of files) {
      const segments = `${folder}/${file.path}`.split("/");
      let node = root;
      for (const segment of segments.slice(0, -1)) {
        if (!node.has(segment)) node.set(segment, new Map());
        node = node.get(segment);
      }
      const id = gitObjectId("blob", file.bytes);
      node.set(segments.at(-1), {
        mode: file.executable ? "100755" : "100644",
        id,
      });
    }
  }

  const encodeDir = (node) =>
    writeTree(
      [...node.entries()].map(([name, value]) =>
        value instanceof Map
          ? { mode: "40000", name, id: encodeDir(value), isDir: true }
          : { mode: value.mode, name, id: value.id, isDir: false },
      ),
    );

  const rootTreeId = encodeDir(root);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTreeId}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  const commit = gitObjectId("commit", commitBody);
  const git = { commit: commitBody.toString("base64"), trees };

  const snapshots = new Map();
  for (const [folder, files] of folderFiles) {
    snapshots.set(folder, {
      repository,
      folder,
      commit,
      complete: true,
      git,
      entries: files.map((file) => ({
        path: file.path,
        kind: "file",
        executable: file.executable,
        bytes: Buffer.from(file.bytes),
      })),
    });
  }
  return { commit, snapshots };
}

function makeFolderMap(helperExecutable) {
  const skillBytes = (name) =>
    Buffer.from(
      `---\nname: ${name}\ndescription: Synthetic fixture\n---\nInstructions only.\n`,
    );
  const helperBytes = Buffer.from(
    "#!/bin/sh\n# inert synthetic fixture text\n",
  );
  const noteBytes = Buffer.from("unchanged synthetic note\n");

  return new Map([
    [
      modeFlipFolder,
      [
        {
          path: "SKILL.md",
          bytes: skillBytes("mode-flip-skill"),
          executable: false,
        },
        {
          path: "bin/helper.sh",
          bytes: helperBytes,
          executable: helperExecutable,
        },
        { path: "data/note.txt", bytes: noteBytes, executable: false },
      ],
    ],
    [
      unchangedFolder,
      [
        {
          path: "SKILL.md",
          bytes: skillBytes("unchanged-skill"),
          executable: false,
        },
        { path: "data/note.txt", bytes: noteBytes, executable: false },
      ],
    ],
    [
      missingOldFolder,
      [
        {
          path: "SKILL.md",
          bytes: skillBytes("missing-old-skill"),
          executable: false,
        },
        { path: "data/note.txt", bytes: noteBytes, executable: false },
      ],
    ],
  ]);
}

function skillEntry(folder, name, previous, current) {
  const itemId = `${repository}/${folder}`;
  const decision = Object.freeze({ ...softWarningTemplate });
  return {
    row: {
      id: JSON.stringify(["skill", repository, folder]),
      kind: "skill",
      name,
      version: current,
      decision,
    },
    evidence: {
      identity: { kind: "skill", repo: repository, path: folder },
      facts: {
        operation: "load",
        scope: "belt",
        scopeId: "belt:shared-mode-links",
        setting: "one-time-plus-updates",
        itemId,
        currentVersion: current,
        isNewItem: false,
        scan: "passed",
        evidence: {
          valid: true,
          scope: "belt",
          scopeId: "belt:shared-mode-links",
          setting: "one-time-plus-updates",
          operations: ["load"],
          itemId,
          approvedVersion: previous,
        },
      },
      item: {
        kind: "skill",
        itemId,
        name,
        repository,
        currentCommit: current,
      },
    },
  };
}

function forbidNetwork(t) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error("Offline acceptance test must not retrieve files or links");
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
}

async function readCachedFileMap(cached) {
  const files = new Map();
  for (const rel of cached.files) {
    const content = await readFile(join(cached.path, ...rel.split("/")));
    files.set(rel, content);
  }
  return files;
}

function evidenceByFolder(status) {
  return new Map(
    status.folderEvidence.map(({ evidence }) => [evidence.folder, evidence]),
  );
}

test("shared link notices keep mode-only changes, unchanged siblings, and missing pins distinct", async (t) => {
  forbidNetwork(t);

  const temp = await mkdtemp(join(tmpdir(), "notice-shared-mode-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const cacheRoot = await realpath(temp);

  const oldRepo = buildRepoCommit(
    makeFolderMap(false),
    "initial synthetic multi-skill commit",
  );
  const newRepo = buildRepoCommit(
    makeFolderMap(true),
    "flip executable mode in mode-flip folder only",
  );
  const oldCommit = oldRepo.commit;
  const newCommit = newRepo.commit;
  assert.notEqual(oldCommit, newCommit);

  const forwardUrl = `https://${repository}/compare/${oldCommit}...${newCommit}`;
  const reverseUrl = `https://${repository}/compare/${newCommit}...${oldCommit}`;

  const cachePin = (repo, folder) => {
    const snapshot = repo.snapshots.get(folder);
    return cacheSkillFolder({
      repository,
      folder,
      commit: repo.commit,
      cacheRoot,
      readSnapshot: async () => snapshot,
    });
  };

  // Cache both pins for mode-flip and unchanged, but omit old pin for missing-old.
  const modeFlipOld = await cachePin(oldRepo, modeFlipFolder);
  const modeFlipNew = await cachePin(newRepo, modeFlipFolder);
  const unchangedOld = await cachePin(oldRepo, unchangedFolder);
  const unchangedNew = await cachePin(newRepo, unchangedFolder);
  const missingOldNew = await cachePin(newRepo, missingOldFolder);

  if (process.platform !== "win32") {
    const oldHelperInfo = await lstat(
      join(modeFlipOld.path, "bin", "helper.sh"),
    );
    const newHelperInfo = await lstat(
      join(modeFlipNew.path, "bin", "helper.sh"),
    );
    assert.equal(oldHelperInfo.mode & 0o777, 0o644);
    assert.equal(newHelperInfo.mode & 0o777, 0o755);
  }

  // Confirm identical bytes across both revisions of mode-flip.
  const modeFlipOldFiles = await readCachedFileMap(modeFlipOld);
  const modeFlipNewFiles = await readCachedFileMap(modeFlipNew);
  const unchangedOldFiles = await readCachedFileMap(unchangedOld);
  const unchangedNewFiles = await readCachedFileMap(unchangedNew);
  const missingOldNewFiles = await readCachedFileMap(missingOldNew);

  assert.deepEqual(
    modeFlipOldFiles.get("bin/helper.sh"),
    modeFlipNewFiles.get("bin/helper.sh"),
  );
  assert.deepEqual(
    modeFlipOldFiles.get("SKILL.md"),
    modeFlipNewFiles.get("SKILL.md"),
  );
  assert.deepEqual(
    modeFlipOldFiles.get("data/note.txt"),
    modeFlipNewFiles.get("data/note.txt"),
  );

  const snapshotApproval = (entries) =>
    entries.map((entry) => ({
      id: entry.row.id,
      decision: { ...entry.row.decision },
      approvedVersion: entry.evidence.facts.evidence.approvedVersion,
      currentVersion: entry.evidence.facts.currentVersion,
    }));

  await t.test(
    "forward direction keeps mode-only evidence off rename/edit lists and unknown distinct from unchanged",
    async () => {
      const entries = [
        skillEntry(modeFlipFolder, "mode-flip-skill", oldCommit, newCommit),
        skillEntry(unchangedFolder, "unchanged-skill", oldCommit, newCommit),
        skillEntry(missingOldFolder, "missing-old-skill", oldCommit, newCommit),
      ];
      const beforeApprovals = snapshotApproval(entries);

      const status = await buildNoticeSharedLinkFolderStatus({
        rows: entries.map((entry) => entry.row),
        binding: {
          operation: "load",
          evidence: entries.map((entry) => entry.evidence),
        },
        cacheRoot,
        compareRevisions: compareCachedSkillFolderRevisions,
      });

      assert.equal(status.comparisons.targets.length, 1);
      const [target] = status.comparisons.targets;
      assert.equal(target.changesUrl, forwardUrl);
      assert.equal(target.previousVersion, oldCommit);
      assert.equal(target.currentVersion, newCommit);
      assert.deepEqual(
        target.members.map((member) => [
          member.name,
          member.folder,
          member.previousVersion,
          member.currentVersion,
        ]),
        [
          ["mode-flip-skill", modeFlipFolder, oldCommit, newCommit],
          ["unchanged-skill", unchangedFolder, oldCommit, newCommit],
          ["missing-old-skill", missingOldFolder, oldCommit, newCommit],
        ],
      );

      const byFolder = evidenceByFolder(status);
      const modeFlipEv = byFolder.get(modeFlipFolder);
      const unchangedEv = byFolder.get(unchangedFolder);
      const missingOldEv = byFolder.get(missingOldFolder);

      assert.equal(modeFlipEv.status, "changed");
      assert.deepEqual(modeFlipEv.added, []);
      assert.deepEqual(modeFlipEv.removed, []);
      assert.deepEqual(modeFlipEv.edited, []);
      assert.deepEqual(modeFlipEv.modeOnly, ["bin/helper.sh"]);
      assert.deepEqual(modeFlipEv.contentAndMode, []);
      assert.deepEqual(modeFlipEv.counts, {
        added: 0,
        removed: 0,
        edited: 0,
        modeOnly: 1,
        contentAndMode: 0,
      });

      assert.equal(unchangedEv.status, "unchanged");
      assert.equal(unchangedEv.unavailableReason, null);
      assert.deepEqual(unchangedEv.counts, {
        added: 0,
        removed: 0,
        edited: 0,
        modeOnly: 0,
        contentAndMode: 0,
      });

      assert.equal(missingOldEv.status, "unavailable");
      assert.equal(missingOldEv.unavailableReason, "missing-pins");
      assert.deepEqual(missingOldEv.missing, [
        { repository, folder: missingOldFolder, commit: oldCommit },
      ]);
      assert.notEqual(missingOldEv.status, unchangedEv.status);
      assert.notEqual(missingOldEv.summaryText, unchangedEv.summaryText);

      const modeFlipHints = pairNoticeFolderRenames({
        evidence: modeFlipEv,
        previousFiles: modeFlipOldFiles,
        currentFiles: modeFlipNewFiles,
      });
      const unchangedHints = pairNoticeFolderRenames({
        evidence: unchangedEv,
        previousFiles: unchangedOldFiles,
        currentFiles: unchangedNewFiles,
      });
      const missingOldHints = pairNoticeFolderRenames({
        evidence: missingOldEv,
        previousFiles: new Map(),
        currentFiles: missingOldNewFiles,
      });

      assert.deepEqual(modeFlipHints.possibleMoves, []);
      assert.deepEqual(modeFlipHints.edited, []);
      assert.deepEqual(modeFlipHints.modeOnly, ["bin/helper.sh"]);
      assert.deepEqual(unchangedHints.possibleMoves, []);
      assert.deepEqual(missingOldHints.possibleMoves, []);
      assert.equal(missingOldHints.status, "unavailable");

      for (const [hints, ev] of [
        [modeFlipHints, modeFlipEv],
        [unchangedHints, unchangedEv],
        [missingOldHints, missingOldEv],
      ]) {
        assert.equal(hints.name, ev.name);
        assert.equal(hints.folder, ev.folder);
        assert.equal(hints.previousVersion, oldCommit);
        assert.equal(hints.currentVersion, newCommit);
        assert.equal(hints.warningText, ev.warningText);
        assert.equal(hints.changesUrl, forwardUrl);
      }

      const sharedHtml = renderNodes(status.view.body);
      assert.equal([...sharedHtml.matchAll(/<a\b/g)].length, 1);
      assert.ok(sharedHtml.includes(forwardUrl));
      assert.ok(!sharedHtml.includes(reverseUrl));
      assert.match(sharedHtml, /Folder evidence: changed\./);
      assert.match(sharedHtml, /Folder evidence: unchanged\./);
      assert.match(sharedHtml, /Folder evidence: unavailable\./);
      for (const ev of [modeFlipEv, unchangedEv, missingOldEv]) {
        assert.ok(sharedHtml.includes(ev.name));
        assert.ok(sharedHtml.includes(ev.warningText));
      }
      assert.ok(sharedHtml.includes(oldCommit));
      assert.ok(sharedHtml.includes(newCommit));

      const modeFlipHtml = renderNodes([
        noticeFolderRenamePairsView(modeFlipHints),
      ]);
      assert.match(modeFlipHtml, /Mode-only paths \(1\)/);
      assert.ok(modeFlipHtml.includes("bin/helper.sh"));
      assert.doesNotMatch(modeFlipHtml, /Possible moves/);
      assert.doesNotMatch(modeFlipHtml, /may have moved to/);
      assert.doesNotMatch(modeFlipHtml, /Edited paths/);
      assert.ok(modeFlipHtml.includes("mode-flip-skill"));
      assert.ok(modeFlipHtml.includes(oldCommit));
      assert.ok(modeFlipHtml.includes(newCommit));
      assert.ok(modeFlipHtml.includes(forwardUrl));

      const unchangedHtml = renderNodes([
        noticeFolderRenamePairsView(unchangedHints),
      ]);
      assert.match(unchangedHtml, /Folder unchanged in cached snapshots\./);
      assert.doesNotMatch(unchangedHtml, /Local folder evidence unavailable\./);
      assert.ok(unchangedHtml.includes("unchanged-skill"));
      assert.ok(unchangedHtml.includes(forwardUrl));

      const missingOldHtml = renderNodes([
        noticeFolderRenamePairsView(missingOldHints),
      ]);
      assert.match(missingOldHtml, /Local folder evidence unavailable\./);
      assert.doesNotMatch(
        missingOldHtml,
        /Folder unchanged in cached snapshots\./,
      );
      assert.match(missingOldHtml, /Missing cached pins \(1\)/);
      assert.ok(missingOldHtml.includes("missing-old-skill"));
      assert.ok(missingOldHtml.includes(oldCommit));
      assert.ok(missingOldHtml.includes(newCommit));
      assert.ok(missingOldHtml.includes(forwardUrl));

      assert.deepEqual(snapshotApproval(entries), beforeApprovals);
    },
  );

  await t.test(
    "reversed direction keeps links directional and preserves mode-only and missing-pin semantics",
    async () => {
      const reversedEntries = [
        skillEntry(modeFlipFolder, "mode-flip-skill", newCommit, oldCommit),
        skillEntry(unchangedFolder, "unchanged-skill", newCommit, oldCommit),
        skillEntry(missingOldFolder, "missing-old-skill", newCommit, oldCommit),
      ];
      const beforeApprovals = snapshotApproval(reversedEntries);

      const status = await buildNoticeSharedLinkFolderStatus({
        rows: reversedEntries.map((entry) => entry.row),
        binding: {
          operation: "load",
          evidence: reversedEntries.map((entry) => entry.evidence),
        },
        cacheRoot,
        compareRevisions: compareCachedSkillFolderRevisions,
      });

      assert.equal(status.comparisons.targets.length, 1);
      const [target] = status.comparisons.targets;
      assert.equal(target.changesUrl, reverseUrl);
      assert.notEqual(target.changesUrl, forwardUrl);
      assert.equal(target.previousVersion, newCommit);
      assert.equal(target.currentVersion, oldCommit);

      const byFolder = evidenceByFolder(status);
      const modeFlipEv = byFolder.get(modeFlipFolder);
      const unchangedEv = byFolder.get(unchangedFolder);
      const missingOldEv = byFolder.get(missingOldFolder);

      assert.equal(modeFlipEv.status, "changed");
      assert.equal(modeFlipEv.previousVersion, newCommit);
      assert.equal(modeFlipEv.currentVersion, oldCommit);
      assert.deepEqual(modeFlipEv.modeOnly, ["bin/helper.sh"]);
      assert.deepEqual(modeFlipEv.edited, []);
      assert.deepEqual(modeFlipEv.contentAndMode, []);
      assert.deepEqual(modeFlipEv.added, []);
      assert.deepEqual(modeFlipEv.removed, []);

      assert.equal(unchangedEv.status, "unchanged");
      assert.equal(missingOldEv.status, "unavailable");
      assert.equal(missingOldEv.unavailableReason, "missing-pins");
      assert.deepEqual(missingOldEv.missing, [
        { repository, folder: missingOldFolder, commit: oldCommit },
      ]);

      const modeFlipHints = pairNoticeFolderRenames({
        evidence: modeFlipEv,
        previousFiles: modeFlipNewFiles,
        currentFiles: modeFlipOldFiles,
      });
      assert.deepEqual(modeFlipHints.possibleMoves, []);
      assert.deepEqual(modeFlipHints.edited, []);
      assert.deepEqual(modeFlipHints.modeOnly, ["bin/helper.sh"]);
      assert.equal(modeFlipHints.changesUrl, reverseUrl);

      const modeFlipHtml = renderNodes([
        noticeFolderRenamePairsView(modeFlipHints),
      ]);
      assert.ok(modeFlipHtml.includes(reverseUrl));
      assert.ok(!modeFlipHtml.includes(forwardUrl));
      assert.doesNotMatch(modeFlipHtml, /Possible moves/);
      assert.doesNotMatch(modeFlipHtml, /Edited paths/);
      assert.match(modeFlipHtml, /Mode-only paths \(1\)/);

      // Mixed direction in one review never collapses forward and reverse links.
      const mixedEntries = [
        skillEntry(modeFlipFolder, "mode-flip-skill", oldCommit, newCommit),
        skillEntry(unchangedFolder, "unchanged-skill", newCommit, oldCommit),
      ];
      const mixedStatus = await buildNoticeSharedLinkFolderStatus({
        rows: mixedEntries.map((entry) => entry.row),
        binding: {
          operation: "load",
          evidence: mixedEntries.map((entry) => entry.evidence),
        },
        cacheRoot,
        compareRevisions: compareCachedSkillFolderRevisions,
      });
      assert.equal(mixedStatus.comparisons.targets.length, 2);
      assert.deepEqual(
        mixedStatus.comparisons.targets.map((item) => item.changesUrl),
        [forwardUrl, reverseUrl],
      );
      const mixedHtml = renderNodes(mixedStatus.view.body);
      assert.equal([...mixedHtml.matchAll(/<a\b/g)].length, 2);

      assert.deepEqual(snapshotApproval(reversedEntries), beforeApprovals);
    },
  );

  await t.test(
    "restoring the missing old pin resolves unknown to unchanged without affecting sibling notices",
    async () => {
      const missingOldRestored = await cachePin(oldRepo, missingOldFolder);
      const missingOldRestoredFiles =
        await readCachedFileMap(missingOldRestored);

      const entries = [
        skillEntry(modeFlipFolder, "mode-flip-skill", oldCommit, newCommit),
        skillEntry(unchangedFolder, "unchanged-skill", oldCommit, newCommit),
        skillEntry(missingOldFolder, "missing-old-skill", oldCommit, newCommit),
      ];
      const beforeApprovals = snapshotApproval(entries);

      const status = await buildNoticeSharedLinkFolderStatus({
        rows: entries.map((entry) => entry.row),
        binding: {
          operation: "load",
          evidence: entries.map((entry) => entry.evidence),
        },
        cacheRoot,
        compareRevisions: compareCachedSkillFolderRevisions,
      });

      assert.equal(status.comparisons.targets.length, 1);
      assert.equal(status.comparisons.targets[0].changesUrl, forwardUrl);

      const byFolder = evidenceByFolder(status);
      const modeFlipEv = byFolder.get(modeFlipFolder);
      const unchangedEv = byFolder.get(unchangedFolder);
      const missingOldEv = byFolder.get(missingOldFolder);

      assert.equal(modeFlipEv.status, "changed");
      assert.deepEqual(modeFlipEv.modeOnly, ["bin/helper.sh"]);
      assert.deepEqual(modeFlipEv.edited, []);
      assert.deepEqual(modeFlipEv.contentAndMode, []);

      assert.equal(unchangedEv.status, "unchanged");

      assert.equal(missingOldEv.status, "unchanged");
      assert.equal(missingOldEv.unavailableReason, null);
      assert.deepEqual(missingOldEv.missing, []);

      const missingOldHints = pairNoticeFolderRenames({
        evidence: missingOldEv,
        previousFiles: missingOldRestoredFiles,
        currentFiles: missingOldNewFiles,
      });
      assert.equal(missingOldHints.status, "unchanged");
      assert.deepEqual(missingOldHints.possibleMoves, []);
      assert.equal(missingOldHints.name, "missing-old-skill");
      assert.equal(missingOldHints.previousVersion, oldCommit);
      assert.equal(missingOldHints.currentVersion, newCommit);
      assert.equal(missingOldHints.changesUrl, forwardUrl);

      const sharedHtml = renderNodes(status.view.body);
      assert.equal([...sharedHtml.matchAll(/<a\b/g)].length, 1);
      assert.ok(sharedHtml.includes(forwardUrl));
      assert.equal(
        [...sharedHtml.matchAll(/Folder evidence: changed\./g)].length,
        1,
      );
      assert.equal(
        [...sharedHtml.matchAll(/Folder evidence: unchanged\./g)].length,
        2,
      );
      assert.doesNotMatch(sharedHtml, /Folder evidence: unavailable\./);

      const missingOldHtml = renderNodes([
        noticeFolderRenamePairsView(missingOldHints),
      ]);
      assert.match(missingOldHtml, /Folder unchanged in cached snapshots\./);
      assert.doesNotMatch(
        missingOldHtml,
        /Local folder evidence unavailable\./,
      );
      assert.doesNotMatch(missingOldHtml, /Missing cached pins/);
      assert.ok(missingOldHtml.includes("missing-old-skill"));
      assert.ok(missingOldHtml.includes(oldCommit));
      assert.ok(missingOldHtml.includes(newCommit));
      assert.ok(missingOldHtml.includes(forwardUrl));

      assert.deepEqual(snapshotApproval(entries), beforeApprovals);
    },
  );
});
