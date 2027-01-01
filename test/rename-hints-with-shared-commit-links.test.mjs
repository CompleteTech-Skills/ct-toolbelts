import test from "node:test";
import assert from "node:assert/strict";
import {
  noticeFolderRenamePairsView,
  pairNoticeFolderRenames,
} from "../packages/picker/src/notice-folder-rename-pairs.ts";
import { buildNoticeSharedLinkFolderStatus } from "../packages/picker/src/notice-shared-link-folder-status.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const repository = "github.com/acme/skills";
const oldCommit = "a".repeat(40);
const newCommit = "b".repeat(40);
const sharedUrl = `https://github.com/acme/skills/compare/${oldCommit}...${newCommit}`;
const cacheRoot = "/synthetic/cache";

const softWarning = Object.freeze({
  outcome: "soft-warning",
  reason:
    "The approved item changed; updates remain covered with a soft warning.",
  requiresHumanApproval: false,
});

function bytes(text) {
  return new TextEncoder().encode(text);
}

function skillEntry(folder, name, previous = oldCommit, current = newCommit) {
  const itemId = `${repository}/${folder}`;
  return {
    row: {
      id: JSON.stringify(["skill", repository, folder]),
      kind: "skill",
      name,
      version: current,
      decision: softWarning,
    },
    evidence: {
      identity: { kind: "skill", repo: repository, path: folder },
      facts: {
        operation: "load",
        scope: "belt",
        scopeId: "belt:shared-links",
        setting: "one-time-plus-updates",
        itemId,
        currentVersion: current,
        isNewItem: false,
        scan: "passed",
        evidence: {
          valid: true,
          scope: "belt",
          scopeId: "belt:shared-links",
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

test("rename hints stay folder-scoped and tentative when skill updates share one commit link", async (t) => {
  forbidNetwork(t);

  const alpha = skillEntry("skills/alpha", "alpha-skill");
  const beta = skillEntry("skills/beta", "beta-skill");

  const crossFolderShared = bytes("identical bytes across two folders");
  const alphaUniqueMove = bytes("unique helper moved inside alpha");
  const alphaDuplicate = bytes("duplicate content inside alpha");
  const betaDuplicate = bytes("duplicate content inside beta");

  const fixtures = new Map([
    [
      "skills/alpha",
      {
        diff: {
          added: ["new/helper.md", "dup/copy-1.md", "dup/copy-2.md"],
          removed: ["legacy/shared-template.md", "old/helper.md", "dup/old.md"],
          byteChanged: [],
          executableOnly: [],
          executableChanged: [],
        },
        previousFiles: new Map([
          ["legacy/shared-template.md", crossFolderShared],
          ["old/helper.md", alphaUniqueMove],
          ["dup/old.md", alphaDuplicate],
        ]),
        currentFiles: new Map([
          ["new/helper.md", alphaUniqueMove],
          ["dup/copy-1.md", alphaDuplicate],
          ["dup/copy-2.md", alphaDuplicate],
        ]),
      },
    ],
    [
      "skills/beta",
      {
        diff: {
          added: ["imported/shared-template.md", "notes/c.md"],
          removed: ["notes/a.md"],
          byteChanged: [],
          executableOnly: [],
          executableChanged: [],
        },
        previousFiles: new Map([
          ["notes/a.md", betaDuplicate],
          ["notes/b.md", betaDuplicate],
        ]),
        currentFiles: new Map([
          ["imported/shared-template.md", crossFolderShared],
          ["notes/b.md", betaDuplicate],
          ["notes/c.md", betaDuplicate],
        ]),
      },
    ],
  ]);

  await t.test(
    "complete cache observations isolate cross-folder matches and duplicate candidates",
    async () => {
      const requests = [];
      const status = await buildNoticeSharedLinkFolderStatus({
        rows: [alpha.row, beta.row],
        binding: {
          operation: "load",
          evidence: [alpha.evidence, beta.evidence],
        },
        cacheRoot,
        compareRevisions: async ({ from, to, cacheRoot: root }) => {
          requests.push({ from, to, cacheRoot: root });
          const fixture = fixtures.get(from.folder);
          assert.ok(fixture, `unexpected folder ${from.folder}`);
          assert.equal(root, cacheRoot);
          assert.equal(from.repository, repository);
          assert.equal(to.repository, repository);
          assert.equal(to.folder, from.folder);
          assert.equal(from.commit, oldCommit);
          assert.equal(to.commit, newCommit);
          return {
            complete: true,
            identities: { from, to },
            ...fixture.diff,
          };
        },
      });

      assert.equal(requests.length, 2);
      assert.equal(status.comparisons.targets.length, 1);
      const [target] = status.comparisons.targets;
      assert.equal(target.changesUrl, sharedUrl);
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
          ["alpha-skill", "skills/alpha", oldCommit, newCommit],
          ["beta-skill", "skills/beta", oldCommit, newCommit],
        ],
      );

      assert.deepEqual(
        status.folderEvidence.map(({ evidence }) => [
          evidence.folder,
          evidence.status,
        ]),
        [
          ["skills/alpha", "changed"],
          ["skills/beta", "changed"],
        ],
      );

      const alphaEvidence = status.folderEvidence[0].evidence;
      const betaEvidence = status.folderEvidence[1].evidence;
      const alphaHints = pairNoticeFolderRenames({
        evidence: alphaEvidence,
        previousFiles: fixtures.get("skills/alpha").previousFiles,
        currentFiles: fixtures.get("skills/alpha").currentFiles,
      });
      const betaHints = pairNoticeFolderRenames({
        evidence: betaEvidence,
        previousFiles: fixtures.get("skills/beta").previousFiles,
        currentFiles: fixtures.get("skills/beta").currentFiles,
      });

      // Only the genuine unique intra-folder move in alpha is hinted.
      assert.deepEqual(alphaHints.possibleMoves, [
        { from: "old/helper.md", to: "new/helper.md" },
      ]);
      assert.deepEqual(alphaHints.removed, [
        "dup/old.md",
        "legacy/shared-template.md",
      ]);
      assert.deepEqual(alphaHints.added, ["dup/copy-1.md", "dup/copy-2.md"]);

      // Neither the cross-folder byte match nor the unchanged duplicate in beta is hinted.
      assert.deepEqual(betaHints.possibleMoves, []);
      assert.deepEqual(betaHints.removed, ["notes/a.md"]);
      assert.deepEqual(betaHints.added, [
        "imported/shared-template.md",
        "notes/c.md",
      ]);

      // Warnings, items, version ranges, and shared link stay intact in both views.
      for (const [hints, evidence] of [
        [alphaHints, alphaEvidence],
        [betaHints, betaEvidence],
      ]) {
        assert.equal(hints.name, evidence.name);
        assert.equal(hints.folder, evidence.folder);
        assert.equal(hints.previousVersion, oldCommit);
        assert.equal(hints.currentVersion, newCommit);
        assert.equal(hints.warningText, evidence.warningText);
        assert.equal(hints.changesUrl, sharedUrl);
      }

      const sharedHtml = renderNodes(status.view.body);
      assert.equal([...sharedHtml.matchAll(/<a\b/g)].length, 1);
      assert.ok(sharedHtml.includes(sharedUrl));
      assert.ok(sharedHtml.includes(alphaEvidence.warningText));
      assert.ok(sharedHtml.includes(betaEvidence.warningText));
      assert.ok(sharedHtml.includes("alpha-skill"));
      assert.ok(sharedHtml.includes("beta-skill"));
      assert.ok(sharedHtml.includes(oldCommit));
      assert.ok(sharedHtml.includes(newCommit));

      const alphaHtml = renderNodes([noticeFolderRenamePairsView(alphaHints)]);
      assert.match(alphaHtml, /Possible moves \(1\)/);
      assert.match(alphaHtml, /may have moved to/);
      assert.ok(alphaHtml.includes("old/helper.md"));
      assert.ok(alphaHtml.includes("new/helper.md"));
      assert.ok(alphaHtml.includes("alpha-skill"));
      assert.ok(alphaHtml.includes(oldCommit));
      assert.ok(alphaHtml.includes(newCommit));
      assert.ok(alphaHtml.includes(alphaEvidence.warningText));
      assert.ok(alphaHtml.includes(sharedUrl));
      assert.ok(!alphaHtml.includes("imported/shared-template.md"));

      const betaHtml = renderNodes([noticeFolderRenamePairsView(betaHints)]);
      assert.doesNotMatch(betaHtml, /Possible moves/);
      assert.doesNotMatch(betaHtml, /may have moved to/);
      assert.ok(betaHtml.includes("imported/shared-template.md"));
      assert.ok(betaHtml.includes("notes/a.md"));
      assert.ok(betaHtml.includes("beta-skill"));
      assert.ok(betaHtml.includes(oldCommit));
      assert.ok(betaHtml.includes(newCommit));
      assert.ok(betaHtml.includes(betaEvidence.warningText));
      assert.ok(betaHtml.includes(sharedUrl));
    },
  );

  await t.test(
    "one unavailable cache observation preserves the shared link, alpha hint, and beta warning",
    async () => {
      const requests = [];
      const status = await buildNoticeSharedLinkFolderStatus({
        rows: [alpha.row, beta.row],
        binding: {
          operation: "load",
          evidence: [alpha.evidence, beta.evidence],
        },
        cacheRoot,
        compareRevisions: async ({ from, to, cacheRoot: root }) => {
          requests.push({ from, to, cacheRoot: root });
          if (from.folder === "skills/beta") {
            return {
              complete: false,
              identities: { from, to },
              missing: [to],
            };
          }
          return {
            complete: true,
            identities: { from, to },
            ...fixtures.get("skills/alpha").diff,
          };
        },
      });

      assert.equal(requests.length, 2);
      assert.equal(status.comparisons.targets.length, 1);
      assert.equal(status.comparisons.targets[0].changesUrl, sharedUrl);
      assert.deepEqual(
        status.comparisons.targets[0].members.map((member) => member.name),
        ["alpha-skill", "beta-skill"],
      );

      const alphaEvidence = status.folderEvidence[0].evidence;
      const betaEvidence = status.folderEvidence[1].evidence;
      assert.equal(alphaEvidence.status, "changed");
      assert.equal(betaEvidence.status, "unavailable");
      assert.equal(betaEvidence.unavailableReason, "missing-pins");
      assert.deepEqual(betaEvidence.missing, [
        { repository, folder: "skills/beta", commit: newCommit },
      ]);

      const alphaHints = pairNoticeFolderRenames({
        evidence: alphaEvidence,
        previousFiles: fixtures.get("skills/alpha").previousFiles,
        currentFiles: fixtures.get("skills/alpha").currentFiles,
      });
      const betaHints = pairNoticeFolderRenames({
        evidence: betaEvidence,
        previousFiles: fixtures.get("skills/beta").previousFiles,
        currentFiles: fixtures.get("skills/beta").currentFiles,
      });

      assert.deepEqual(alphaHints.possibleMoves, [
        { from: "old/helper.md", to: "new/helper.md" },
      ]);
      assert.equal(betaHints.status, "unavailable");
      assert.deepEqual(betaHints.possibleMoves, []);
      assert.equal(betaHints.name, "beta-skill");
      assert.equal(betaHints.folder, "skills/beta");
      assert.equal(betaHints.previousVersion, oldCommit);
      assert.equal(betaHints.currentVersion, newCommit);
      assert.equal(betaHints.warningText, betaEvidence.warningText);
      assert.equal(betaHints.changesUrl, sharedUrl);

      const sharedHtml = renderNodes(status.view.body);
      assert.equal([...sharedHtml.matchAll(/<a\b/g)].length, 1);
      assert.match(sharedHtml, /Folder evidence: changed\./);
      assert.match(sharedHtml, /Folder evidence: unavailable\./);
      assert.ok(sharedHtml.includes("alpha-skill"));
      assert.ok(sharedHtml.includes("beta-skill"));
      assert.ok(sharedHtml.includes(oldCommit));
      assert.ok(sharedHtml.includes(newCommit));
      assert.ok(sharedHtml.includes(alphaEvidence.warningText));
      assert.ok(sharedHtml.includes(betaEvidence.warningText));

      const betaHtml = renderNodes([noticeFolderRenamePairsView(betaHints)]);
      assert.doesNotMatch(betaHtml, /Possible moves/);
      assert.match(betaHtml, /Local folder evidence unavailable\./);
      assert.ok(betaHtml.includes("beta-skill"));
      assert.ok(betaHtml.includes(oldCommit));
      assert.ok(betaHtml.includes(newCommit));
      assert.ok(betaHtml.includes(betaEvidence.warningText));
      assert.ok(betaHtml.includes(sharedUrl));
    },
  );
});
