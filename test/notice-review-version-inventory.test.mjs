import test from "node:test";
import assert from "node:assert/strict";
import { buildNoticeReviewVersionInventory } from "../packages/picker/src/notice-review-version-inventory.ts";

function notice(name, previousVersion, currentVersion, changesUrl = null) {
  return {
    kind: name.startsWith("tool") ? "tool" : "skill",
    name,
    server: name.startsWith("tool") ? "local-server" : null,
    previousVersion,
    currentVersion,
    changesUrl,
    changedFields: [],
    text: `${name} changed`,
  };
}

test("matches full commit IDs and tool fingerprints by direction in review order", () => {
  const repeated = "a".repeat(64);
  const sameVisiblePrefix = "123456789abc" + "1".repeat(52);
  const otherSameVisiblePrefix = "123456789abc" + "2".repeat(52);
  const shared = "sha256:" + "b".repeat(64);
  const first = notice(
    "first skill",
    repeated,
    "c".repeat(40),
    "https://github.com/acme/one/compare/" + repeated + "..." + "c".repeat(40),
  );
  const second = notice("tool inspect", shared, "sha256:" + "d".repeat(64));
  const third = notice("third skill", "e".repeat(40), repeated);
  const fourth = notice("tool publish", "sha256:" + "f".repeat(64), shared);
  const fifth = notice("prefix match", sameVisiblePrefix, "9".repeat(40));
  const sixth = notice(
    "prefix neighbor",
    otherSameVisiblePrefix,
    "8".repeat(40),
  );
  const review = [first, second, third, fourth, fifth, sixth];

  const inventory = buildNoticeReviewVersionInventory(review, repeated);
  assert.strictEqual(inventory.review, review);
  assert.deepEqual(
    inventory.previousMatches.map((match) => match.notice),
    [first],
  );
  assert.deepEqual(
    inventory.currentMatches.map((match) => match.notice),
    [third],
  );
  assert.equal(inventory.previousMatches[0].changesUrl, first.changesUrl);

  const prefixMatches = buildNoticeReviewVersionInventory(
    review,
    sameVisiblePrefix,
  );
  assert.deepEqual(
    prefixMatches.previousMatches.map((match) => match.notice),
    [fifth],
  );
  assert.deepEqual(prefixMatches.currentMatches, []);

  const fingerprintMatches = buildNoticeReviewVersionInventory(review, shared);
  assert.deepEqual(
    fingerprintMatches.previousMatches.map((match) => match.notice),
    [second],
  );
  assert.deepEqual(
    fingerprintMatches.currentMatches.map((match) => match.notice),
    [fourth],
  );
  assert.equal(fingerprintMatches.previousMatches[0].changesUrl, null);
});

test("returns empty directional matches while retaining the complete review", () => {
  const review = [
    notice("one", "1".repeat(40), "2".repeat(40)),
    notice("two", "sha256:" + "3".repeat(64), "sha256:" + "4".repeat(64)),
  ];
  const inventory = buildNoticeReviewVersionInventory(review, "absent");

  assert.strictEqual(inventory.review, review);
  assert.deepEqual(inventory.previousMatches, []);
  assert.deepEqual(inventory.currentMatches, []);
});
