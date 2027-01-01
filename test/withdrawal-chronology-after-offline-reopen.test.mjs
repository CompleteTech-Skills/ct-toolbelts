import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import {
  needsRefresh,
  readBeltNotices,
} from "../packages/core/src/belt-notices.ts";
import { createNoticeCacheReopen } from "../packages/core/src/notice-cache-reopen.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { withdrawalDateChronology } from "../packages/picker/src/withdrawal-date-disclosure.ts";
import {
  readWithdrawalReviewAction,
  withdrawalReviewScreen,
} from "../packages/picker/src/withdrawal-review-screen.ts";

const HOUR_MS = 60 * 60 * 1000;
const MAX_AGE_MS = 24 * HOUR_MS;
const WITHDRAWN_BELT = "site-check";
const WITHDRAWN_VERSION = "1.4.2";
const UNRELATED_BELT = "docs-helper";
const UNRELATED_VERSION = "2.1.0";
const WITHDRAWN_REASON =
  "A synthetic issue affects site-check version 1.4.2 only.";
const CACHE_PATH = resolve(
  "synthetic",
  "withdrawal-chronology-after-offline-reopen",
  "notices.json",
);

function memoryFiles() {
  const entries = new Map();
  let writes = 0;
  return {
    get writes() {
      return writes;
    },
    api: {
      async read(path) {
        return entries.get(path) ?? null;
      },
      async replace(path, value) {
        writes += 1;
        entries.set(path, value);
      },
      async withLock(_path, action) {
        return action();
      },
    },
  };
}

function makeClock(initialIso) {
  let current = Date.parse(initialIso);
  return {
    now: () => new Date(current),
    set(value) {
      current = typeof value === "number" ? value : Date.parse(value);
    },
  };
}

function makeNoticeList(issuedAt, generatedAt) {
  return readBeltNotices({
    format_version: 1,
    generated_at: generatedAt,
    notices: [
      {
        belt: WITHDRAWN_BELT,
        version: WITHDRAWN_VERSION,
        state: "withdrawn",
        reason: WITHDRAWN_REASON,
        at: issuedAt,
      },
    ],
  });
}

function makeReviewInput(beltName, version, noticeCheck) {
  return {
    belt: {
      requestId: `request-${beltName}-${version}`,
      name: beltName,
      description: "Synthetic offline belt entry.",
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

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function chronologyEntriesFor(cacheResult) {
  assert.ok(cacheResult.saved !== null);
  assert.ok(cacheResult.noticeCheck.notice !== null);
  return withdrawalDateChronology({
    notice: cacheResult.noticeCheck.notice,
    sourceList: cacheResult.saved.list,
    noticeCheck: cacheResult.noticeCheck,
  });
}

test("cached withdrawal preserves original dates across freshness boundary when reopened offline", async () => {
  const issuedAt = "2026-12-18T06:15:00.000Z";
  const generatedAt = "2026-12-19T11:30:00.000Z";
  const checkedAt = "2026-12-20T08:45:00.000Z";
  const checkedMs = Date.parse(checkedAt);
  const boundaryIso = new Date(checkedMs + MAX_AGE_MS).toISOString();
  const pastBoundaryIso = new Date(checkedMs + MAX_AGE_MS + 1).toISOString();
  const laterOfflineIso = new Date(
    checkedMs + MAX_AGE_MS + 2 * HOUR_MS,
  ).toISOString();

  const files = memoryFiles();
  const clock = makeClock(checkedAt);
  let supplierCalls = 0;

  const openCache = (supplier) =>
    createNoticeCacheReopen({
      path: CACHE_PATH,
      files: files.api,
      now: clock.now,
      maxAgeMs: MAX_AGE_MS,
      supplier: () => {
        supplierCalls += 1;
        return supplier();
      },
    });

  // Step 1: Initial load from injected offline supplier.
  const initial = await openCache(() =>
    makeNoticeList(issuedAt, generatedAt),
  ).check({ belt: WITHDRAWN_BELT, version: WITHDRAWN_VERSION });

  assert.equal(initial.refreshed, true);
  assert.equal(initial.source, "supplier");
  assert.equal(initial.refreshError, null);
  assert.equal(initial.saved.checkedAt, checkedAt);
  assert.equal(initial.noticeCheck.status, "warn");
  assert.equal(initial.noticeCheck.stale, false);
  assert.equal(initial.noticeCheck.needsPerson, true);
  assert.equal(initial.noticeCheck.lastChecked, checkedAt);
  assert.equal(supplierCalls, 1);
  assert.equal(files.writes, 1);

  const initialChronology = chronologyEntriesFor(initial);
  assert.deepEqual(
    initialChronology.map(({ meaning, label, date }) => [meaning, label, date]),
    [
      ["notice-issued", "Notice issued", issuedAt],
      ["list-generated", "List generated", generatedAt],
      ["last-checked", "Last checked", checkedAt],
    ],
  );

  const initialScreen = withdrawalReviewScreen(
    makeReviewInput(WITHDRAWN_BELT, WITHDRAWN_VERSION, initial.noticeCheck),
  );
  assert.equal(initialScreen.stage, "notice-review");
  const initialHtml = renderNodes(initialScreen.body);
  assert.match(
    initialHtml,
    new RegExp(
      `${WITHDRAWN_BELT} \\(${escapeRegExp(WITHDRAWN_VERSION)}\\) is withdrawn`,
    ),
  );
  assert.match(initialHtml, new RegExp(escapeRegExp(WITHDRAWN_REASON)));
  assert.match(
    initialHtml,
    new RegExp(`Notice issued: ${escapeRegExp(issuedAt)}`),
  );
  assert.match(
    initialHtml,
    new RegExp(`Last checked: ${escapeRegExp(checkedAt)}`),
  );
  assert.doesNotMatch(initialHtml, /saved result is stale/);

  // Step 2: Inclusive freshness boundary (still fresh, cache reused offline).
  clock.set(boundaryIso);
  assert.equal(needsRefresh(initial.saved, clock.now(), MAX_AGE_MS), false);

  const atBoundary = await openCache(() => {
    throw new Error("fresh cache must be reused at boundary");
  }).check({ belt: WITHDRAWN_BELT, version: WITHDRAWN_VERSION });

  assert.equal(atBoundary.refreshed, false);
  assert.equal(atBoundary.source, "cache");
  assert.equal(atBoundary.refreshError, null);
  assert.equal(atBoundary.saved.checkedAt, checkedAt);
  assert.equal(atBoundary.noticeCheck.status, "warn");
  assert.equal(atBoundary.noticeCheck.stale, false);
  assert.equal(atBoundary.noticeCheck.lastChecked, checkedAt);
  assert.notEqual(atBoundary.noticeCheck.lastChecked, boundaryIso);
  assert.equal(supplierCalls, 1);
  assert.equal(files.writes, 1);
  assert.deepEqual(chronologyEntriesFor(atBoundary), initialChronology);

  const boundaryScreen = withdrawalReviewScreen(
    makeReviewInput(WITHDRAWN_BELT, WITHDRAWN_VERSION, atBoundary.noticeCheck),
  );
  assert.equal(boundaryScreen.stage, "notice-review");
  const boundaryHtml = renderNodes(boundaryScreen.body);
  assert.match(
    boundaryHtml,
    new RegExp(`Notice issued: ${escapeRegExp(issuedAt)}`),
  );
  assert.match(
    boundaryHtml,
    new RegExp(`Last checked: ${escapeRegExp(checkedAt)}`),
  );
  assert.doesNotMatch(boundaryHtml, /saved result is stale/);
  assert.doesNotMatch(boundaryHtml, new RegExp(escapeRegExp(boundaryIso)));

  // Step 3: One millisecond past the freshness limit, offline failure preserves dates.
  clock.set(pastBoundaryIso);
  assert.equal(needsRefresh(initial.saved, clock.now(), MAX_AGE_MS), true);

  const pastBoundary = await openCache(() => {
    throw new Error("connection unavailable");
  }).check({ belt: WITHDRAWN_BELT, version: WITHDRAWN_VERSION });

  assert.equal(pastBoundary.refreshed, false);
  assert.equal(pastBoundary.source, "cache");
  assert.match(pastBoundary.refreshError, /connection unavailable/);
  assert.equal(pastBoundary.saved.checkedAt, checkedAt);
  assert.equal(pastBoundary.saved.list.generated_at, generatedAt);
  assert.equal(pastBoundary.noticeCheck.status, "warn");
  assert.equal(pastBoundary.noticeCheck.stale, true);
  assert.equal(pastBoundary.noticeCheck.needsPerson, true);
  assert.equal(pastBoundary.noticeCheck.notice.at, issuedAt);
  assert.equal(pastBoundary.noticeCheck.notice.version, WITHDRAWN_VERSION);
  assert.equal(pastBoundary.noticeCheck.notice.reason, WITHDRAWN_REASON);
  assert.equal(pastBoundary.noticeCheck.lastChecked, checkedAt);
  assert.notEqual(pastBoundary.noticeCheck.lastChecked, pastBoundaryIso);
  assert.equal(supplierCalls, 2);
  assert.equal(files.writes, 1);

  assert.deepEqual(chronologyEntriesFor(pastBoundary), initialChronology);

  const pastBoundaryInput = makeReviewInput(
    WITHDRAWN_BELT,
    WITHDRAWN_VERSION,
    pastBoundary.noticeCheck,
  );
  const pastBoundaryScreen = withdrawalReviewScreen(pastBoundaryInput);
  assert.equal(pastBoundaryScreen.stage, "notice-review");
  const pastBoundaryHtml = renderNodes(pastBoundaryScreen.body);
  assert.match(
    pastBoundaryHtml,
    new RegExp(
      `${WITHDRAWN_BELT} \\(${escapeRegExp(WITHDRAWN_VERSION)}\\) is withdrawn`,
    ),
  );
  assert.match(pastBoundaryHtml, new RegExp(escapeRegExp(WITHDRAWN_REASON)));
  assert.match(
    pastBoundaryHtml,
    new RegExp(`Notice issued: ${escapeRegExp(issuedAt)}`),
  );
  assert.match(
    pastBoundaryHtml,
    new RegExp(
      `Last checked: ${escapeRegExp(checkedAt)} \\(saved result is stale\\)`,
    ),
  );
  assert.doesNotMatch(
    pastBoundaryHtml,
    new RegExp(escapeRegExp(pastBoundaryIso)),
  );

  // Step 4: Reopen hours later still offline; dates stay pinned to original values.
  clock.set(laterOfflineIso);
  const laterOffline = await openCache(() => {
    throw new Error("still offline");
  }).check({ belt: WITHDRAWN_BELT, version: WITHDRAWN_VERSION });

  assert.equal(laterOffline.refreshed, false);
  assert.equal(laterOffline.source, "cache");
  assert.equal(laterOffline.noticeCheck.stale, true);
  assert.equal(laterOffline.noticeCheck.lastChecked, checkedAt);
  assert.notEqual(laterOffline.noticeCheck.lastChecked, laterOfflineIso);
  assert.deepEqual(chronologyEntriesFor(laterOffline), initialChronology);

  const laterInput = makeReviewInput(
    WITHDRAWN_BELT,
    WITHDRAWN_VERSION,
    laterOffline.noticeCheck,
  );
  const laterHtml = renderNodes(withdrawalReviewScreen(laterInput).body);
  assert.match(
    laterHtml,
    new RegExp(`Notice issued: ${escapeRegExp(issuedAt)}`),
  );
  assert.match(
    laterHtml,
    new RegExp(
      `Last checked: ${escapeRegExp(checkedAt)} \\(saved result is stale\\)`,
    ),
  );
  assert.doesNotMatch(laterHtml, new RegExp(escapeRegExp(laterOfflineIso)));

  // Exercise existing user choices as returned actions only (no publish or enforce).
  const wrongRequest = readWithdrawalReviewAction(
    { action: ["review-notice"], request: ["wrong-request-id"] },
    laterInput,
  );
  assert.equal(wrongRequest.stage, "notice-review");

  const continued = readWithdrawalReviewAction(
    { action: ["review-notice"], request: [laterInput.belt.requestId] },
    laterInput,
  );
  assert.equal(continued.stage, "belt");
  const continuedHtml = renderNodes(continued.view.body);
  assert.match(continuedHtml, /ordinary load checks still apply/);
  assert.match(continuedHtml, new RegExp(escapeRegExp(WITHDRAWN_REASON)));
  assert.match(
    continuedHtml,
    new RegExp(`Last checked: ${escapeRegExp(checkedAt)}`),
  );

  const cancelled = readWithdrawalReviewAction(
    { action: ["cancel-notice"], request: [laterInput.belt.requestId] },
    laterInput,
  );
  assert.equal(cancelled.stage, "cancelled");
  assert.match(
    renderNodes(cancelled.view.body),
    /Cancelled\. The belt was not loaded\./,
  );
  assert.equal(files.writes, 1);
});

test("unrelated belt receives no withdrawal warning when cache is fresh or stale offline", async () => {
  const issuedAt = "2026-12-18T06:15:00.000Z";
  const generatedAt = "2026-12-19T11:30:00.000Z";
  const checkedAt = "2026-12-20T08:45:00.000Z";
  const files = memoryFiles();
  const clock = makeClock(checkedAt);

  const openCache = (supplier) =>
    createNoticeCacheReopen({
      path: CACHE_PATH,
      files: files.api,
      now: clock.now,
      maxAgeMs: MAX_AGE_MS,
      supplier,
    });

  const freshUnrelated = await openCache(() =>
    makeNoticeList(issuedAt, generatedAt),
  ).check({ belt: UNRELATED_BELT, version: UNRELATED_VERSION });

  assert.equal(freshUnrelated.noticeCheck.status, "clear");
  assert.equal(freshUnrelated.noticeCheck.notice, null);
  assert.equal(freshUnrelated.noticeCheck.needsPerson, false);
  assert.equal(freshUnrelated.noticeCheck.stale, false);
  assert.equal(freshUnrelated.noticeCheck.lastChecked, checkedAt);

  const freshScreen = withdrawalReviewScreen(
    makeReviewInput(
      UNRELATED_BELT,
      UNRELATED_VERSION,
      freshUnrelated.noticeCheck,
    ),
  );
  assert.equal(freshScreen.stage, "belt");
  const freshHtml = renderNodes(freshScreen.body);
  assert.match(freshHtml, /No withdrawn or on-hold notice/);
  assert.doesNotMatch(freshHtml, new RegExp(escapeRegExp(WITHDRAWN_REASON)));

  clock.set(Date.parse(checkedAt) + MAX_AGE_MS + 1);
  const staleUnrelated = await openCache(() => {
    throw new Error("offline");
  }).check({ belt: UNRELATED_BELT, version: UNRELATED_VERSION });

  assert.equal(staleUnrelated.noticeCheck.status, "unknown");
  assert.equal(staleUnrelated.noticeCheck.notice, null);
  assert.equal(staleUnrelated.noticeCheck.needsPerson, false);
  assert.equal(staleUnrelated.noticeCheck.stale, true);
  assert.equal(staleUnrelated.noticeCheck.lastChecked, checkedAt);

  const staleScreen = withdrawalReviewScreen(
    makeReviewInput(
      UNRELATED_BELT,
      UNRELATED_VERSION,
      staleUnrelated.noticeCheck,
    ),
  );
  assert.equal(staleScreen.stage, "belt");
  const staleHtml = renderNodes(staleScreen.body);
  assert.match(staleHtml, /status for docs-helper is unknown/);
  assert.match(
    staleHtml,
    new RegExp(`Last checked: ${escapeRegExp(checkedAt)}`),
  );
  assert.doesNotMatch(staleHtml, new RegExp(escapeRegExp(WITHDRAWN_REASON)));
  assert.doesNotMatch(staleHtml, /is withdrawn/);
});

test("equivalent instants with different offsets match across chronology, review screen, and cache", async (t) => {
  const cases = [
    {
      name: "distinct instants in offset notation",
      issuedAt: "2026-12-18T08:15:00.000+02:00",
      generatedAt: "2026-12-19T06:30:00.000-05:00",
      checkedAt: "2026-12-20T08:45:00.000Z",
    },
    {
      name: "distinct instants in UTC notation",
      issuedAt: "2026-12-18T06:15:00.000Z",
      generatedAt: "2026-12-19T11:30:00.000Z",
      checkedAt: "2026-12-20T08:45:00.000Z",
    },
  ];

  const snapshots = [];

  for (const fixture of cases) {
    await t.test(fixture.name, async () => {
      const files = memoryFiles();
      const clock = makeClock(fixture.checkedAt);
      const checkedUtc = new Date(Date.parse(fixture.checkedAt)).toISOString();

      const openCache = (supplier) =>
        createNoticeCacheReopen({
          path: CACHE_PATH,
          files: files.api,
          now: clock.now,
          maxAgeMs: MAX_AGE_MS,
          supplier,
        });

      await openCache(() =>
        makeNoticeList(fixture.issuedAt, fixture.generatedAt),
      ).check({ belt: WITHDRAWN_BELT, version: WITHDRAWN_VERSION });

      const offlineIso = new Date(
        Date.parse(fixture.checkedAt) + MAX_AGE_MS + HOUR_MS,
      ).toISOString();
      clock.set(offlineIso);

      const stale = await openCache(() => {
        throw new Error("offline after reopen");
      }).check({ belt: WITHDRAWN_BELT, version: WITHDRAWN_VERSION });

      assert.equal(stale.refreshed, false);
      assert.equal(stale.source, "cache");
      assert.equal(stale.noticeCheck.stale, true);
      assert.equal(stale.noticeCheck.lastChecked, checkedUtc);
      assert.equal(stale.noticeCheck.notice.at, fixture.issuedAt);
      assert.equal(stale.saved.list.generated_at, fixture.generatedAt);

      const chronology = chronologyEntriesFor(stale);
      assert.deepEqual(
        chronology.map(({ meaning, date }) => [meaning, date]),
        [
          ["notice-issued", fixture.issuedAt],
          ["list-generated", fixture.generatedAt],
          ["last-checked", checkedUtc],
        ],
      );

      const html = renderNodes(
        withdrawalReviewScreen(
          makeReviewInput(WITHDRAWN_BELT, WITHDRAWN_VERSION, stale.noticeCheck),
        ).body,
      );
      assert.match(
        html,
        new RegExp(`Notice issued: ${escapeRegExp(fixture.issuedAt)}`),
      );
      assert.match(
        html,
        new RegExp(
          `Last checked: ${escapeRegExp(checkedUtc)} \\(saved result is stale\\)`,
        ),
      );
      assert.doesNotMatch(html, new RegExp(escapeRegExp(offlineIso)));

      snapshots.push(
        chronology.map(({ meaning, date }) => [meaning, Date.parse(date)]),
      );
    });
  }

  assert.deepEqual(snapshots[0], snapshots[1]);

  await t.test(
    "equal instants across offsets stay ordered by meaning",
    async () => {
      const issuedAt = "2026-12-20T12:00:00+02:00";
      const generatedAt = "2026-12-20T07:00:00-03:00";
      const checkedAt = "2026-12-20T10:00:00.000Z";
      const list = makeNoticeList(issuedAt, generatedAt);
      const notice = list.notices[0];
      const chronology = withdrawalDateChronology({
        notice,
        sourceList: list,
        noticeCheck: {
          status: "warn",
          notice,
          needsPerson: true,
          stale: true,
          lastChecked: checkedAt,
          text: "Synthetic stale check text.",
        },
      });
      assert.deepEqual(
        chronology.map(({ meaning }) => meaning),
        ["notice-issued", "list-generated", "last-checked"],
      );
      assert.deepEqual(
        new Set(chronology.map(({ date }) => Date.parse(date))),
        new Set([Date.parse(checkedAt)]),
      );
    },
  );
});
