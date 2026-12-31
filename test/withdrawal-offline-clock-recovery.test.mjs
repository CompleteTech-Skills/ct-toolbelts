import assert from "node:assert/strict";
import test from "node:test";
import { createNoticeCacheReopen } from "../packages/core/src/notice-cache-reopen.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { withdrawalReviewScreen } from "../packages/picker/src/withdrawal-review-screen.ts";

const DAY = 24 * 60 * 60 * 1000;
const CHECKED_AT = "2026-12-30T10:00:00.000Z";
const ROLLED_BACK_TO = "2026-12-30T09:00:00.000Z";
const REASON = "A synthetic security issue was confirmed.";
const cachePath = "/synthetic/belt-notices.json";

function memoryFiles() {
  const values = new Map();
  let writes = 0;
  return {
    get writes() {
      return writes;
    },
    api: {
      async read(path) {
        return values.get(path) ?? null;
      },
      async replace(path, text) {
        writes += 1;
        values.set(path, text);
      },
      async withLock(_path, action) {
        return action();
      },
    },
  };
}

function makeList() {
  return {
    format_version: 1,
    generated_at: CHECKED_AT,
    notices: [
      {
        belt: "starter",
        version: "1.2.0",
        state: "withdrawn",
        reason: REASON,
        at: "2026-12-29T08:00:00.000Z",
      },
      {
        belt: "unrelated",
        version: null,
        state: "on-hold",
        reason: "A synthetic review is pending.",
        at: "2026-12-29T09:00:00.000Z",
      },
    ],
  };
}

function reviewInput(noticeCheck, beltName, version) {
  return {
    belt: {
      requestId: "request-1",
      name: beltName,
      description: "Synthetic belt details.",
      warning: describeScore(
        { display: "10", level: "good" },
        { estimate: false, personPresent: true },
      ),
      items: [],
    },
    beltName,
    version,
    noticeCheck,
  };
}

test("future saved check stays a warning offline until clock recovery and refresh", async () => {
  const storage = memoryFiles();
  let currentTime = new Date(CHECKED_AT);
  let supplierCalls = 0;
  const cache = (supplier) =>
    createNoticeCacheReopen({
      path: cachePath,
      files: storage.api,
      now: () => new Date(currentTime),
      maxAgeMs: DAY,
      supplier: () => {
        supplierCalls += 1;
        return supplier();
      },
    });

  const initialCache = cache(makeList);
  const normal = await initialCache.check({
    belt: "starter",
    version: "1.2.0",
  });
  assert.equal(normal.refreshed, true);
  assert.equal(normal.source, "supplier");
  assert.equal(normal.saved.checkedAt, CHECKED_AT);
  assert.equal(normal.noticeCheck.status, "warn");
  assert.equal(normal.noticeCheck.notice.reason, REASON);
  assert.equal(supplierCalls, 1);

  const unrelatedNormal = await initialCache.check({
    belt: "other-belt",
    version: "9.0.0",
  });
  assert.equal(unrelatedNormal.source, "cache");
  assert.equal(unrelatedNormal.noticeCheck.status, "clear");
  assert.equal(unrelatedNormal.noticeCheck.lastChecked, CHECKED_AT);

  currentTime = new Date(ROLLED_BACK_TO);
  const offlineCache = cache(() => {
    throw new Error("offline during clock rollback");
  });
  const offline = await offlineCache.check({
    belt: "starter",
    version: "1.2.0",
  });
  assert.equal(offline.refreshed, false);
  assert.equal(offline.source, "cache");
  assert.match(offline.refreshError, /offline during clock rollback/);
  assert.equal(offline.saved.checkedAt, CHECKED_AT);
  assert.equal(offline.noticeCheck.status, "warn");
  assert.equal(offline.noticeCheck.stale, true);
  assert.equal(offline.noticeCheck.lastChecked, CHECKED_AT);
  assert.equal(offline.noticeCheck.notice.reason, REASON);
  assert.match(offline.noticeCheck.text, /out of date/i);
  assert.equal(storage.writes, 1);

  const warningHtml = renderNodes(
    withdrawalReviewScreen(reviewInput(offline.noticeCheck, "starter", "1.2.0"))
      .body,
  );
  assert.match(warningHtml, /starter \(1\.2\.0\) is withdrawn/);
  assert.match(warningHtml, new RegExp(REASON));
  assert.match(warningHtml, new RegExp(`Last checked: ${CHECKED_AT}`));
  assert.match(warningHtml, /saved result is stale/i);

  const unrelatedOffline = await offlineCache.check({
    belt: "other-belt",
    version: "9.0.0",
  });
  assert.equal(unrelatedOffline.refreshed, false);
  assert.equal(unrelatedOffline.noticeCheck.status, "unknown");
  assert.equal(unrelatedOffline.noticeCheck.stale, true);
  assert.equal(unrelatedOffline.noticeCheck.lastChecked, CHECKED_AT);
  assert.match(unrelatedOffline.noticeCheck.text, /unknown/i);
  const uncertainHtml = renderNodes(
    withdrawalReviewScreen(
      reviewInput(unrelatedOffline.noticeCheck, "other-belt", "9.0.0"),
    ).body,
  );
  assert.match(uncertainHtml, new RegExp(`Last checked: ${CHECKED_AT}`));
  assert.doesNotMatch(uncertainHtml, /No withdrawn or on-hold notice/);
  assert.doesNotMatch(uncertainHtml, /Review notice and continue/);
  assert.equal(storage.writes, 1);

  currentTime = new Date(CHECKED_AT);
  const recoveredCache = cache(() => {
    throw new Error("fresh cache must be reused after recovery");
  });
  const recovered = await recoveredCache.check({
    belt: "starter",
    version: "1.2.0",
  });
  assert.equal(recovered.source, "cache");
  assert.equal(recovered.refreshed, false);
  assert.equal(recovered.refreshError, null);
  assert.equal(recovered.noticeCheck.status, "warn");
  assert.equal(recovered.noticeCheck.stale, false);
  assert.equal(recovered.noticeCheck.lastChecked, CHECKED_AT);
  assert.equal(recovered.noticeCheck.notice.reason, REASON);
  assert.equal(supplierCalls, 3);

  currentTime = new Date(Date.parse(CHECKED_AT) + DAY + 1);
  const refreshed = await cache(makeList).check({
    belt: "starter",
    version: "1.2.0",
  });
  assert.equal(refreshed.refreshed, true);
  assert.equal(refreshed.source, "supplier");
  assert.equal(refreshed.saved.checkedAt, currentTime.toISOString());
  assert.equal(refreshed.noticeCheck.status, "warn");
  assert.equal(refreshed.noticeCheck.stale, false);
  assert.equal(refreshed.noticeCheck.lastChecked, currentTime.toISOString());
  assert.equal(refreshed.noticeCheck.notice.reason, REASON);
  assert.equal(supplierCalls, 4);
  assert.equal(storage.writes, 2);
});
