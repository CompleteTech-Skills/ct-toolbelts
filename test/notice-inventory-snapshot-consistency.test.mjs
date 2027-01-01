import test from "node:test";
import assert from "node:assert/strict";
import { buildNoticeReviewVersionInventory } from "../packages/picker/src/notice-review-version-inventory.ts";
import { buildNoticeReviewVersionInventorySnapshot } from "../packages/picker/src/notice-inventory-snapshot.ts";

function skillNotice(name, previousVersion, currentVersion, changesUrl = null) {
  return {
    kind: "skill",
    name,
    server: null,
    previousVersion,
    currentVersion,
    changesUrl,
    changedFields: [],
    text: `${name} changed from ${previousVersion} to ${currentVersion}`,
  };
}

function toolNotice(
  name,
  server,
  previousVersion,
  currentVersion,
  changedFields = [],
) {
  return {
    kind: "tool",
    name,
    server,
    previousVersion,
    currentVersion,
    changesUrl: null,
    changedFields,
    text: `${name} on server ${server} changed`,
  };
}

test("snapshot stays internally consistent across notice edits, reversal, and reorder", () => {
  const sharedCommit = "a".repeat(40);
  const otherCommitOld = "b".repeat(40);
  const otherCommitNew = "c".repeat(40);
  const sharedFingerprint = "sha256:" + "d".repeat(64);
  const fpOld = "sha256:" + "e".repeat(64);
  const fpNew = "sha256:" + "f".repeat(64);

  const skillAsOldUrl = `https://github.com/acme/one/compare/${sharedCommit}...${otherCommitNew}`;
  const skillAsNewUrl = `https://github.com/acme/two/compare/${otherCommitOld}...${sharedCommit}`;

  const skillOld = skillNotice(
    "skill-old",
    sharedCommit,
    otherCommitNew,
    skillAsOldUrl,
  );
  const toolAlphaFields = ["description", "inputSchema"];
  const toolAlpha = toolNotice(
    "inspect",
    "alpha",
    sharedFingerprint,
    fpNew,
    toolAlphaFields,
  );
  const skillNew = skillNotice(
    "skill-new",
    otherCommitOld,
    sharedCommit,
    skillAsNewUrl,
  );
  const toolBetaFields = ["annotations.readOnlyHint"];
  const toolBeta = toolNotice(
    "publish",
    "beta",
    fpOld,
    sharedFingerprint,
    toolBetaFields,
  );

  const review = [skillOld, toolAlpha, skillNew, toolBeta];

  const commitBefore = buildNoticeReviewVersionInventorySnapshot(
    review,
    sharedCommit,
  );
  const fpBefore = buildNoticeReviewVersionInventorySnapshot(
    review,
    sharedFingerprint,
  );

  // Snapshot is distinct from input array and notices.
  assert.notStrictEqual(commitBefore.review, review);
  assert.notStrictEqual(commitBefore.review[0], skillOld);
  assert.notStrictEqual(commitBefore.review[1], toolAlpha);
  assert.notStrictEqual(commitBefore.review[1].changedFields, toolAlphaFields);

  // Matches and links derive from the captured snapshot.
  assert.deepEqual(
    commitBefore.previousMatches.map((m) => m.notice.name),
    ["skill-old"],
  );
  assert.deepEqual(
    commitBefore.currentMatches.map((m) => m.notice.name),
    ["skill-new"],
  );
  assert.strictEqual(
    commitBefore.previousMatches[0].notice,
    commitBefore.review[0],
  );
  assert.strictEqual(
    commitBefore.currentMatches[0].notice,
    commitBefore.review[2],
  );
  assert.equal(commitBefore.previousMatches[0].changesUrl, skillAsOldUrl);
  assert.equal(commitBefore.currentMatches[0].changesUrl, skillAsNewUrl);

  assert.deepEqual(
    fpBefore.previousMatches.map((m) => ({
      name: m.notice.name,
      server: m.notice.server,
    })),
    [{ name: "inspect", server: "alpha" }],
  );
  assert.deepEqual(
    fpBefore.currentMatches.map((m) => ({
      name: m.notice.name,
      server: m.notice.server,
    })),
    [{ name: "publish", server: "beta" }],
  );
  assert.strictEqual(fpBefore.previousMatches[0].notice, fpBefore.review[1]);
  assert.strictEqual(fpBefore.currentMatches[0].notice, fpBefore.review[3]);
  assert.equal(fpBefore.previousMatches[0].changesUrl, null);
  assert.equal(fpBefore.currentMatches[0].changesUrl, null);
  assert.deepEqual(fpBefore.previousMatches[0].notice.changedFields, [
    "description",
    "inputSchema",
  ]);
  assert.deepEqual(fpBefore.currentMatches[0].notice.changedFields, [
    "annotations.readOnlyHint",
  ]);

  // In-place mutation: reverse, reorder, mutate notices and changedFields.
  const swappedUrl = `https://github.com/acme/one/compare/${otherCommitNew}...${sharedCommit}`;
  skillOld.previousVersion = otherCommitNew;
  skillOld.currentVersion = sharedCommit;
  skillOld.changesUrl = swappedUrl;
  skillOld.text = "skill-old mutated";

  skillNew.previousVersion = "1".repeat(40);
  skillNew.currentVersion = "2".repeat(40);
  skillNew.changesUrl = `https://github.com/acme/two/compare/${"1".repeat(40)}...${"2".repeat(40)}`;
  skillNew.text = "skill-new mutated";

  toolAlpha.previousVersion = fpNew;
  toolAlpha.currentVersion = sharedFingerprint;
  toolAlpha.server = "gamma";
  toolAlphaFields.push("outputSchema");

  toolBeta.previousVersion = sharedFingerprint;
  toolBeta.currentVersion = fpOld;
  toolBeta.server = "delta";
  toolBetaFields.length = 0;

  review.reverse();
  // Reorder further: swap positions 0 and 2.
  const tmp = review[0];
  review[0] = review[2];
  review[2] = tmp;

  // Old commit snapshot remains readable and internally consistent.
  assert.deepEqual(
    commitBefore.review.map((n) => n.name),
    ["skill-old", "inspect", "skill-new", "publish"],
  );
  assert.equal(
    commitBefore.previousMatches[0].notice.previousVersion,
    sharedCommit,
  );
  assert.equal(
    commitBefore.previousMatches[0].notice.currentVersion,
    otherCommitNew,
  );
  assert.equal(
    commitBefore.previousMatches[0].notice.changesUrl,
    skillAsOldUrl,
  );
  assert.equal(commitBefore.previousMatches[0].changesUrl, skillAsOldUrl);
  assert.equal(
    commitBefore.currentMatches[0].notice.previousVersion,
    otherCommitOld,
  );
  assert.equal(
    commitBefore.currentMatches[0].notice.currentVersion,
    sharedCommit,
  );
  assert.equal(commitBefore.currentMatches[0].notice.changesUrl, skillAsNewUrl);
  assert.equal(commitBefore.currentMatches[0].changesUrl, skillAsNewUrl);
  assert.deepEqual(commitBefore.review[1].changedFields, [
    "description",
    "inputSchema",
  ]);
  assert.deepEqual(commitBefore.review[3].changedFields, [
    "annotations.readOnlyHint",
  ]);

  // Old fingerprint snapshot remains readable and internally consistent.
  assert.deepEqual(
    fpBefore.previousMatches.map((m) => ({
      name: m.notice.name,
      server: m.notice.server,
      changedFields: [...m.notice.changedFields],
    })),
    [
      {
        name: "inspect",
        server: "alpha",
        changedFields: ["description", "inputSchema"],
      },
    ],
  );
  assert.deepEqual(
    fpBefore.currentMatches.map((m) => ({
      name: m.notice.name,
      server: m.notice.server,
      changedFields: [...m.notice.changedFields],
    })),
    [
      {
        name: "publish",
        server: "beta",
        changedFields: ["annotations.readOnlyHint"],
      },
    ],
  );

  // New lookups reflect the mutated review order, versions, links, and fields.
  const commitAfter = buildNoticeReviewVersionInventorySnapshot(
    review,
    sharedCommit,
  );
  const fpAfter = buildNoticeReviewVersionInventorySnapshot(
    review,
    sharedFingerprint,
  );

  assert.deepEqual(
    commitAfter.review.map((n) => n.name),
    ["inspect", "skill-new", "publish", "skill-old"],
  );
  assert.deepEqual(commitAfter.previousMatches, []);
  assert.deepEqual(
    commitAfter.currentMatches.map((m) => m.notice.name),
    ["skill-old"],
  );
  assert.equal(commitAfter.currentMatches[0].changesUrl, swappedUrl);
  assert.strictEqual(
    commitAfter.currentMatches[0].notice,
    commitAfter.review[3],
  );

  assert.deepEqual(
    fpAfter.previousMatches.map((m) => ({
      name: m.notice.name,
      server: m.notice.server,
      changedFields: [...m.notice.changedFields],
    })),
    [{ name: "publish", server: "delta", changedFields: [] }],
  );
  assert.deepEqual(
    fpAfter.currentMatches.map((m) => ({
      name: m.notice.name,
      server: m.notice.server,
      changedFields: [...m.notice.changedFields],
    })),
    [
      {
        name: "inspect",
        server: "gamma",
        changedFields: ["description", "inputSchema", "outputSchema"],
      },
    ],
  );
});

test("returned snapshot objects and arrays are frozen", () => {
  const commit = "1".repeat(40);
  const review = [
    skillNotice(
      "frozen-skill",
      commit,
      "2".repeat(40),
      `https://github.com/acme/repo/compare/${commit}...${"2".repeat(40)}`,
    ),
    toolNotice(
      "frozen-tool",
      "srv",
      "sha256:" + "3".repeat(64),
      "sha256:" + "4".repeat(64),
      ["name"],
    ),
  ];
  const snapshot = buildNoticeReviewVersionInventorySnapshot(review, commit);

  assert.equal(Object.isFrozen(snapshot), true);
  assert.equal(Object.isFrozen(snapshot.review), true);
  assert.equal(Object.isFrozen(snapshot.previousMatches), true);
  assert.equal(Object.isFrozen(snapshot.currentMatches), true);
  assert.equal(Object.isFrozen(snapshot.previousMatches[0]), true);
  assert.equal(Object.isFrozen(snapshot.review[0]), true);
  assert.equal(Object.isFrozen(snapshot.review[1].changedFields), true);

  assert.throws(() => {
    snapshot.review[0].changesUrl = null;
  }, TypeError);
  assert.throws(() => {
    snapshot.review[1].changedFields.push("extra");
  }, TypeError);
});

test("absent version retains frozen review snapshot while returning empty matches", () => {
  const review = [
    skillNotice("one", "1".repeat(40), "2".repeat(40)),
    toolNotice(
      "two",
      "srv",
      "sha256:" + "3".repeat(64),
      "sha256:" + "4".repeat(64),
      ["description"],
    ),
  ];
  const snapshot = buildNoticeReviewVersionInventorySnapshot(review, "absent");

  review.reverse();
  review[0].name = "mutated";

  assert.deepEqual(snapshot.previousMatches, []);
  assert.deepEqual(snapshot.currentMatches, []);
  assert.deepEqual(
    snapshot.review.map((n) => n.name),
    ["one", "two"],
  );
  assert.deepEqual(snapshot.review[1].changedFields, ["description"]);
});

test("preserves the original reference contract of buildNoticeReviewVersionInventory", () => {
  const commit = "a".repeat(40);
  const entry = skillNotice(
    "ref-skill",
    commit,
    "b".repeat(40),
    `https://github.com/acme/ref/compare/${commit}...${"b".repeat(40)}`,
  );
  const review = [entry];

  const direct = buildNoticeReviewVersionInventory(review, commit);
  assert.strictEqual(direct.review, review);
  assert.strictEqual(direct.previousMatches[0].notice, entry);
  assert.strictEqual(direct.previousMatches[0].changesUrl, entry.changesUrl);
});

test("handles aliased notice references independently in the snapshot", () => {
  const shared = "c".repeat(40);
  const reused = skillNotice(
    "reused-skill",
    shared,
    "d".repeat(40),
    `https://github.com/acme/reused/compare/${shared}...${"d".repeat(40)}`,
  );
  const review = [reused, reused];

  const snapshot = buildNoticeReviewVersionInventorySnapshot(review, shared);
  reused.previousVersion = "e".repeat(40);
  reused.changesUrl = null;

  assert.equal(snapshot.previousMatches.length, 2);
  assert.notStrictEqual(snapshot.review[0], reused);
  assert.notStrictEqual(snapshot.review[1], reused);
  assert.strictEqual(snapshot.previousMatches[0].notice, snapshot.review[0]);
  assert.strictEqual(snapshot.previousMatches[1].notice, snapshot.review[1]);
  assert.equal(snapshot.previousMatches[0].notice.previousVersion, shared);
  assert.equal(snapshot.previousMatches[1].notice.previousVersion, shared);
  assert.equal(
    snapshot.previousMatches[0].changesUrl,
    `https://github.com/acme/reused/compare/${shared}...${"d".repeat(40)}`,
  );
});
