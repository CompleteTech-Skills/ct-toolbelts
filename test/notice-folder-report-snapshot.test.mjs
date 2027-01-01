import test from "node:test";
import assert from "node:assert/strict";
import {
  buildNoticeFolderChangeEvidence,
  noticeFolderChangeEvidenceView,
} from "../packages/picker/src/notice-folder-change-evidence.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const repository = "github.com/example-org/sample-skills";
const folder = "skills/alpha/helper";
const cacheRoot = "/synthetic/cache";
const oldCommit = "1".repeat(40);
const currentCommit = "2".repeat(40);
const newerCommit = "3".repeat(40);

function makeMutableSkillNotice(
  name,
  previousVersion,
  currentVersion,
  changedFields = [],
) {
  const changesUrl = `https://github.com/example-org/sample-skills/compare/${previousVersion}...${currentVersion}`;
  return {
    kind: "skill",
    name,
    server: null,
    previousVersion,
    currentVersion,
    changesUrl,
    changedFields: [...changedFields],
    text: `${name} changed from ${previousVersion.slice(0, 12)} to ${currentVersion.slice(0, 12)}. Changes: ${changesUrl}`,
  };
}

function cloneNoticeSnapshot(notice) {
  return {
    kind: notice.kind,
    name: notice.name,
    server: notice.server,
    previousVersion: notice.previousVersion,
    currentVersion: notice.currentVersion,
    changesUrl: notice.changesUrl,
    changedFields: [...notice.changedFields],
    text: notice.text,
  };
}

function reuseNoticeForNewerCommit(notice) {
  const newerChangesUrl = `https://github.com/example-org/sample-skills/compare/${currentCommit}...${newerCommit}`;
  notice.name = "helper-reused";
  notice.previousVersion = currentCommit;
  notice.currentVersion = newerCommit;
  notice.changesUrl = newerChangesUrl;
  notice.changedFields.push("newer-field");
  notice.text = `helper-reused changed from ${currentCommit.slice(0, 12)} to ${newerCommit.slice(0, 12)}. Changes: ${newerChangesUrl}`;
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function assertEvidenceMatchesOriginal(
  evidence,
  originalSnapshot,
  callerNotice,
  expectedStatus,
  expectedReason,
) {
  assert.equal(evidence.status, expectedStatus);
  assert.equal(evidence.unavailableReason, expectedReason);
  assert.equal(evidence.name, originalSnapshot.name);
  assert.equal(evidence.repository, repository);
  assert.equal(evidence.folder, folder);
  assert.equal(evidence.previousVersion, originalSnapshot.previousVersion);
  assert.equal(evidence.currentVersion, originalSnapshot.currentVersion);
  assert.equal(evidence.warningText, originalSnapshot.text);
  assert.equal(evidence.changesUrl, originalSnapshot.changesUrl);

  assert.notEqual(evidence.notice, callerNotice);
  assert.ok(Object.isFrozen(evidence.notice));
  assert.ok(Object.isFrozen(evidence.notice.changedFields));
  assert.deepEqual(evidence.notice, originalSnapshot);

  const html = renderNodes([noticeFolderChangeEvidenceView(evidence)]);
  assert.ok(html.includes(originalSnapshot.text));
  assert.ok(html.includes(originalSnapshot.changesUrl));
  assert.ok(html.includes(originalSnapshot.previousVersion));
  assert.ok(html.includes(originalSnapshot.currentVersion));
  assert.ok(!html.includes(newerCommit));
  assert.ok(!html.includes("helper-reused"));
  assert.ok(!html.includes("newer-field"));
}

test("keeps successful changed report intact when caller notice is reused while waiting and mutated after return", async () => {
  const notice = makeMutableSkillNotice("helper", oldCommit, currentCommit, [
    "initial-field",
  ]);
  const originalSnapshot = cloneNoticeSnapshot(notice);
  const deferred = createDeferred();
  let requested = null;

  const pending = buildNoticeFolderChangeEvidence({
    notice,
    repository,
    folder,
    cacheRoot,
    compareRevisions: async (options) => {
      requested = options;
      return deferred.promise;
    },
  });

  // Reuse the caller's notice for a newer commit while comparison is pending.
  reuseNoticeForNewerCommit(notice);

  deferred.resolve({
    complete: true,
    identities: { from: requested.from, to: requested.to },
    added: ["added.md"],
    removed: [],
    byteChanged: ["edited.md"],
    executableOnly: [],
    executableChanged: [],
  });

  const evidence = await pending;
  assert.deepEqual(requested, {
    from: { repository, folder, commit: oldCommit },
    to: { repository, folder, commit: currentCommit },
    cacheRoot,
  });
  assertEvidenceMatchesOriginal(
    evidence,
    originalSnapshot,
    notice,
    "changed",
    null,
  );
  assert.deepEqual(evidence.added, ["added.md"]);
  assert.deepEqual(evidence.edited, ["edited.md"]);

  // Mutate the original notice again after return.
  notice.name = "helper-after-return";
  notice.previousVersion = "4".repeat(40);
  notice.currentVersion = "5".repeat(40);
  notice.changesUrl = `https://github.com/example-org/sample-skills/compare/${"4".repeat(40)}...${"5".repeat(40)}`;
  notice.changedFields.push("post-return-field");
  notice.text = "Mutated after return";

  assertEvidenceMatchesOriginal(
    evidence,
    originalSnapshot,
    notice,
    "changed",
    null,
  );
  const html = renderNodes([noticeFolderChangeEvidenceView(evidence)]);
  assert.ok(!html.includes("helper-after-return"));
  assert.ok(!html.includes("Mutated after return"));
  assert.ok(!html.includes("post-return-field"));
});

test("keeps successful unchanged report intact when caller notice is reused while waiting", async () => {
  const notice = makeMutableSkillNotice("helper", oldCommit, currentCommit);
  const originalSnapshot = cloneNoticeSnapshot(notice);
  const deferred = createDeferred();
  let requested = null;

  const pending = buildNoticeFolderChangeEvidence({
    notice,
    repository,
    folder,
    cacheRoot,
    compareRevisions: async (options) => {
      requested = options;
      return deferred.promise;
    },
  });

  reuseNoticeForNewerCommit(notice);

  deferred.resolve({
    complete: true,
    identities: { from: requested.from, to: requested.to },
    added: [],
    removed: [],
    byteChanged: [],
    executableOnly: [],
    executableChanged: [],
  });

  const evidence = await pending;
  assertEvidenceMatchesOriginal(
    evidence,
    originalSnapshot,
    notice,
    "unchanged",
    null,
  );
  const html = renderNodes([noticeFolderChangeEvidenceView(evidence)]);
  assert.ok(html.includes("Folder unchanged in cached snapshots."));
});

test("keeps missing-pins report intact when caller notice is reused while waiting", async () => {
  const notice = makeMutableSkillNotice("helper", oldCommit, currentCommit);
  const originalSnapshot = cloneNoticeSnapshot(notice);
  const deferred = createDeferred();
  let requested = null;

  const pending = buildNoticeFolderChangeEvidence({
    notice,
    repository,
    folder,
    cacheRoot,
    compareRevisions: async (options) => {
      requested = options;
      return deferred.promise;
    },
  });

  reuseNoticeForNewerCommit(notice);

  deferred.resolve({
    complete: false,
    identities: { from: requested.from, to: requested.to },
    missing: [requested.to],
  });

  const evidence = await pending;
  assertEvidenceMatchesOriginal(
    evidence,
    originalSnapshot,
    notice,
    "unavailable",
    "missing-pins",
  );
  assert.deepEqual(evidence.missing, [
    { repository, folder, commit: currentCommit },
  ]);
  const html = renderNodes([noticeFolderChangeEvidenceView(evidence)]);
  assert.ok(html.includes("Local folder evidence unavailable."));
  assert.ok(html.includes(currentCommit));
});

test("keeps unavailable comparison-error report intact when caller notice is reused while waiting", async () => {
  const notice = makeMutableSkillNotice("helper", oldCommit, currentCommit);
  const originalSnapshot = cloneNoticeSnapshot(notice);
  const deferred = createDeferred();

  const pending = buildNoticeFolderChangeEvidence({
    notice,
    repository,
    folder,
    cacheRoot,
    compareRevisions: async () => deferred.promise,
  });

  reuseNoticeForNewerCommit(notice);
  deferred.reject(new Error("synthetic cache failure"));

  const evidence = await pending;
  assertEvidenceMatchesOriginal(
    evidence,
    originalSnapshot,
    notice,
    "unavailable",
    "comparison-error",
  );
  const html = renderNodes([noticeFolderChangeEvidenceView(evidence)]);
  assert.ok(html.includes("Local folder evidence unavailable."));
});

test("keeps unavailable identity-mismatch report intact when caller notice is reused while waiting", async () => {
  const notice = makeMutableSkillNotice("helper", oldCommit, currentCommit);
  const originalSnapshot = cloneNoticeSnapshot(notice);
  const deferred = createDeferred();
  let requested = null;

  const pending = buildNoticeFolderChangeEvidence({
    notice,
    repository,
    folder,
    cacheRoot,
    compareRevisions: async (options) => {
      requested = options;
      return deferred.promise;
    },
  });

  reuseNoticeForNewerCommit(notice);

  deferred.resolve({
    complete: true,
    identities: {
      from: { ...requested.from, folder: "skills/beta/helper" },
      to: { ...requested.to, folder: "skills/beta/helper" },
    },
    added: ["wrong-folder.md"],
    removed: [],
    byteChanged: [],
    executableOnly: [],
    executableChanged: [],
  });

  const evidence = await pending;
  assertEvidenceMatchesOriginal(
    evidence,
    originalSnapshot,
    notice,
    "unavailable",
    "identity-mismatch",
  );
  assert.deepEqual(evidence.added, []);
});

test("leaves evidence intact when original notice is mutated only after return", async () => {
  const notice = makeMutableSkillNotice("helper", oldCommit, currentCommit, [
    "before-return",
  ]);
  const originalSnapshot = cloneNoticeSnapshot(notice);

  const evidence = await buildNoticeFolderChangeEvidence({
    notice,
    repository,
    folder,
    cacheRoot,
    compareRevisions: async ({ from, to }) => ({
      complete: true,
      identities: { from, to },
      added: ["file.md"],
      removed: [],
      byteChanged: [],
      executableOnly: [],
      executableChanged: [],
    }),
  });

  reuseNoticeForNewerCommit(notice);

  assertEvidenceMatchesOriginal(
    evidence,
    originalSnapshot,
    notice,
    "changed",
    null,
  );
});
