import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { checkBeltNotice } from "../packages/core/src/belt-notices.ts";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { createNoticeCacheReopen } from "../packages/core/src/notice-cache-reopen.ts";
import { createPublicBeltIndex } from "../packages/core/src/public-belt-index.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import {
  readWithdrawalReviewAction,
  withdrawalReviewScreen,
} from "../packages/picker/src/withdrawal-review-screen.ts";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const INDEX_URL = "https://example.test/belts/index.json";
const NOTICE_CACHE_PATH = "/synthetic/independent-freshness/belt-notices.json";

const BELT_NAME = "site-check";
const WITHDRAWN_VERSION = "1.2.0";
const UNAFFECTED_VERSION = "2.0.0";
const ISSUED_AT = "2026-12-19T08:00:00.000Z";
const REASON = "A synthetic security issue affects version 1.2.0.";

const T0 = Date.parse("2026-12-20T00:00:00.000Z");
const T_TWENTY_HOURS = T0 + 20 * HOUR_MS;
const T_TWENTY_FIVE_HOURS = T0 + 25 * HOUR_MS;

const BELT_YAML = [
  "format_version: 1",
  `name: ${BELT_NAME}`,
  `version: ${WITHDRAWN_VERSION}`,
  "description: Check a small website before release.",
  "license: CC-BY-4.0",
  "tasks:",
  "  - check a website",
  "category: testing-and-quality",
  "items:",
  "  - kind: skill",
  "    name: site-check",
  "    repo: github.com/example-org/sample-skills",
  "    path: skills/site-check",
  "    commit: 0123456789abcdef0123456789abcdef01234567",
  "",
].join("\n");

function buildPublicListText() {
  const built = buildBeltList([{ name: `${BELT_NAME}.yaml`, text: BELT_YAML }]);
  assert.equal(built.ok, true);
  return built.text;
}

function makeSavedBeltEntry(version = WITHDRAWN_VERSION) {
  return {
    id: `belt:saved:${BELT_NAME}@${version}`,
    name: BELT_NAME,
    version,
    description: "Saved local copy for website checks.",
    kind: { value: "belt", origin: "stated" },
    sources: { value: ["saved-library"], origin: "stated" },
    tasks: {
      value: [{ verb: "check", object: "a website" }],
      origin: "stated",
    },
    private: false,
    mayBeSaved: true,
  };
}

function memorySearchCacheFile() {
  let text = undefined;
  let writes = 0;
  return {
    get writes() {
      return writes;
    },
    api: {
      async read() {
        return text;
      },
      async replace(next) {
        writes += 1;
        text = next;
      },
    },
  };
}

function memoryNoticeFiles() {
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

function makeClock(initialMs) {
  let currentMs = initialMs;
  return {
    nowDate: () => new Date(currentMs),
    setMs(nextMs) {
      currentMs = nextMs;
    },
  };
}

function makeNoticeList(notices, generatedAt) {
  return {
    format_version: 1,
    generated_at: generatedAt,
    notices,
  };
}

function exactWithdrawal(overrides = {}) {
  return {
    belt: BELT_NAME,
    version: WITHDRAWN_VERSION,
    state: "withdrawn",
    reason: REASON,
    at: ISSUED_AT,
    ...overrides,
  };
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function makeReviewInput(noticeCheck, version = WITHDRAWN_VERSION) {
  return {
    belt: {
      requestId: "request-1",
      name: "Site check",
      description: "Synthetic belt details.",
      warning: describeScore(
        { display: "10", level: "good" },
        { estimate: false, personPresent: true },
      ),
      items: [
        {
          id: "skill-1",
          kind: "skill",
          name: "Site check",
          provider: "Example",
          trust: "community",
          tokens: 10,
        },
      ],
    },
    beltName: BELT_NAME,
    version,
    noticeCheck,
  };
}

test("fresh search list still lists saved belt while expired notice list refreshes with exact-version withdrawal", async () => {
  const publicListText = buildPublicListText();
  const searchFile = memorySearchCacheFile();
  const noticeFiles = memoryNoticeFiles();

  // Separate clocks for the public search list and the withdrawal notice cache.
  const searchClock = makeClock(T_TWENTY_HOURS);
  const noticeClock = makeClock(T0);

  let searchFetches = 0;
  let noticeSupplierCalls = 0;

  // Seed notice cache at T0 with no withdrawals.
  const seededNotice = await createNoticeCacheReopen({
    path: NOTICE_CACHE_PATH,
    files: noticeFiles.api,
    now: noticeClock.nowDate,
    maxAgeMs: DAY_MS,
    supplier: () => {
      noticeSupplierCalls += 1;
      return makeNoticeList([], new Date(T0).toISOString());
    },
  }).check({ belt: BELT_NAME, version: WITHDRAWN_VERSION });
  assert.equal(seededNotice.refreshed, true);
  assert.equal(seededNotice.noticeCheck.status, "clear");
  assert.equal(seededNotice.saved.checkedAt, new Date(T0).toISOString());

  // Seed public search index later, at T0 + 20h.
  const searchIndex = createPublicBeltIndex({
    url: INDEX_URL,
    file: searchFile.api,
    now: searchClock.nowDate,
    keepMs: DAY_MS,
    parse: parsePublicBeltList,
    fetch: async () => {
      searchFetches += 1;
      return new Response(publicListText, { status: 200 });
    },
  });
  const seededSearch = await searchIndex.get();
  const searchFetchedAt = new Date(T_TWENTY_HOURS).toISOString();
  assert.equal(seededSearch.from, "download");
  assert.equal(seededSearch.fetchedAt, searchFetchedAt);
  assert.equal(searchFetches, 1);

  // Advance both clocks to T0 + 25h:
  // search cache age = 5h (fresh), notice cache age = 25h (expired).
  searchClock.setMs(T_TWENTY_FIVE_HOURS);
  noticeClock.setMs(T_TWENTY_FIVE_HOURS);
  const refreshedNoticeAt = new Date(T_TWENTY_FIVE_HOURS).toISOString();

  const searchResult = await searchBelts({
    needs: ["check a website"],
    local: async () => [{ source: "saved", entry: makeSavedBeltEntry() }],
    publicBelts: async () => {
      const result = await searchIndex.get();
      assert.equal(result.from, "saved");
      assert.equal(result.fetchedAt, searchFetchedAt);
      return result.entries;
    },
  });
  assert.equal(searchFetches, 1);
  assert.equal(searchResult.publicUnavailable, false);
  assert.equal(searchResult.next, "offer-belt");
  assert.equal(
    searchResult.matches.some(
      (m) =>
        m.candidate.source === "saved" && m.candidate.entry.name === BELT_NAME,
    ),
    true,
  );
  assert.equal(
    searchResult.matches.some(
      (m) =>
        m.candidate.source === "public" && m.candidate.entry.name === BELT_NAME,
    ),
    true,
  );

  // Notice cache is expired and refreshes from its own injected supplier.
  const refreshedNotice = await createNoticeCacheReopen({
    path: NOTICE_CACHE_PATH,
    files: noticeFiles.api,
    now: noticeClock.nowDate,
    maxAgeMs: DAY_MS,
    supplier: () => {
      noticeSupplierCalls += 1;
      return makeNoticeList([exactWithdrawal()], refreshedNoticeAt);
    },
  }).check({ belt: BELT_NAME, version: WITHDRAWN_VERSION });

  assert.equal(noticeSupplierCalls, 2);
  assert.equal(refreshedNotice.refreshed, true);
  assert.equal(refreshedNotice.source, "supplier");
  assert.equal(refreshedNotice.refreshError, null);
  assert.equal(refreshedNotice.saved.checkedAt, refreshedNoticeAt);
  assert.equal(refreshedNotice.noticeCheck.status, "warn");
  assert.equal(refreshedNotice.noticeCheck.needsPerson, true);
  assert.equal(refreshedNotice.noticeCheck.stale, false);
  assert.equal(refreshedNotice.noticeCheck.lastChecked, refreshedNoticeAt);
  assert.equal(refreshedNotice.noticeCheck.notice.reason, REASON);

  const reviewInput = makeReviewInput(refreshedNotice.noticeCheck);
  const screen = withdrawalReviewScreen(reviewInput);
  const html = renderNodes(screen.body);
  assert.equal(screen.stage, "notice-review");
  assert.match(html, /<h2>site-check \(1\.2\.0\) is withdrawn/);
  assert.match(html, new RegExp(escapeRegExp(REASON)));
  assert.match(html, new RegExp(`Notice issued: ${escapeRegExp(ISSUED_AT)}`));
  assert.match(
    html,
    new RegExp(`Last checked: ${escapeRegExp(refreshedNoticeAt)}`),
  );
  assert.doesNotMatch(html, new RegExp(escapeRegExp(searchFetchedAt)));
  assert.doesNotMatch(html, /saved result is stale/i);
  assert.doesNotMatch(html, /name="action" value="load-items"/);

  // Person still decides whether to continue reviewing or cancel.
  const continued = readWithdrawalReviewAction(
    { action: ["review-notice"], request: ["request-1"] },
    reviewInput,
  );
  assert.equal(continued.stage, "belt");
  assert.match(
    renderNodes(continued.view.body),
    /Reviewing this notice does not approve loading/,
  );

  const cancelled = readWithdrawalReviewAction(
    { action: ["cancel-notice"], request: ["request-1"] },
    reviewInput,
  );
  assert.equal(cancelled.stage, "cancelled");
  assert.match(
    renderNodes(cancelled.view.body),
    /Cancelled\. The belt was not loaded\./,
  );
});

test("expired unavailable search still keeps valid cached withdrawal warning and notice check date", async () => {
  const publicListText = buildPublicListText();
  const searchFile = memorySearchCacheFile();
  const noticeFiles = memoryNoticeFiles();

  // Reverse the ages: search was fetched at T0, notice was checked at T0 + 20h.
  const searchClock = makeClock(T0);
  const noticeClock = makeClock(T_TWENTY_HOURS);

  const searchFetchedAt = new Date(T0).toISOString();
  const noticeCheckedAt = new Date(T_TWENTY_HOURS).toISOString();

  let searchFetches = 0;
  let noticeSupplierCalls = 0;

  const seededSearch = await createPublicBeltIndex({
    url: INDEX_URL,
    file: searchFile.api,
    now: searchClock.nowDate,
    keepMs: DAY_MS,
    parse: parsePublicBeltList,
    fetch: async () => {
      searchFetches += 1;
      return new Response(publicListText, { status: 200 });
    },
  }).get();
  assert.equal(seededSearch.from, "download");
  assert.equal(seededSearch.fetchedAt, searchFetchedAt);
  assert.equal(searchFetches, 1);

  const seededNotice = await createNoticeCacheReopen({
    path: NOTICE_CACHE_PATH,
    files: noticeFiles.api,
    now: noticeClock.nowDate,
    maxAgeMs: DAY_MS,
    supplier: () => {
      noticeSupplierCalls += 1;
      return makeNoticeList([exactWithdrawal()], noticeCheckedAt);
    },
  }).check({ belt: BELT_NAME, version: WITHDRAWN_VERSION });
  assert.equal(seededNotice.refreshed, true);
  assert.equal(seededNotice.saved.checkedAt, noticeCheckedAt);
  assert.equal(noticeSupplierCalls, 1);

  // Advance both clocks to T0 + 25h:
  // search cache age = 25h (expired, supplier unavailable),
  // notice cache age = 5h (valid).
  searchClock.setMs(T_TWENTY_FIVE_HOURS);
  noticeClock.setMs(T_TWENTY_FIVE_HOURS);

  const offlineSearchIndex = createPublicBeltIndex({
    url: INDEX_URL,
    file: searchFile.api,
    now: searchClock.nowDate,
    keepMs: DAY_MS,
    parse: parsePublicBeltList,
    fetch: async () => {
      searchFetches += 1;
      throw new Error("public search list unavailable");
    },
  });
  const staleSearch = await offlineSearchIndex.get();
  assert.equal(searchFetches, 2);
  assert.equal(staleSearch.from, "stale");
  assert.equal(staleSearch.fetchedAt, searchFetchedAt);

  // When search itself rejects (no saved copy available), searchBelts still keeps local belt.
  const unavailableSearch = await searchBelts({
    needs: ["check a website"],
    local: async () => [{ source: "saved", entry: makeSavedBeltEntry() }],
    publicBelts: async () => {
      throw new Error("public search list unavailable");
    },
  });
  assert.equal(unavailableSearch.publicUnavailable, true);
  assert.equal(unavailableSearch.next, "offer-belt");
  assert.equal(unavailableSearch.matches.length, 1);
  assert.equal(unavailableSearch.matches[0].candidate.source, "saved");
  assert.match(unavailableSearch.message, /Public belts are unavailable/);

  // Notice cache remains valid and must not call its supplier.
  const cachedNotice = await createNoticeCacheReopen({
    path: NOTICE_CACHE_PATH,
    files: noticeFiles.api,
    now: noticeClock.nowDate,
    maxAgeMs: DAY_MS,
    supplier: () => {
      noticeSupplierCalls += 1;
      throw new Error("fresh notice cache must not refresh");
    },
  }).check({ belt: BELT_NAME, version: WITHDRAWN_VERSION });

  assert.equal(noticeSupplierCalls, 1);
  assert.equal(cachedNotice.refreshed, false);
  assert.equal(cachedNotice.source, "cache");
  assert.equal(cachedNotice.refreshError, null);
  assert.equal(cachedNotice.saved.checkedAt, noticeCheckedAt);
  assert.equal(cachedNotice.noticeCheck.status, "warn");
  assert.equal(cachedNotice.noticeCheck.needsPerson, true);
  assert.equal(cachedNotice.noticeCheck.stale, false);
  assert.equal(cachedNotice.noticeCheck.lastChecked, noticeCheckedAt);
  assert.equal(noticeFiles.writes, 1);

  const screen = withdrawalReviewScreen(
    makeReviewInput(cachedNotice.noticeCheck),
  );
  const html = renderNodes(screen.body);
  assert.equal(screen.stage, "notice-review");
  assert.match(html, /<h2>site-check \(1\.2\.0\) is withdrawn/);
  assert.match(html, new RegExp(escapeRegExp(REASON)));
  assert.match(
    html,
    new RegExp(`Last checked: ${escapeRegExp(noticeCheckedAt)}`),
  );
  assert.doesNotMatch(html, new RegExp(escapeRegExp(searchFetchedAt)));
  assert.doesNotMatch(html, /saved result is stale/i);
  assert.match(html, /Review notice and continue/);
  assert.match(html, /Cancel/);
});

test("review keeps older notice check date and stale warning even when search list is more recent", async () => {
  const publicListText = buildPublicListText();
  const searchFile = memorySearchCacheFile();
  const noticeFiles = memoryNoticeFiles();

  const noticeClock = makeClock(T0);
  const searchClock = makeClock(T_TWENTY_HOURS);

  const oldNoticeCheckedAt = new Date(T0).toISOString();
  const newerSearchFetchedAt = new Date(T_TWENTY_HOURS).toISOString();

  await createNoticeCacheReopen({
    path: NOTICE_CACHE_PATH,
    files: noticeFiles.api,
    now: noticeClock.nowDate,
    maxAgeMs: DAY_MS,
    supplier: () => makeNoticeList([exactWithdrawal()], oldNoticeCheckedAt),
  }).check({ belt: BELT_NAME, version: WITHDRAWN_VERSION });

  const searchIndex = createPublicBeltIndex({
    url: INDEX_URL,
    file: searchFile.api,
    now: searchClock.nowDate,
    keepMs: DAY_MS,
    parse: parsePublicBeltList,
    fetch: async () => new Response(publicListText, { status: 200 }),
  });
  const initialSearch = await searchIndex.get();
  assert.equal(initialSearch.fetchedAt, newerSearchFetchedAt);

  // At T0 + 25h: search list is still fresh (5h old, fetched more recently),
  // while notice cache is stale (25h old) and fails to refresh.
  searchClock.setMs(T_TWENTY_FIVE_HOURS);
  noticeClock.setMs(T_TWENTY_FIVE_HOURS);

  const freshSearch = await searchIndex.get();
  assert.equal(freshSearch.from, "saved");
  assert.equal(freshSearch.fetchedAt, newerSearchFetchedAt);

  let noticeRefreshCalls = 0;
  const staleNotice = await createNoticeCacheReopen({
    path: NOTICE_CACHE_PATH,
    files: noticeFiles.api,
    now: noticeClock.nowDate,
    maxAgeMs: DAY_MS,
    supplier: () => {
      noticeRefreshCalls += 1;
      throw new Error("notice supplier offline");
    },
  }).check({ belt: BELT_NAME, version: WITHDRAWN_VERSION });

  assert.equal(noticeRefreshCalls, 1);
  assert.equal(staleNotice.refreshed, false);
  assert.equal(staleNotice.source, "cache");
  assert.match(staleNotice.refreshError, /notice supplier offline/);
  assert.equal(staleNotice.noticeCheck.status, "warn");
  assert.equal(staleNotice.noticeCheck.stale, true);
  assert.equal(staleNotice.noticeCheck.needsPerson, true);
  assert.equal(staleNotice.noticeCheck.lastChecked, oldNoticeCheckedAt);
  assert.equal(noticeFiles.writes, 1);

  const screen = withdrawalReviewScreen(
    makeReviewInput(staleNotice.noticeCheck),
  );
  const html = renderNodes(screen.body);
  assert.equal(screen.stage, "notice-review");
  assert.match(html, new RegExp(escapeRegExp(REASON)));
  assert.match(
    html,
    new RegExp(`Last checked: ${escapeRegExp(oldNoticeCheckedAt)}`),
  );
  assert.match(html, /saved result is stale/i);
  assert.doesNotMatch(html, new RegExp(escapeRegExp(newerSearchFetchedAt)));
  assert.doesNotMatch(
    screen.view.announcement ?? "",
    new RegExp(escapeRegExp(newerSearchFetchedAt)),
  );
});

test("version without a matching notice stays clear when fresh and unknown when stale", async () => {
  const noticeFiles = memoryNoticeFiles();
  const noticeClock = makeClock(T_TWENTY_HOURS);
  const checkedAt = new Date(T_TWENTY_HOURS).toISOString();

  // Only version 1.2.0 is withdrawn; version 2.0.0 has no match.
  const fresh = await createNoticeCacheReopen({
    path: NOTICE_CACHE_PATH,
    files: noticeFiles.api,
    now: noticeClock.nowDate,
    maxAgeMs: DAY_MS,
    supplier: () => makeNoticeList([exactWithdrawal()], checkedAt),
  }).check({ belt: BELT_NAME, version: UNAFFECTED_VERSION });

  assert.equal(fresh.refreshed, true);
  assert.equal(fresh.noticeCheck.status, "clear");
  assert.equal(fresh.noticeCheck.needsPerson, false);
  assert.equal(fresh.noticeCheck.stale, false);
  assert.equal(fresh.noticeCheck.notice, null);
  assert.equal(fresh.noticeCheck.lastChecked, checkedAt);

  const freshScreen = withdrawalReviewScreen(
    makeReviewInput(fresh.noticeCheck, UNAFFECTED_VERSION),
  );
  const freshHtml = renderNodes(freshScreen.body);
  assert.equal(freshScreen.stage, "belt");
  assert.match(freshHtml, /No withdrawn or on-hold notice/i);
  assert.match(
    freshHtml,
    new RegExp(`Last checked: ${escapeRegExp(checkedAt)}`),
  );
  assert.doesNotMatch(freshHtml, /Review notice and continue/);

  // Advance past expiry with supplier unavailable: no match becomes unknown.
  noticeClock.setMs(T_TWENTY_HOURS + DAY_MS + 1);
  const stale = await createNoticeCacheReopen({
    path: NOTICE_CACHE_PATH,
    files: noticeFiles.api,
    now: noticeClock.nowDate,
    maxAgeMs: DAY_MS,
    supplier: () => {
      throw new Error("notice supplier unavailable");
    },
  }).check({ belt: BELT_NAME, version: UNAFFECTED_VERSION });

  assert.equal(stale.refreshed, false);
  assert.equal(stale.source, "cache");
  assert.equal(stale.noticeCheck.status, "unknown");
  assert.equal(stale.noticeCheck.needsPerson, false);
  assert.equal(stale.noticeCheck.stale, true);
  assert.equal(stale.noticeCheck.notice, null);
  assert.equal(stale.noticeCheck.lastChecked, checkedAt);

  const staleScreen = withdrawalReviewScreen(
    makeReviewInput(stale.noticeCheck, UNAFFECTED_VERSION),
  );
  const staleHtml = renderNodes(staleScreen.body);
  assert.equal(staleScreen.stage, "belt");
  assert.match(staleHtml, /unknown because the saved list is out of date/i);
  assert.match(
    staleHtml,
    new RegExp(`Last checked: ${escapeRegExp(checkedAt)}`),
  );
  assert.doesNotMatch(staleHtml, /No withdrawn or on-hold notice/i);
});

test("no previous notice check stays unknown without borrowing the public search list date", async () => {
  const publicListText = buildPublicListText();
  const searchFile = memorySearchCacheFile();
  const noticeFiles = memoryNoticeFiles();

  const searchClock = makeClock(T_TWENTY_HOURS);
  const noticeClock = makeClock(T_TWENTY_FIVE_HOURS);
  const searchFetchedAt = new Date(T_TWENTY_HOURS).toISOString();

  // Public search list is freshly populated.
  const searchIndex = createPublicBeltIndex({
    url: INDEX_URL,
    file: searchFile.api,
    now: searchClock.nowDate,
    keepMs: DAY_MS,
    parse: parsePublicBeltList,
    fetch: async () => new Response(publicListText, { status: 200 }),
  });
  const freshSearch = await searchIndex.get();
  assert.equal(freshSearch.from, "download");
  assert.equal(freshSearch.fetchedAt, searchFetchedAt);

  // Notice cache has never been checked and supplier is unavailable.
  const directCheck = checkBeltNotice({
    belt: BELT_NAME,
    version: WITHDRAWN_VERSION,
    saved: null,
    now: noticeClock.nowDate(),
    maxAgeMs: DAY_MS,
  });

  let noticeCalls = 0;
  const result = await createNoticeCacheReopen({
    path: NOTICE_CACHE_PATH,
    files: noticeFiles.api,
    now: noticeClock.nowDate,
    maxAgeMs: DAY_MS,
    supplier: () => {
      noticeCalls += 1;
      throw new Error("no notice feed available");
    },
  }).check({ belt: BELT_NAME, version: WITHDRAWN_VERSION });

  assert.equal(noticeCalls, 1);
  assert.equal(noticeFiles.writes, 0);
  assert.equal(result.refreshed, false);
  assert.equal(result.source, "none");
  assert.equal(result.saved, null);
  assert.match(result.refreshError, /no notice feed available/);
  assert.deepEqual(result.noticeCheck, directCheck);
  assert.equal(result.noticeCheck.status, "unknown");
  assert.equal(result.noticeCheck.needsPerson, false);
  assert.equal(result.noticeCheck.stale, true);
  assert.equal(result.noticeCheck.notice, null);
  assert.equal(result.noticeCheck.lastChecked, null);

  const screen = withdrawalReviewScreen(makeReviewInput(result.noticeCheck));
  const html = renderNodes(screen.body);
  assert.equal(screen.stage, "belt");
  assert.match(html, /never checked/i);
  assert.match(html, /No saved check is available\./);
  assert.doesNotMatch(html, /Last checked:/);
  assert.doesNotMatch(html, new RegExp(escapeRegExp(searchFetchedAt)));
  assert.doesNotMatch(html, /No withdrawn or on-hold notice/i);
});
