import assert from "node:assert/strict";
import test from "node:test";
import { createNoticeCacheReopen } from "../packages/core/src/notice-cache-reopen.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import {
  readWithdrawalReviewAction,
  withdrawalReviewScreen,
} from "../packages/picker/src/withdrawal-review-screen.ts";

const HOUR = 60 * 60 * 1000;
const MAX_AGE = 24 * HOUR;
const CHECKED_AT = "2026-12-20T08:00:00.000Z";
const RETURNED_AT = "2026-12-21T09:00:00.000Z";
const VERSION_REASON = "A synthetic issue affects version 1.2.0.";
const GENERAL_REASON = "A synthetic review applies to every version.";
const CACHE_PATH = "/synthetic/offline-return/notices.json";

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

function makeClock(initial) {
  let current = Date.parse(initial);
  return {
    now: () => new Date(current),
    set(value) {
      current = Date.parse(value);
    },
  };
}

function noticeList(notices, generatedAt) {
  return { format_version: 1, generated_at: generatedAt, notices };
}

const versionNotice = {
  belt: "site-check",
  version: "1.2.0",
  state: "withdrawn",
  reason: VERSION_REASON,
  at: "2026-12-19T08:00:00.000Z",
};

const generalNotice = {
  belt: "release-kit",
  version: null,
  state: "on-hold",
  reason: GENERAL_REASON,
  at: "2026-12-19T09:00:00.000Z",
};

function reviewInput(beltName, version, noticeCheck) {
  return {
    belt: {
      requestId: `request-${beltName}`,
      name: beltName,
      description: "Synthetic local belt.",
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

function pageFor(input) {
  return renderNodes(withdrawalReviewScreen(input).body);
}

test("offline return keeps each warning and decision until a successful refreshed list lifts one", async () => {
  const files = memoryFiles();
  const clock = makeClock(CHECKED_AT);
  let supplierCalls = 0;

  const cache = (supplier) =>
    createNoticeCacheReopen({
      path: CACHE_PATH,
      files: files.api,
      now: clock.now,
      maxAgeMs: MAX_AGE,
      supplier: () => {
        supplierCalls += 1;
        return supplier();
      },
    });

  const initial = cache(() =>
    noticeList([versionNotice, generalNotice], CHECKED_AT),
  );
  const firstBelt = await initial.check({
    belt: "site-check",
    version: "1.2.0",
  });
  const secondBelt = await initial.check({
    belt: "release-kit",
    version: "3.0.0",
  });
  assert.equal(firstBelt.noticeCheck.notice.reason, VERSION_REASON);
  assert.equal(secondBelt.noticeCheck.notice.reason, GENERAL_REASON);
  assert.equal(supplierCalls, 1);

  clock.set(RETURNED_AT);
  const offline = cache(() => {
    throw new Error("connection unavailable");
  });
  const offlineFirst = await offline.check({
    belt: "site-check",
    version: "1.2.0",
  });
  const offlineSecond = await offline.check({
    belt: "release-kit",
    version: "3.0.0",
  });

  for (const result of [offlineFirst, offlineSecond]) {
    assert.equal(result.refreshed, false);
    assert.equal(result.source, "cache");
    assert.match(result.refreshError, /connection unavailable/);
    assert.equal(result.noticeCheck.status, "warn");
    assert.equal(result.noticeCheck.stale, true);
    assert.equal(result.noticeCheck.lastChecked, CHECKED_AT);
    assert.equal(result.noticeCheck.needsPerson, true);
  }
  assert.equal(offlineFirst.noticeCheck.notice.reason, VERSION_REASON);
  assert.equal(offlineSecond.noticeCheck.notice.reason, GENERAL_REASON);

  const firstInput = reviewInput(
    "site-check",
    "1.2.0",
    offlineFirst.noticeCheck,
  );
  const secondInput = reviewInput(
    "release-kit",
    "3.0.0",
    offlineSecond.noticeCheck,
  );
  assert.match(
    pageFor(firstInput),
    /Last checked: 2026-12-20T08:00:00\.000Z \(saved result is stale\)/,
  );
  assert.match(pageFor(firstInput), new RegExp(VERSION_REASON));
  assert.match(
    pageFor(secondInput),
    /Last checked: 2026-12-20T08:00:00\.000Z \(saved result is stale\)/,
  );
  assert.match(pageFor(secondInput), new RegExp(GENERAL_REASON));

  for (const input of [firstInput, secondInput]) {
    const continued = readWithdrawalReviewAction(
      {
        action: ["review-notice"],
        request: [input.belt.requestId],
      },
      input,
    );
    assert.equal(continued.stage, "belt");
    assert.match(
      renderNodes(continued.view.body),
      /ordinary load checks still apply/,
    );
    const cancelled = readWithdrawalReviewAction(
      {
        action: ["cancel-notice"],
        request: [input.belt.requestId],
      },
      input,
    );
    assert.equal(cancelled.stage, "cancelled");
  }
  assert.equal(files.writes, 1);

  clock.set("2026-12-22T12:00:00.000Z");
  const refreshedAt = clock.now().toISOString();
  const returned = await cache(() =>
    noticeList([versionNotice], refreshedAt),
  ).check({ belt: "release-kit", version: "3.0.0" });
  assert.equal(returned.refreshed, true);
  assert.equal(returned.source, "supplier");
  assert.equal(returned.saved.checkedAt, refreshedAt);
  assert.equal(returned.noticeCheck.status, "clear");
  assert.equal(returned.noticeCheck.lastChecked, refreshedAt);

  const stillWithdrawn = await cache(() => {
    throw new Error("fresh cache should be reused");
  }).check({ belt: "site-check", version: "1.2.0" });
  assert.equal(stillWithdrawn.refreshed, false);
  assert.equal(stillWithdrawn.noticeCheck.status, "warn");
  assert.equal(stillWithdrawn.noticeCheck.notice.reason, VERSION_REASON);
  assert.equal(stillWithdrawn.noticeCheck.lastChecked, refreshedAt);
  assert.match(
    pageFor(reviewInput("site-check", "1.2.0", stillWithdrawn.noticeCheck)),
    new RegExp(`Last checked: ${refreshedAt}`),
  );

  const liftedInput = reviewInput("release-kit", "3.0.0", returned.noticeCheck);
  const liftedPage = withdrawalReviewScreen(liftedInput);
  assert.equal(liftedPage.stage, "belt");
  assert.match(renderNodes(liftedPage.body), /No withdrawn or on-hold notice/);
  assert.equal(
    readWithdrawalReviewAction(
      { action: ["review-notice"], request: [liftedInput.belt.requestId] },
      liftedInput,
    ).stage,
    "belt",
  );
  assert.equal(supplierCalls, 4);
  assert.equal(files.writes, 2);
});
