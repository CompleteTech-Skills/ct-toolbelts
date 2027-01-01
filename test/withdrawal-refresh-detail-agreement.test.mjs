import assert from "node:assert/strict";
import test from "node:test";
import { createNoticeCacheReopen } from "../packages/core/src/notice-cache-reopen.ts";
import { libraryNoticeOverview } from "../packages/picker/src/library-notice-overview.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { withdrawalLibraryRefreshDiff } from "../packages/picker/src/withdrawal-library-refresh-diff.ts";
import { withdrawalReviewPage } from "../packages/picker/src/withdrawal-review-page.ts";

const HOUR = 60 * 60 * 1000;
const MAX_AGE = 24 * HOUR;
const CHECKED_BEFORE = "2026-12-20T08:00:00.000Z";
const AFTER_EXPIRY = "2026-12-21T08:00:00.001Z";
const REFRESHED_AT = "2026-12-21T08:05:00.000Z";
const CACHE_PATH = "/synthetic/withdrawal-refresh-detail/notices.json";
const BELT = "refresh-detail-belt";
const FIRST_VERSION = "1.0.0";
const SECOND_VERSION = "2.0.0";
const FIRST_REASON = "Synthetic withdrawal for the first version.";
const SECOND_REASON = "Synthetic withdrawal for the second version.";

function memoryFiles() {
  const values = new Map();
  return {
    api: {
      async read(path) {
        return values.get(path) ?? null;
      },
      async replace(path, text) {
        values.set(path, text);
      },
      async withLock(_path, action) {
        return action();
      },
    },
  };
}

function entry(id, source, version) {
  return {
    id,
    source,
    beltName: BELT,
    version,
    belt: {
      requestId: `request-${id}`,
      name: BELT,
      description: "Synthetic fixture belt.",
      warning: describeScore(
        { display: "10", level: "good" },
        { estimate: false, personPresent: true },
      ),
      items: [],
    },
  };
}

function noticeList(generatedAt, version, reason) {
  return {
    format_version: 1,
    generated_at: generatedAt,
    notices: [
      {
        belt: BELT,
        version,
        state: "withdrawn",
        reason,
        at: generatedAt,
      },
    ],
  };
}

function overview(entries, saved, now) {
  return libraryNoticeOverview({ entries, saved, now, maxAgeMs: MAX_AGE });
}

test("refresh diff and detail return stay bound to each local copy", async () => {
  const files = memoryFiles();
  let now = new Date(CHECKED_BEFORE);
  const entries = [
    entry("saved-first-version", "saved", FIRST_VERSION),
    entry("imported-second-version", "imported", SECOND_VERSION),
    entry("saved-second-copy", "saved", FIRST_VERSION),
  ];
  const cache = (supplier) =>
    createNoticeCacheReopen({
      path: CACHE_PATH,
      files: files.api,
      now: () => now,
      maxAgeMs: MAX_AGE,
      supplier,
    });

  const seeded = await cache(() =>
    noticeList(CHECKED_BEFORE, FIRST_VERSION, FIRST_REASON),
  ).check({ belt: BELT, version: FIRST_VERSION });
  assert.equal(seeded.refreshed, true);
  assert.equal(seeded.saved?.checkedAt, CHECKED_BEFORE);
  const previous = overview(entries, seeded.saved, now);
  assert.deepEqual(
    previous.rows.map((row) => [
      row.id,
      row.source,
      row.version,
      row.noticeCheck.status,
    ]),
    [
      ["saved-first-version", "saved", FIRST_VERSION, "warn"],
      ["imported-second-version", "imported", SECOND_VERSION, "clear"],
      ["saved-second-copy", "saved", FIRST_VERSION, "warn"],
    ],
  );
  assert.deepEqual(
    previous.rows
      .filter((row) => row.noticeCheck.status === "warn")
      .map((row) => row.noticeCheck.notice.reason),
    [FIRST_REASON, FIRST_REASON],
  );

  now = new Date(AFTER_EXPIRY);
  const failedPage = await withdrawalReviewPage(
    {
      entries,
      cache: cache(() => {
        throw new Error("fixture refresh unavailable");
      }),
      now,
      maxAgeMs: MAX_AGE,
    },
    { action: ["open-notice-review"], entry: ["saved-second-copy"] },
  );
  assert.equal(failedPage.stage, "notice-review");
  assert.equal(failedPage.entryId, "saved-second-copy");
  assert.match(renderNodes(failedPage.body), new RegExp(FIRST_REASON));
  assert.match(
    renderNodes(failedPage.body),
    /Last checked: 2026-12-20T08:00:00\.000Z \(saved result is stale\)/,
  );

  const failedOverview = await withdrawalReviewPage({
    entries,
    cache: cache(() => {
      throw new Error("fixture refresh unavailable");
    }),
    now,
    maxAgeMs: MAX_AGE,
  });
  assert.equal(failedOverview.stage, "overview");
  const failedDiff = withdrawalLibraryRefreshDiff({
    previous,
    current: failedOverview,
    refresh: "failed",
  });
  assert.deepEqual(
    failedDiff.uncertain.map((row) => row.id),
    ["saved-first-version", "imported-second-version", "saved-second-copy"],
  );
  assert.deepEqual(failedDiff.newlyWarned, []);
  assert.deepEqual(failedDiff.noLongerPresent, []);
  assert.deepEqual(
    failedDiff.rows.map((row) => [
      row.id,
      row.current.noticeCheck.status,
      row.current.noticeCheck.lastChecked,
      row.current.noticeCheck.notice?.reason ?? null,
    ]),
    [
      ["saved-first-version", "warn", CHECKED_BEFORE, FIRST_REASON],
      ["imported-second-version", "unknown", CHECKED_BEFORE, null],
      ["saved-second-copy", "warn", CHECKED_BEFORE, FIRST_REASON],
    ],
  );
  assert.ok(
    failedDiff.uncertain.every((row) => /refresh failed/i.test(row.message)),
  );

  const refreshedPage = await withdrawalReviewPage(
    {
      entries,
      cache: cache(() => {
        now = new Date(REFRESHED_AT);
        return noticeList(REFRESHED_AT, SECOND_VERSION, SECOND_REASON);
      }),
      now,
      maxAgeMs: MAX_AGE,
    },
    { action: ["open-notice-review"], entry: ["imported-second-version"] },
  );
  assert.equal(refreshedPage.stage, "notice-review");
  assert.equal(refreshedPage.entryId, "imported-second-version");
  assert.match(renderNodes(refreshedPage.body), new RegExp(SECOND_REASON));
  assert.doesNotMatch(
    renderNodes(refreshedPage.body),
    new RegExp(FIRST_REASON),
  );
  assert.match(renderNodes(refreshedPage.body), new RegExp(REFRESHED_AT));

  const current = await withdrawalReviewPage(
    {
      entries,
      cache: cache(() => {
        throw new Error("fresh fixture cache must be reused");
      }),
      now,
      maxAgeMs: MAX_AGE,
    },
    { action: ["back-to-overview"] },
  );
  assert.equal(current.stage, "overview");
  const successfulDiff = withdrawalLibraryRefreshDiff({
    previous: failedOverview,
    current,
    refresh: "succeeded",
  });
  assert.deepEqual(
    successfulDiff.newlyWarned.map((row) => row.id),
    ["imported-second-version"],
  );
  assert.deepEqual(
    successfulDiff.noLongerPresent.map((row) => row.id),
    ["saved-first-version", "saved-second-copy"],
  );
  assert.deepEqual(successfulDiff.uncertain, []);
  assert.deepEqual(
    successfulDiff.rows.map((row) => [
      row.id,
      row.source,
      row.version,
      row.current.noticeCheck.status,
      row.current.noticeCheck.lastChecked,
      row.current.noticeCheck.notice?.reason ?? null,
    ]),
    [
      [
        "saved-first-version",
        "saved",
        FIRST_VERSION,
        "clear",
        REFRESHED_AT,
        null,
      ],
      [
        "imported-second-version",
        "imported",
        SECOND_VERSION,
        "warn",
        REFRESHED_AT,
        SECOND_REASON,
      ],
      [
        "saved-second-copy",
        "saved",
        FIRST_VERSION,
        "clear",
        REFRESHED_AT,
        null,
      ],
    ],
  );
  assert.deepEqual(
    current.rows.map((row) => row.id),
    ["saved-first-version", "imported-second-version", "saved-second-copy"],
  );
  assert.match(renderNodes(current.body), new RegExp(SECOND_REASON));
  assert.doesNotMatch(renderNodes(current.body), new RegExp(FIRST_REASON));
});
