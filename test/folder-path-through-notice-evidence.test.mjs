import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { compareCachedSkillFolderRevisions } from "../packages/core/src/folder-offline-revision-diff.ts";
import {
  cacheSkillFolder,
  canonicalRepository,
} from "../packages/core/src/skill-folder-cache.ts";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { buildNoticeFolderChangeEvidence } from "../packages/picker/src/notice-folder-change-evidence.ts";

const repository = "example-org/shared-leaf-skills";
const repositoryUrl = `github.com/${repository}`;
const canonicalRepo = canonicalRepository(repositoryUrl);

const rootFolder = ".";
const alphaFolder = "skills/alpha/helper";
const betaFolder = "skills/beta/helper";
const folders = [rootFolder, alphaFolder, betaFolder];

const softWarningDecision = {
  outcome: "soft-warning",
  reason: "An approved item changed",
  requiresHumanApproval: false,
};

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function makeRevisionFixture({ label, alphaCompanion }) {
  const trees = {};
  const root = { dirs: new Map(), files: new Map() };
  const folderFiles = new Map();

  const addFile = (relativePath, content) => {
    const bytes = Buffer.from(content, "utf8");
    const segments = relativePath.split("/");
    let node = root;
    for (const segment of segments.slice(0, -1)) {
      if (!node.dirs.has(segment)) {
        node.dirs.set(segment, { dirs: new Map(), files: new Map() });
      }
      node = node.dirs.get(segment);
    }
    node.files.set(segments[segments.length - 1], bytes);
    return bytes;
  };

  addFile(
    "SKILL.md",
    "---\nname: root-helper\ndescription: Synthetic root skill\n---\n",
  );
  addFile("references/root-companion.txt", "root companion unchanged\n");

  addFile(
    `${alphaFolder}/SKILL.md`,
    "---\nname: alpha-helper\ndescription: Synthetic alpha skill\n---\n",
  );
  addFile(`${alphaFolder}/references/companion.txt`, alphaCompanion);

  addFile(
    `${betaFolder}/SKILL.md`,
    "---\nname: beta-helper\ndescription: Synthetic beta skill\n---\n",
  );
  addFile(
    `${betaFolder}/references/companion.txt`,
    "beta companion unchanged\n",
  );

  const collectEntries = (node, prefix = "") => {
    const entries = [];
    for (const name of [...node.dirs.keys()].sort()) {
      const childPrefix = prefix ? `${prefix}/${name}` : name;
      entries.push(...collectEntries(node.dirs.get(name), childPrefix));
    }
    for (const name of [...node.files.keys()].sort()) {
      const path = prefix ? `${prefix}/${name}` : name;
      entries.push({
        path,
        kind: "file",
        executable: false,
        bytes: node.files.get(name),
      });
    }
    return entries;
  };

  const nodeForFolder = (folder) => {
    if (folder === ".") return root;
    let node = root;
    for (const segment of folder.split("/")) {
      node = node.dirs.get(segment);
      assert.ok(node, `Missing folder ${folder}`);
    }
    return node;
  };

  const writeTree = (node) => {
    const rawEntries = [];
    for (const [name, child] of node.dirs) {
      rawEntries.push({
        sortName: `${name}/`,
        mode: "40000",
        name,
        id: writeTree(child),
      });
    }
    for (const [name, bytes] of node.files) {
      rawEntries.push({
        sortName: name,
        mode: "100644",
        name,
        id: objectId("blob", bytes),
      });
    }
    rawEntries.sort((a, b) =>
      a.sortName < b.sortName ? -1 : a.sortName > b.sortName ? 1 : 0,
    );
    const body = Buffer.concat(
      rawEntries.flatMap(({ mode, name, id }) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const rootTree = writeTree(root);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nsynthetic ${label}\n`,
  );
  const commit = objectId("commit", commitBody);
  const encodedCommit = commitBody.toString("base64");

  for (const folder of folders) {
    folderFiles.set(folder, {
      repository: repositoryUrl,
      folder,
      commit,
      complete: true,
      git: { commit: encodedCommit, trees },
      entries: collectEntries(nodeForFolder(folder)),
    });
  }

  return { commit, snapshots: folderFiles };
}

function makeBeltJson(commit, paths = folders) {
  return JSON.stringify({
    format_version: 1,
    name: "shared-leaf-notice-belt",
    version: "1.0.0",
    items: paths.map((folder, index) => ({
      kind: "skill",
      name:
        folder === "."
          ? "root-helper"
          : folder === alphaFolder
            ? "alpha-helper"
            : folder === betaFolder
              ? "beta-helper"
              : `skill-${index}`,
      repo: repositoryUrl,
      path: folder,
      commit,
    })),
  });
}

async function withCacheRoot(t, prefix) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function makeTrackingCompare(calls) {
  return async (options) => {
    calls.push({
      from: { ...options.from },
      to: { ...options.to },
      cacheRoot: options.cacheRoot,
    });
    return compareCachedSkillFolderRevisions(options);
  };
}

function createSharedNotice(item, previousCommit, currentCommit) {
  const notice = createUpdateNotice(softWarningDecision, {
    kind: "skill",
    name: item.name,
    repository: item.repo,
    previousCommit,
    currentCommit,
  });
  assert.ok(notice);
  return notice;
}

test("carries valid parsed folder spellings through readBelt, cache, and notice evidence", async (t) => {
  const rev1 = makeRevisionFixture({
    label: "rev1",
    alphaCompanion: "alpha companion v1\n",
  });
  const rev2 = makeRevisionFixture({
    label: "rev2",
    alphaCompanion: "alpha companion v2\n",
  });
  const sharedCompareUrl = `https://github.com/${repository}/compare/${rev1.commit}...${rev2.commit}`;

  await t.test("rejects alternate folder spellings in readBelt", () => {
    for (const invalidPath of [
      "./",
      "./skills/alpha/helper",
      "skills//alpha/helper",
      "skills/./alpha/helper",
      "skills/alpha/helper/",
      "skills/../beta/helper",
    ]) {
      const parsed = readBelt(
        makeBeltJson(rev1.commit, [invalidPath]),
        "portable",
      );
      assert.equal(parsed.ok, false, `Expected ${invalidPath} to be rejected`);
    }
  });

  const parsedV1 = readBelt(makeBeltJson(rev1.commit), "portable");
  const parsedV2 = readBelt(makeBeltJson(rev2.commit), "portable");
  assert.equal(parsedV1.ok, true);
  assert.equal(parsedV2.ok, true);

  const itemsV1 = parsedV1.belt.items;
  const itemsV2 = parsedV2.belt.items;
  assert.deepEqual(
    itemsV1.map((item) => item.path),
    folders,
  );
  assert.deepEqual(
    itemsV2.map((item) => item.path),
    folders,
  );

  await t.test(
    "attributes companion change only to the affected folder with a shared comparison link",
    async (sub) => {
      const cacheRoot = await withCacheRoot(sub, "folder-notice-complete-");
      const snapshotRequests = [];

      for (const item of itemsV1) {
        const cached = await cacheSkillFolder({
          repository: item.repo,
          folder: item.path,
          commit: item.commit,
          cacheRoot,
          readSnapshot: async (identity) => {
            snapshotRequests.push({ ...identity });
            return rev1.snapshots.get(identity.folder);
          },
        });
        assert.equal(cached.identity.repository, canonicalRepo);
        assert.equal(cached.identity.folder, item.path);
        assert.equal(cached.identity.commit, rev1.commit);
      }

      for (const item of itemsV2) {
        const cached = await cacheSkillFolder({
          repository: item.repo,
          folder: item.path,
          commit: item.commit,
          cacheRoot,
          readSnapshot: async (identity) => {
            snapshotRequests.push({ ...identity });
            return rev2.snapshots.get(identity.folder);
          },
        });
        assert.equal(cached.identity.repository, canonicalRepo);
        assert.equal(cached.identity.folder, item.path);
        assert.equal(cached.identity.commit, rev2.commit);
      }

      assert.deepEqual(
        snapshotRequests.map((req) => [req.folder, req.commit]),
        [
          ...folders.map((folder) => [folder, rev1.commit]),
          ...folders.map((folder) => [folder, rev2.commit]),
        ],
      );

      const compareCalls = [];
      const evidenceByFolder = new Map();
      const noticeByFolder = new Map();

      for (const item of itemsV2) {
        const notice = createSharedNotice(item, rev1.commit, rev2.commit);
        noticeByFolder.set(item.path, notice);
        assert.equal(notice.changesUrl, sharedCompareUrl);

        const evidence = await buildNoticeFolderChangeEvidence({
          notice,
          repository: item.repo,
          folder: item.path,
          cacheRoot,
          compareRevisions: makeTrackingCompare(compareCalls),
        });
        evidenceByFolder.set(item.path, evidence);
      }

      assert.equal(compareCalls.length, folders.length);
      for (const [index, item] of itemsV2.entries()) {
        assert.equal(compareCalls[index].from.folder, item.path);
        assert.equal(compareCalls[index].to.folder, item.path);
        assert.equal(compareCalls[index].from.commit, rev1.commit);
        assert.equal(compareCalls[index].to.commit, rev2.commit);
        assert.equal(compareCalls[index].cacheRoot, cacheRoot);

        const evidence = evidenceByFolder.get(item.path);
        const notice = noticeByFolder.get(item.path);
        assert.equal(evidence.folder, item.path);
        assert.equal(evidence.changesUrl, sharedCompareUrl);
        assert.equal(evidence.warningText, notice.text);
        assert.deepEqual(evidence.notice, notice);
      }

      const alphaEvidence = evidenceByFolder.get(alphaFolder);
      assert.equal(alphaEvidence.status, "changed");
      assert.equal(alphaEvidence.unavailableReason, null);
      assert.deepEqual(alphaEvidence.added, []);
      assert.deepEqual(alphaEvidence.removed, []);
      assert.deepEqual(alphaEvidence.edited, ["references/companion.txt"]);
      assert.deepEqual(alphaEvidence.modeOnly, []);
      assert.deepEqual(alphaEvidence.contentAndMode, []);
      assert.deepEqual(alphaEvidence.counts, {
        added: 0,
        removed: 0,
        edited: 1,
        modeOnly: 0,
        contentAndMode: 0,
      });

      const betaEvidence = evidenceByFolder.get(betaFolder);
      assert.equal(betaEvidence.status, "unchanged");
      assert.equal(betaEvidence.unavailableReason, null);
      assert.deepEqual(betaEvidence.added, []);
      assert.deepEqual(betaEvidence.removed, []);
      assert.deepEqual(betaEvidence.edited, []);
      assert.deepEqual(betaEvidence.modeOnly, []);
      assert.deepEqual(betaEvidence.contentAndMode, []);
      assert.deepEqual(betaEvidence.counts, {
        added: 0,
        removed: 0,
        edited: 0,
        modeOnly: 0,
        contentAndMode: 0,
      });

      const rootEvidence = evidenceByFolder.get(rootFolder);
      assert.equal(rootEvidence.status, "changed");
      assert.equal(rootEvidence.unavailableReason, null);
      assert.deepEqual(rootEvidence.added, []);
      assert.deepEqual(rootEvidence.removed, []);
      assert.deepEqual(rootEvidence.edited, [
        `${alphaFolder}/references/companion.txt`,
      ]);
      assert.deepEqual(rootEvidence.modeOnly, []);
      assert.deepEqual(rootEvidence.contentAndMode, []);
      assert.deepEqual(rootEvidence.counts, {
        added: 0,
        removed: 0,
        edited: 1,
        modeOnly: 0,
        contentAndMode: 0,
      });
    },
  );

  await t.test(
    "attributes missing second pin only to the uncached folder",
    async (sub) => {
      for (const missingFolder of [alphaFolder, betaFolder]) {
        await sub.test(
          `when ${missingFolder} lacks rev2 pin`,
          async (nested) => {
            const cacheRoot = await withCacheRoot(
              nested,
              "folder-notice-missing-pin-",
            );

            for (const item of itemsV1) {
              await cacheSkillFolder({
                repository: item.repo,
                folder: item.path,
                commit: item.commit,
                cacheRoot,
                readSnapshot: async (identity) =>
                  rev1.snapshots.get(identity.folder),
              });
            }

            for (const item of itemsV2) {
              if (item.path === missingFolder) continue;
              await cacheSkillFolder({
                repository: item.repo,
                folder: item.path,
                commit: item.commit,
                cacheRoot,
                readSnapshot: async (identity) =>
                  rev2.snapshots.get(identity.folder),
              });
            }

            const compareCalls = [];
            const evidenceByFolder = new Map();
            const noticeByFolder = new Map();

            for (const item of itemsV2) {
              const notice = createSharedNotice(item, rev1.commit, rev2.commit);
              noticeByFolder.set(item.path, notice);
              const evidence = await buildNoticeFolderChangeEvidence({
                notice,
                repository: item.repo,
                folder: item.path,
                cacheRoot,
                compareRevisions: makeTrackingCompare(compareCalls),
              });
              evidenceByFolder.set(item.path, evidence);
            }

            assert.equal(compareCalls.length, folders.length);
            for (const [index, item] of itemsV2.entries()) {
              assert.equal(compareCalls[index].from.folder, item.path);
              assert.equal(compareCalls[index].to.folder, item.path);

              const evidence = evidenceByFolder.get(item.path);
              const notice = noticeByFolder.get(item.path);
              assert.equal(evidence.folder, item.path);
              assert.equal(evidence.changesUrl, sharedCompareUrl);
              assert.equal(evidence.warningText, notice.text);
              assert.deepEqual(evidence.notice, notice);
            }

            const missingEvidence = evidenceByFolder.get(missingFolder);
            assert.equal(missingEvidence.status, "unavailable");
            assert.equal(missingEvidence.unavailableReason, "missing-pins");
            assert.deepEqual(missingEvidence.missing, [
              {
                repository: repositoryUrl,
                folder: missingFolder,
                commit: rev2.commit,
              },
            ]);
            assert.deepEqual(missingEvidence.added, []);
            assert.deepEqual(missingEvidence.removed, []);
            assert.deepEqual(missingEvidence.edited, []);
            assert.deepEqual(missingEvidence.modeOnly, []);
            assert.deepEqual(missingEvidence.contentAndMode, []);
            assert.deepEqual(missingEvidence.counts, {
              added: 0,
              removed: 0,
              edited: 0,
              modeOnly: 0,
              contentAndMode: 0,
            });

            const rootEvidence = evidenceByFolder.get(rootFolder);
            assert.equal(rootEvidence.status, "changed");
            assert.deepEqual(rootEvidence.edited, [
              `${alphaFolder}/references/companion.txt`,
            ]);

            if (missingFolder === alphaFolder) {
              const betaEvidence = evidenceByFolder.get(betaFolder);
              assert.equal(betaEvidence.status, "unchanged");
              assert.equal(betaEvidence.unavailableReason, null);
            } else {
              const alphaEvidence = evidenceByFolder.get(alphaFolder);
              assert.equal(alphaEvidence.status, "changed");
              assert.deepEqual(alphaEvidence.edited, [
                "references/companion.txt",
              ]);
            }
          },
        );
      }
    },
  );
});
