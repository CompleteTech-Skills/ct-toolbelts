import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import {
  buildNoticeFolderChangeEvidence,
  noticeFolderChangeEvidenceView,
  renderNoticeFolderChangeEvidenceSection,
} from "../packages/picker/src/notice-folder-change-evidence.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const decision = {
  outcome: "soft-warning",
  reason: "An approved item changed",
  requiresHumanApproval: false,
};

function makeSkillNotice(name, repository, previousCommit, currentCommit) {
  return createUpdateNotice(decision, {
    kind: "skill",
    name,
    repository,
    previousCommit,
    currentCommit,
  });
}

function git(directory, ...args) {
  return execFileSync("git", ["-C", directory, ...args], {
    encoding: "buffer",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function snapshotFromGit(directory, identity) {
  const commitBytes = git(directory, "cat-file", "commit", identity.commit);
  const rootTree = /^tree ([0-9a-f]+)$/m.exec(commitBytes.toString())?.[1];
  assert.ok(rootTree);
  const trees = {};
  const entries = [];
  const parseTree = (raw) => {
    const parsed = [];
    for (let offset = 0; offset < raw.length;) {
      const end = raw.indexOf(0, offset);
      const header = raw.toString("utf8", offset, end);
      const space = header.indexOf(" ");
      parsed.push({
        mode: header.slice(0, space),
        name: header.slice(space + 1),
        id: raw.subarray(end + 1, end + 21).toString("hex"),
      });
      offset = end + 21;
    }
    return parsed;
  };
  const walk = (id, prefix = "") => {
    const raw = git(directory, "cat-file", "tree", id);
    trees[id] = raw.toString("base64");
    for (const entry of parseTree(raw)) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.mode === "40000") walk(entry.id, path);
      else {
        entries.push({
          path,
          kind: "file",
          executable: entry.mode === "100755",
          bytes: git(directory, "cat-file", "blob", entry.id),
        });
      }
    }
  };
  let folderTree = rootTree;
  for (const segment of identity.folder.split("/")) {
    const raw = git(directory, "cat-file", "tree", folderTree);
    trees[folderTree] = raw.toString("base64");
    folderTree = parseTree(raw).find((entry) => entry.name === segment)?.id;
    assert.ok(folderTree);
  }
  walk(folderTree);
  return {
    ...identity,
    complete: true,
    git: { commit: commitBytes.toString("base64"), trees },
    entries,
  };
}

async function createSyntheticRepo(t) {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "notice-folder-evidence-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repositoryPath = join(temporary, "repo");
  const cacheRoot = join(temporary, "cache");
  await mkdir(repositoryPath, { recursive: true });
  git(repositoryPath, "init", "--quiet");
  git(repositoryPath, "config", "user.name", "Fixture");
  git(repositoryPath, "config", "user.email", "fixture@example.invalid");

  const write = async (relativePath, content) => {
    const target = join(repositoryPath, ...relativePath.split("/"));
    await mkdir(join(target, ".."), { recursive: true });
    await writeFile(target, content);
  };

  const alphaFolder = "skills/alpha/helper";
  const betaFolder = "skills/beta/helper";

  // Initial commit
  await write(`${alphaFolder}/SKILL.md`, "alpha-secret-old-body\n");
  await write(`${alphaFolder}/removed.md`, "alpha-removed-secret\n");
  await write(`${alphaFolder}/mode-only.sh`, "mode-only-secret\n");
  await write(`${alphaFolder}/both.sh`, "both-secret-old\n");
  await write(`${alphaFolder}/edited.md`, "edited-secret-old\n");

  await write(`${betaFolder}/SKILL.md`, "beta-unchanged-secret\n");
  await write(`${betaFolder}/beta-only.md`, "beta-secret-only\n");

  git(repositoryPath, "add", "-A");
  git(
    repositoryPath,
    "update-index",
    "--chmod=-x",
    `${alphaFolder}/mode-only.sh`,
  );
  git(repositoryPath, "update-index", "--chmod=-x", `${alphaFolder}/both.sh`);
  git(repositoryPath, "commit", "--quiet", "-m", "initial");
  const firstCommit = git(repositoryPath, "rev-parse", "HEAD")
    .toString()
    .trim();

  // Second commit: alpha changes in every way; beta is untouched
  await rm(join(repositoryPath, ...`${alphaFolder}/removed.md`.split("/")));
  await write(`${alphaFolder}/added.md`, "alpha-added-secret\n");
  await write(`${alphaFolder}/mode-only.sh`, "mode-only-secret\n");
  await write(`${alphaFolder}/both.sh`, "both-secret-new\n");
  await write(`${alphaFolder}/edited.md`, "edited-secret-new\n");

  git(repositoryPath, "add", "-A");
  git(
    repositoryPath,
    "update-index",
    "--chmod=+x",
    `${alphaFolder}/mode-only.sh`,
  );
  git(repositoryPath, "update-index", "--chmod=+x", `${alphaFolder}/both.sh`);
  git(repositoryPath, "commit", "--quiet", "-m", "update alpha");
  const secondCommit = git(repositoryPath, "rev-parse", "HEAD")
    .toString()
    .trim();

  // Third commit: only a sibling unrelated file changes
  await write("README.md", "repo-level-change\n");
  git(repositoryPath, "add", "README.md");
  git(repositoryPath, "commit", "--quiet", "-m", "unrelated repo change");
  const thirdCommit = git(repositoryPath, "rev-parse", "HEAD")
    .toString()
    .trim();

  const repository = "github.com/example-org/sample-skills";
  const cachePin = async (folder, commit) => {
    const identity = { repository, folder, commit };
    await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: async (requested) =>
        snapshotFromGit(repositoryPath, requested),
    });
  };

  return {
    cacheRoot,
    repository,
    alphaFolder,
    betaFolder,
    firstCommit,
    secondCommit,
    thirdCommit,
    cachePin,
  };
}

test("summarizes added, removed, edited, mode-only, and content+mode paths without file contents", async (t) => {
  const fixture = await createSyntheticRepo(t);
  await fixture.cachePin(fixture.alphaFolder, fixture.firstCommit);
  await fixture.cachePin(fixture.alphaFolder, fixture.secondCommit);

  const notice = makeSkillNotice(
    "helper",
    fixture.repository,
    fixture.firstCommit,
    fixture.secondCommit,
  );
  const evidence = await buildNoticeFolderChangeEvidence({
    notice,
    repository: fixture.repository,
    folder: fixture.alphaFolder,
    cacheRoot: fixture.cacheRoot,
  });

  assert.equal(evidence.status, "changed");
  assert.equal(evidence.unavailableReason, null);
  assert.equal(evidence.changesUrl, notice.changesUrl);
  assert.equal(evidence.warningText, notice.text);
  assert.deepEqual(evidence.added, ["added.md"]);
  assert.deepEqual(evidence.removed, ["removed.md"]);
  assert.deepEqual(evidence.edited, ["both.sh", "edited.md"]);
  assert.deepEqual(evidence.modeOnly, ["mode-only.sh"]);
  assert.deepEqual(evidence.contentAndMode, ["both.sh"]);
  assert.deepEqual(evidence.counts, {
    added: 1,
    removed: 1,
    edited: 2,
    modeOnly: 1,
    contentAndMode: 1,
  });

  const html = renderNodes([noticeFolderChangeEvidenceView(evidence)]);
  assert.ok(html.includes(notice.changesUrl));
  assert.ok(html.includes(notice.text));
  assert.ok(html.includes("added.md"));
  assert.ok(html.includes("removed.md"));
  assert.ok(html.includes("edited.md"));
  assert.ok(html.includes("mode-only.sh"));
  assert.ok(html.includes("both.sh"));
  assert.ok(html.includes("content and mode changed"));
  assert.ok(!html.includes("<form"));
  assert.ok(!html.includes("alpha-added-secret"));
  assert.ok(!html.includes("alpha-removed-secret"));
  assert.ok(!html.includes("edited-secret-old"));
  assert.ok(!html.includes("edited-secret-new"));
  assert.ok(!html.includes("both-secret-old"));
  assert.ok(!html.includes("both-secret-new"));
  assert.ok(!html.includes("mode-only-secret"));
});

test("supports reverse comparisons and preserves warning and reverse comparison link", async (t) => {
  const fixture = await createSyntheticRepo(t);
  await fixture.cachePin(fixture.alphaFolder, fixture.firstCommit);
  await fixture.cachePin(fixture.alphaFolder, fixture.secondCommit);

  const reverseNotice = makeSkillNotice(
    "helper",
    fixture.repository,
    fixture.secondCommit,
    fixture.firstCommit,
  );
  const evidence = await buildNoticeFolderChangeEvidence({
    notice: reverseNotice,
    repository: fixture.repository,
    folder: fixture.alphaFolder,
    cacheRoot: fixture.cacheRoot,
  });

  assert.equal(evidence.status, "changed");
  assert.equal(evidence.changesUrl, reverseNotice.changesUrl);
  assert.equal(evidence.warningText, reverseNotice.text);
  assert.deepEqual(evidence.added, ["removed.md"]);
  assert.deepEqual(evidence.removed, ["added.md"]);
  assert.deepEqual(evidence.edited, ["both.sh", "edited.md"]);
  assert.deepEqual(evidence.modeOnly, ["mode-only.sh"]);
  assert.deepEqual(evidence.contentAndMode, ["both.sh"]);
});

test("distinguishes unchanged folder in a changed repository from unavailable evidence", async (t) => {
  const fixture = await createSyntheticRepo(t);
  await fixture.cachePin(fixture.betaFolder, fixture.firstCommit);
  await fixture.cachePin(fixture.betaFolder, fixture.secondCommit);

  const betaNotice = makeSkillNotice(
    "helper",
    fixture.repository,
    fixture.firstCommit,
    fixture.secondCommit,
  );
  const unchanged = await buildNoticeFolderChangeEvidence({
    notice: betaNotice,
    repository: fixture.repository,
    folder: fixture.betaFolder,
    cacheRoot: fixture.cacheRoot,
  });

  assert.equal(unchanged.status, "unchanged");
  assert.equal(unchanged.unavailableReason, null);
  assert.equal(unchanged.changesUrl, betaNotice.changesUrl);
  assert.equal(unchanged.warningText, betaNotice.text);
  assert.equal(unchanged.missing.length, 0);
  const unchangedHtml = renderNodes([
    noticeFolderChangeEvidenceView(unchanged),
  ]);
  assert.ok(unchangedHtml.includes("Folder unchanged in cached snapshots."));
  assert.ok(unchangedHtml.includes("repository revision changed"));
  assert.ok(unchangedHtml.includes(betaNotice.changesUrl));
  assert.ok(unchangedHtml.includes(betaNotice.text));

  // Now check an absent pin for the same skill against thirdCommit (not cached).
  const missingNotice = makeSkillNotice(
    "helper",
    fixture.repository,
    fixture.firstCommit,
    fixture.thirdCommit,
  );
  const unavailable = await buildNoticeFolderChangeEvidence({
    notice: missingNotice,
    repository: fixture.repository,
    folder: fixture.betaFolder,
    cacheRoot: fixture.cacheRoot,
  });

  assert.equal(unavailable.status, "unavailable");
  assert.equal(unavailable.unavailableReason, "missing-pins");
  assert.equal(unavailable.changesUrl, missingNotice.changesUrl);
  assert.equal(unavailable.warningText, missingNotice.text);
  assert.deepEqual(unavailable.missing, [
    {
      repository: fixture.repository,
      folder: fixture.betaFolder,
      commit: fixture.thirdCommit,
    },
  ]);
  const unavailableHtml = renderNodes([
    noticeFolderChangeEvidenceView(unavailable),
  ]);
  assert.ok(unavailableHtml.includes("Local folder evidence unavailable."));
  assert.ok(unavailableHtml.includes(fixture.thirdCommit));
  assert.ok(unavailableHtml.includes(missingNotice.changesUrl));
  assert.ok(unavailableHtml.includes(missingNotice.text));
});

test("keeps same-named skills in adjacent folders isolated", async (t) => {
  const fixture = await createSyntheticRepo(t);
  await fixture.cachePin(fixture.alphaFolder, fixture.firstCommit);
  await fixture.cachePin(fixture.alphaFolder, fixture.secondCommit);
  await fixture.cachePin(fixture.betaFolder, fixture.firstCommit);
  await fixture.cachePin(fixture.betaFolder, fixture.secondCommit);

  const sharedNotice = makeSkillNotice(
    "helper",
    fixture.repository,
    fixture.firstCommit,
    fixture.secondCommit,
  );
  const [alphaView, betaView] = await Promise.all([
    renderNoticeFolderChangeEvidenceSection({
      notice: sharedNotice,
      repository: fixture.repository,
      folder: fixture.alphaFolder,
      cacheRoot: fixture.cacheRoot,
    }),
    renderNoticeFolderChangeEvidenceSection({
      notice: sharedNotice,
      repository: fixture.repository,
      folder: fixture.betaFolder,
      cacheRoot: fixture.cacheRoot,
    }),
  ]);

  const alphaHtml = renderNodes([alphaView]);
  const betaHtml = renderNodes([betaView]);

  assert.ok(alphaHtml.includes(fixture.alphaFolder));
  assert.ok(alphaHtml.includes("added.md"));
  assert.ok(!alphaHtml.includes("beta-only.md"));
  assert.ok(!alphaHtml.includes(fixture.betaFolder));

  assert.ok(betaHtml.includes(fixture.betaFolder));
  assert.ok(betaHtml.includes("Folder unchanged in cached snapshots."));
  assert.ok(!betaHtml.includes("added.md"));
  assert.ok(!betaHtml.includes(fixture.alphaFolder));
});

test("treats mismatched comparator identity and errors as unavailable while preserving notice", async () => {
  const oldCommit = "a".repeat(40);
  const newCommit = "b".repeat(40);
  const repository = "github.com/example-org/sample-skills";
  const notice = makeSkillNotice("helper", repository, oldCommit, newCommit);

  const mismatched = await buildNoticeFolderChangeEvidence({
    notice,
    repository,
    folder: "skills/alpha/helper",
    cacheRoot: "/synthetic/cache",
    compareRevisions: async ({ from, to }) => ({
      complete: true,
      identities: {
        from: { ...from, folder: "skills/beta/helper" },
        to: { ...to, folder: "skills/beta/helper" },
      },
      added: ["wrong-folder.md"],
      removed: [],
      byteChanged: [],
      executableOnly: [],
      executableChanged: [],
    }),
  });

  assert.equal(mismatched.status, "unavailable");
  assert.equal(mismatched.unavailableReason, "identity-mismatch");
  assert.deepEqual(mismatched.added, []);
  assert.equal(mismatched.changesUrl, notice.changesUrl);
  assert.equal(mismatched.warningText, notice.text);

  const errored = await buildNoticeFolderChangeEvidence({
    notice,
    repository,
    folder: "skills/alpha/helper",
    cacheRoot: "/synthetic/cache",
    compareRevisions: async () => {
      throw new Error("synthetic cache failure");
    },
  });

  assert.equal(errored.status, "unavailable");
  assert.equal(errored.unavailableReason, "comparison-error");
  assert.equal(errored.changesUrl, notice.changesUrl);
  assert.equal(errored.warningText, notice.text);
});

test("rejects non-skill notices and blank identity inputs", async () => {
  const toolNotice = createUpdateNotice(decision, {
    kind: "tool",
    name: "check",
    server: "srv",
    previousFingerprint: `sha256:${"1".repeat(64)}`,
    currentFingerprint: `sha256:${"2".repeat(64)}`,
  });
  await assert.rejects(
    () =>
      buildNoticeFolderChangeEvidence({
        notice: toolNotice,
        repository: "github.com/example-org/sample-skills",
        folder: "skills/demo",
        cacheRoot: "/synthetic/cache",
      }),
    TypeError,
  );

  const skillNotice = makeSkillNotice(
    "demo",
    "github.com/example-org/sample-skills",
    "a".repeat(40),
    "b".repeat(40),
  );
  await assert.rejects(
    () =>
      buildNoticeFolderChangeEvidence({
        notice: skillNotice,
        repository: "   ",
        folder: "skills/demo",
        cacheRoot: "/synthetic/cache",
      }),
    TypeError,
  );
  await assert.rejects(
    () =>
      buildNoticeFolderChangeEvidence({
        notice: skillNotice,
        repository: "github.com/example-org/sample-skills",
        folder: "",
        cacheRoot: "/synthetic/cache",
      }),
    TypeError,
  );
  await assert.rejects(
    () =>
      buildNoticeFolderChangeEvidence({
        notice: skillNotice,
        repository: "github.com/example-org/sample-skills",
        folder: "skills/demo",
        cacheRoot: "",
      }),
    TypeError,
  );
});

test("passes exact identities to injected comparator and sanitizes control characters", async () => {
  const oldCommit = "c".repeat(40);
  const newCommit = "d".repeat(40);
  const repository = "github.com/example-org/sample-skills";
  const folder = "skills/alpha/helper";
  const notice = makeSkillNotice("helper", repository, oldCommit, newCommit);
  let captured = null;

  const evidence = await buildNoticeFolderChangeEvidence({
    notice,
    repository,
    folder,
    cacheRoot: "/synthetic/cache",
    compareRevisions: async (options) => {
      captured = options;
      return {
        complete: true,
        identities: { from: options.from, to: options.to },
        added: ["safe\u202ename.md"],
        removed: [],
        byteChanged: ["script\n.sh"],
        executableOnly: [],
        executableChanged: ["script\n.sh"],
      };
    },
  });

  assert.deepEqual(captured, {
    from: { repository, folder, commit: oldCommit },
    to: { repository, folder, commit: newCommit },
    cacheRoot: "/synthetic/cache",
  });
  assert.deepEqual(evidence.added, ["safe name.md"]);
  assert.deepEqual(evidence.edited, ["script .sh"]);
  assert.deepEqual(evidence.contentAndMode, ["script .sh"]);
});
