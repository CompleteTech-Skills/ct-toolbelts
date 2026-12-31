import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { readBeltNotices } from "../packages/core/src/belt-notices.ts";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { createNoticeCacheReopen } from "../packages/core/src/notice-cache-reopen.ts";
import { createPublicBeltIndex } from "../packages/core/src/public-belt-index.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { withdrawalReasonChangeReview } from "../packages/picker/src/withdrawal-reason-change-review.ts";
import {
  readWithdrawalReviewAction,
  withdrawalReviewScreen,
} from "../packages/picker/src/withdrawal-review-screen.ts";
import { reviewWithdrawalVersionScope } from "../packages/picker/src/withdrawal-version-scope-review.ts";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const INDEX_URL = "https://example.test/belts/index.json";
const NOTICE_CACHE_PATH = "/synthetic/list-absence/belt-notices.json";

const BELT_NAME = "site-check";
const OTHER_BELT_NAME = "link-audit";
const WITHDRAWN_VERSION = "1.2.0";
const UNAFFECTED_VERSION = "2.0.0";
const ISSUED_AT = "2026-12-19T08:00:00.000Z";
const REASON = "A synthetic security issue affects version 1.2.0.";

const T0 = Date.parse("2026-12-20T00:00:00.000Z");
const T_DISAPPEARED = T0 + 25 * HOUR_MS;
const T_NOTICE_ARRIVED = T0 + 26 * HOUR_MS;
const T_REAPPEARED = T0 + 50 * HOUR_MS;
const T_OFFLINE = T0 + 52 * HOUR_MS;

function makeBeltYaml(name, version, description, task) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${description}`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${task}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${name}`,
    "    repo: github.com/example-org/sample-skills",
    `    path: skills/${name}`,
    "    commit: 0123456789abcdef0123456789abcdef01234567",
    "",
  ].join("\n");
}

function buildPublicListSnapshot(includeTarget) {
  const files = [
    {
      name: `${OTHER_BELT_NAME}.yaml`,
      text: makeBeltYaml(
        OTHER_BELT_NAME,
        "1.0.0",
        "Audit links on a small website.",
        "audit website links",
      ),
    },
  ];
  if (includeTarget) {
    files.unshift({
      name: `${BELT_NAME}.yaml`,
      text: makeBeltYaml(
        BELT_NAME,
        WITHDRAWN_VERSION,
        "Check a small website before release.",
        "check a website",
      ),
    });
  }
  const built = buildBeltList(files);
  assert.equal(built.ok, true);
  return built.text;
}

function makeSavedCopiesSnapshot() {
  return Object.freeze([
    Object.freeze({
      id: "saved-v1",
      source: "saved",
      beltName: BELT_NAME,
      version: WITHDRAWN_VERSION,
    }),
    Object.freeze({
      id: "imported-v1",
      source: "imported",
      beltName: BELT_NAME,
      version: WITHDRAWN_VERSION,
    }),
    Object.freeze({
      id: "saved-v2",
      source: "saved",
      beltName: BELT_NAME,
      version: UNAFFECTED_VERSION,
    }),
  ]);
}

function makeLocalSearchCandidates() {
  return [
    {
      source: "saved",
      entry: {
        id: `belt:saved:${BELT_NAME}@${WITHDRAWN_VERSION}`,
        name: BELT_NAME,
        version: WITHDRAWN_VERSION,
        description: "Saved local copy for website checks.",
        kind: { value: "belt", origin: "stated" },
        sources: { value: ["saved-library"], origin: "stated" },
        tasks: {
          value: [{ verb: "check", object: "a website" }],
          origin: "stated",
        },
        private: false,
        mayBeSaved: true,
      },
    },
    {
      source: "imported",
      entry: {
        id: `belt:imported:${BELT_NAME}@${WITHDRAWN_VERSION}`,
        name: BELT_NAME,
        version: WITHDRAWN_VERSION,
        description: "Imported local copy for website checks.",
        kind: { value: "belt", origin: "stated" },
        sources: { value: ["imported-library"], origin: "stated" },
        tasks: {
          value: [{ verb: "check", object: "a website" }],
          origin: "stated",
        },
        private: false,
        mayBeSaved: true,
      },
    },
    {
      source: "saved",
      entry: {
        id: `belt:saved:${BELT_NAME}@${UNAFFECTED_VERSION}`,
        name: BELT_NAME,
        version: UNAFFECTED_VERSION,
        description: "Newer saved local copy outside the notice scope.",
        kind: { value: "belt", origin: "stated" },
        sources: { value: ["saved-library"], origin: "stated" },
        tasks: {
          value: [{ verb: "check", object: "a website" }],
          origin: "stated",
        },
        private: false,
        mayBeSaved: true,
      },
    },
  ];
}

function makeNoticeHistorySnapshot(notices, generatedAt) {
  return readBeltNotices({
    format_version: 1,
    generated_at: generatedAt,
    notices,
  });
}

function exactWithdrawalNotice(overrides = {}) {
  return {
    belt: BELT_NAME,
    version: WITHDRAWN_VERSION,
    state: "withdrawn",
    reason: REASON,
    at: ISSUED_AT,
    ...overrides,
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
    iso: () => new Date(currentMs).toISOString(),
    setMs(nextMs) {
      currentMs = nextMs;
    },
  };
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function makeReviewInput(entry, noticeCheck) {
  return {
    belt: {
      requestId: `request-${entry.id}`,
      name: `${entry.beltName} (${entry.source} ${entry.version})`,
      description: "Synthetic local belt copy.",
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
    beltName: entry.beltName,
    version: entry.version,
    noticeCheck,
  };
}

function findRow(review, id) {
  const row = review.rows.find((candidate) => candidate.id === id);
  assert.ok(row, `expected row for ${id}`);
  return row;
}

function assertPersonChoices(input) {
  const screen = withdrawalReviewScreen(input);
  const html = renderNodes(screen.body);
  assert.equal(screen.stage, "notice-review");
  assert.doesNotMatch(html, /name="action" value="load-items"/);
  assert.match(html, /Review notice and continue/);
  assert.match(html, /Cancel/);

  const continued = readWithdrawalReviewAction(
    { action: ["review-notice"], request: [input.belt.requestId] },
    input,
  );
  assert.equal(continued.stage, "belt");
  assert.match(
    renderNodes(continued.view.body),
    /Reviewing this notice does not approve loading/,
  );

  const cancelled = readWithdrawalReviewAction(
    { action: ["cancel-notice"], request: [input.belt.requestId] },
    input,
  );
  assert.equal(cancelled.stage, "cancelled");
  assert.match(
    renderNodes(cancelled.view.body),
    /Cancelled\. The belt was not loaded\./,
  );
}

test("disappearance from discovery produces no fabricated reason; explicit notice reaches both matching copies and excludes another version", async () => {
  const publicListWithBelt = buildPublicListSnapshot(true);
  const publicListWithoutBelt = buildPublicListSnapshot(false);
  const savedCopies = makeSavedCopiesSnapshot();
  const searchFile = memorySearchCacheFile();
  const noticeFiles = memoryNoticeFiles();
  const searchClock = makeClock(T0);
  const noticeClock = makeClock(T0);

  let searchFetches = 0;
  let noticeSupplierCalls = 0;

  const indexFor = (body) =>
    createPublicBeltIndex({
      url: INDEX_URL,
      file: searchFile.api,
      now: searchClock.nowDate,
      keepMs: DAY_MS,
      parse: parsePublicBeltList,
      fetch: async () => {
        searchFetches += 1;
        return new Response(body, { status: 200 });
      },
    });

  const noticeCacheFor = (supplier) =>
    createNoticeCacheReopen({
      path: NOTICE_CACHE_PATH,
      files: noticeFiles.api,
      now: noticeClock.nowDate,
      maxAgeMs: DAY_MS,
      supplier: () => {
        noticeSupplierCalls += 1;
        return supplier();
      },
    });

  // Initial snapshot: belt is discoverable and notice history is empty.
  const initialSearch = await indexFor(publicListWithBelt).get();
  assert.equal(initialSearch.from, "download");
  assert.equal(
    initialSearch.entries.some((entry) => entry.name === BELT_NAME),
    true,
  );

  const initialNotice = await noticeCacheFor(() =>
    makeNoticeHistorySnapshot([], noticeClock.iso()),
  ).check({ belt: BELT_NAME, version: WITHDRAWN_VERSION });
  assert.equal(initialNotice.noticeCheck.status, "clear");
  assert.equal(initialNotice.saved !== null, true);

  // Gap phase: belt disappears from public discovery while notice history is still empty.
  searchClock.setMs(T_DISAPPEARED);
  const disappearedSearch = await indexFor(publicListWithoutBelt).get();
  const disappearedAt = searchClock.iso();
  assert.equal(disappearedSearch.from, "download");
  assert.equal(disappearedSearch.fetchedAt, disappearedAt);
  assert.equal(
    disappearedSearch.entries.some((entry) => entry.name === BELT_NAME),
    false,
  );
  assert.equal(searchFetches, 2);

  const gapDiscovery = await searchBelts({
    needs: ["check a website"],
    local: async () => makeLocalSearchCandidates(),
    publicBelts: async () => disappearedSearch.entries,
  });
  assert.equal(gapDiscovery.publicUnavailable, false);
  assert.equal(
    gapDiscovery.matches.some(
      (m) =>
        m.candidate.source === "public" && m.candidate.entry.name === BELT_NAME,
    ),
    false,
  );
  assert.equal(
    gapDiscovery.matches.some(
      (m) =>
        m.candidate.source === "saved" && m.candidate.entry.name === BELT_NAME,
    ),
    true,
  );
  assert.equal(
    gapDiscovery.matches.some(
      (m) =>
        m.candidate.source === "imported" &&
        m.candidate.entry.name === BELT_NAME,
    ),
    true,
  );

  // Notice snapshot is expired relative to T_DISAPPEARED only if > 24h; advance to T_DISAPPEARED with empty notice history.
  noticeClock.setMs(T_DISAPPEARED);
  const gapNotice = await noticeCacheFor(() =>
    makeNoticeHistorySnapshot([], noticeClock.iso()),
  ).check({ belt: BELT_NAME, version: WITHDRAWN_VERSION });
  assert.equal(gapNotice.refreshed, true);
  assert.equal(gapNotice.noticeCheck.status, "clear");

  const gapReview = reviewWithdrawalVersionScope({
    entries: savedCopies,
    saved: gapNotice.saved,
    now: noticeClock.nowDate(),
    maxAgeMs: DAY_MS,
  });
  for (const id of ["saved-v1", "imported-v1", "saved-v2"]) {
    const row = findRow(gapReview, id);
    assert.equal(row.noticeCheck.status, "clear");
    assert.equal(row.noticeCheck.needsPerson, false);
    assert.equal(row.noticeCheck.notice, null);
    assert.equal(row.scope, null);

    const screen = withdrawalReviewScreen(
      makeReviewInput(row, row.noticeCheck),
    );
    const html = renderNodes(screen.body);
    assert.equal(screen.stage, "belt");
    assert.match(html, /No withdrawn or on-hold notice/i);
    assert.doesNotMatch(html, /is withdrawn|is on hold|Reason:/i);
    assert.doesNotMatch(html, /removed from|disappeared|missing from/i);
  }

  // Explicit notice becomes available later while the belt is still absent from discovery.
  noticeClock.setMs(T_NOTICE_ARRIVED + DAY_MS);
  const noticedAt = noticeClock.iso();
  const explicitNotice = await noticeCacheFor(() =>
    makeNoticeHistorySnapshot([exactWithdrawalNotice()], noticedAt),
  ).check({ belt: BELT_NAME, version: WITHDRAWN_VERSION });
  assert.equal(explicitNotice.refreshed, true);
  assert.equal(explicitNotice.saved.checkedAt, noticedAt);
  assert.equal(noticeSupplierCalls, 3);

  const noticedReview = reviewWithdrawalVersionScope({
    entries: savedCopies,
    saved: explicitNotice.saved,
    now: noticeClock.nowDate(),
    maxAgeMs: DAY_MS,
  });

  // Both matching copies receive the explicit withdrawal notice.
  for (const id of ["saved-v1", "imported-v1"]) {
    const row = findRow(noticedReview, id);
    assert.equal(row.noticeCheck.status, "warn");
    assert.equal(row.noticeCheck.needsPerson, true);
    assert.equal(row.noticeCheck.stale, false);
    assert.equal(row.noticeCheck.lastChecked, noticedAt);
    assert.equal(row.noticeCheck.notice?.reason, REASON);
    assert.equal(row.noticeCheck.notice?.at, ISSUED_AT);
    assert.equal(row.scope, "version");

    const input = makeReviewInput(row, row.noticeCheck);
    const screen = withdrawalReviewScreen(input);
    const html = renderNodes(screen.body);
    assert.match(html, /<h2>site-check \(1\.2\.0\) is withdrawn/);
    assert.match(html, new RegExp(escapeRegExp(REASON)));
    assert.match(html, new RegExp(`Notice issued: ${escapeRegExp(ISSUED_AT)}`));
    assert.match(html, new RegExp(`Last checked: ${escapeRegExp(noticedAt)}`));
    assert.doesNotMatch(html, new RegExp(escapeRegExp(disappearedAt)));
    assertPersonChoices(input);
  }

  // A different version outside the notice scope stays clear.
  const otherVersionRow = findRow(noticedReview, "saved-v2");
  assert.equal(otherVersionRow.noticeCheck.status, "clear");
  assert.equal(otherVersionRow.noticeCheck.needsPerson, false);
  assert.equal(otherVersionRow.noticeCheck.notice, null);
  assert.equal(otherVersionRow.noticeCheck.lastChecked, noticedAt);
  assert.equal(otherVersionRow.scope, null);

  const otherVersionScreen = withdrawalReviewScreen(
    makeReviewInput(otherVersionRow, otherVersionRow.noticeCheck),
  );
  assert.equal(otherVersionScreen.stage, "belt");
  assert.match(
    renderNodes(otherVersionScreen.body),
    /No withdrawn or on-hold notice/i,
  );
  assert.doesNotMatch(
    renderNodes(otherVersionScreen.body),
    new RegExp(escapeRegExp(REASON)),
  );

  // Reason change comparison from gap (empty) to explicit notice names the version scope.
  const changeView = withdrawalReasonChangeReview({
    belt: BELT_NAME,
    version: WITHDRAWN_VERSION,
    previousBelt: BELT_NAME,
    previousVersion: WITHDRAWN_VERSION,
    previous: findRow(gapReview, "saved-v1").noticeCheck,
    current: findRow(noticedReview, "saved-v1").noticeCheck,
  });
  assert.match(
    renderNodes(changeView.body),
    /New version-specific notice applies to 1\.2\.0/,
  );
});

test("reappearance in public discovery cannot clear a still-current explicit notice", async () => {
  const publicListWithoutBelt = buildPublicListSnapshot(false);
  const publicListWithBelt = buildPublicListSnapshot(true);
  const savedCopies = makeSavedCopiesSnapshot();
  const searchFile = memorySearchCacheFile();
  const noticeFiles = memoryNoticeFiles();
  const searchClock = makeClock(T_DISAPPEARED);
  const noticeClock = makeClock(T_NOTICE_ARRIVED);

  const noticeCheckedAt = noticeClock.iso();
  let noticeSupplierCalls = 0;

  // Seed notice history with a still-current explicit withdrawal notice.
  const seededNotice = await createNoticeCacheReopen({
    path: NOTICE_CACHE_PATH,
    files: noticeFiles.api,
    now: noticeClock.nowDate,
    maxAgeMs: DAY_MS,
    supplier: () => {
      noticeSupplierCalls += 1;
      return makeNoticeHistorySnapshot(
        [exactWithdrawalNotice()],
        noticeCheckedAt,
      );
    },
  }).check({ belt: BELT_NAME, version: WITHDRAWN_VERSION });
  assert.equal(seededNotice.noticeCheck.status, "warn");
  assert.equal(noticeSupplierCalls, 1);

  // Seed discovery without the belt.
  const absentIndex = await createPublicBeltIndex({
    url: INDEX_URL,
    file: searchFile.api,
    now: searchClock.nowDate,
    keepMs: DAY_MS,
    parse: parsePublicBeltList,
    fetch: async () => new Response(publicListWithoutBelt, { status: 200 }),
  }).get();
  assert.equal(
    absentIndex.entries.some((entry) => entry.name === BELT_NAME),
    false,
  );

  // Later, the belt reappears in public discovery while the notice cache is still valid.
  searchClock.setMs(T_REAPPEARED);
  noticeClock.setMs(T_NOTICE_ARRIVED + 4 * HOUR_MS);
  const reappearedAt = searchClock.iso();

  const reappearedIndex = await createPublicBeltIndex({
    url: INDEX_URL,
    file: searchFile.api,
    now: searchClock.nowDate,
    keepMs: DAY_MS,
    parse: parsePublicBeltList,
    fetch: async () => new Response(publicListWithBelt, { status: 200 }),
  }).get();
  assert.equal(reappearedIndex.from, "download");
  assert.equal(reappearedIndex.fetchedAt, reappearedAt);
  assert.equal(
    reappearedIndex.entries.some((entry) => entry.name === BELT_NAME),
    true,
  );

  const discoveryAfterReappear = await searchBelts({
    needs: ["check a website"],
    local: async () => makeLocalSearchCandidates(),
    publicBelts: async () => reappearedIndex.entries,
  });
  assert.equal(
    discoveryAfterReappear.matches.some(
      (m) =>
        m.candidate.source === "public" && m.candidate.entry.name === BELT_NAME,
    ),
    true,
  );

  // Notice cache is still fresh and must not be cleared or re-fetched.
  const stillCurrent = await createNoticeCacheReopen({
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
  assert.equal(stillCurrent.refreshed, false);
  assert.equal(stillCurrent.source, "cache");
  assert.equal(stillCurrent.saved.checkedAt, noticeCheckedAt);

  const review = reviewWithdrawalVersionScope({
    entries: savedCopies,
    saved: stillCurrent.saved,
    now: noticeClock.nowDate(),
    maxAgeMs: DAY_MS,
  });

  for (const id of ["saved-v1", "imported-v1"]) {
    const row = findRow(review, id);
    assert.equal(row.noticeCheck.status, "warn");
    assert.equal(row.noticeCheck.needsPerson, true);
    assert.equal(row.noticeCheck.stale, false);
    assert.equal(row.noticeCheck.lastChecked, noticeCheckedAt);
    assert.equal(row.noticeCheck.notice?.reason, REASON);
    assert.equal(row.scope, "version");

    const input = makeReviewInput(row, row.noticeCheck);
    const html = renderNodes(withdrawalReviewScreen(input).body);
    assert.match(html, new RegExp(escapeRegExp(REASON)));
    assert.match(
      html,
      new RegExp(`Last checked: ${escapeRegExp(noticeCheckedAt)}`),
    );
    assert.doesNotMatch(html, new RegExp(escapeRegExp(reappearedAt)));
    assertPersonChoices(input);
  }

  const unaffected = findRow(review, "saved-v2");
  assert.equal(unaffected.noticeCheck.status, "clear");
  assert.equal(unaffected.scope, null);
});

test("offline repeat with a stale notice snapshot displays that snapshot's last-check date", async () => {
  const publicListWithBelt = buildPublicListSnapshot(true);
  const savedCopies = makeSavedCopiesSnapshot();
  const searchFile = memorySearchCacheFile();
  const noticeFiles = memoryNoticeFiles();
  const searchClock = makeClock(T_REAPPEARED);
  const noticeClock = makeClock(T_NOTICE_ARRIVED);

  const staleNoticeCheckedAt = noticeClock.iso();
  const newerPublicFetchedAt = searchClock.iso();

  // Seed stale-to-be notice snapshot with explicit withdrawal.
  await createNoticeCacheReopen({
    path: NOTICE_CACHE_PATH,
    files: noticeFiles.api,
    now: noticeClock.nowDate,
    maxAgeMs: DAY_MS,
    supplier: () =>
      makeNoticeHistorySnapshot(
        [exactWithdrawalNotice()],
        staleNoticeCheckedAt,
      ),
  }).check({ belt: BELT_NAME, version: WITHDRAWN_VERSION });

  // Seed a newer public discovery snapshot that still lists the belt.
  const newerSearch = await createPublicBeltIndex({
    url: INDEX_URL,
    file: searchFile.api,
    now: searchClock.nowDate,
    keepMs: DAY_MS,
    parse: parsePublicBeltList,
    fetch: async () => new Response(publicListWithBelt, { status: 200 }),
  }).get();
  assert.equal(newerSearch.fetchedAt, newerPublicFetchedAt);

  // Move past notice expiry and go offline.
  searchClock.setMs(T_OFFLINE);
  noticeClock.setMs(T_OFFLINE);

  let offlineAttempts = 0;
  const offlineNotice = await createNoticeCacheReopen({
    path: NOTICE_CACHE_PATH,
    files: noticeFiles.api,
    now: noticeClock.nowDate,
    maxAgeMs: DAY_MS,
    supplier: () => {
      offlineAttempts += 1;
      throw new Error("offline: cannot refresh notice list");
    },
  }).check({ belt: BELT_NAME, version: WITHDRAWN_VERSION });
  assert.equal(offlineAttempts, 1);
  assert.equal(offlineNotice.refreshed, false);
  assert.equal(offlineNotice.source, "cache");
  assert.match(offlineNotice.refreshError, /offline: cannot refresh/);
  assert.equal(offlineNotice.saved.checkedAt, staleNoticeCheckedAt);
  assert.equal(noticeFiles.writes, 1);

  const review = reviewWithdrawalVersionScope({
    entries: savedCopies,
    saved: offlineNotice.saved,
    now: noticeClock.nowDate(),
    maxAgeMs: DAY_MS,
  });

  // Both matching copies keep the warning and show the stale notice snapshot date.
  for (const id of ["saved-v1", "imported-v1"]) {
    const row = findRow(review, id);
    assert.equal(row.noticeCheck.status, "warn");
    assert.equal(row.noticeCheck.stale, true);
    assert.equal(row.noticeCheck.needsPerson, true);
    assert.equal(row.noticeCheck.lastChecked, staleNoticeCheckedAt);
    assert.equal(row.noticeCheck.notice?.reason, REASON);
    assert.equal(row.scope, "version");

    const input = makeReviewInput(row, row.noticeCheck);
    const screen = withdrawalReviewScreen(input);
    const html = renderNodes(screen.body);
    assert.match(
      html,
      new RegExp(
        `Last checked: ${escapeRegExp(staleNoticeCheckedAt)} \\(saved result is stale\\)`,
      ),
    );
    assert.match(html, new RegExp(escapeRegExp(REASON)));
    assert.doesNotMatch(html, new RegExp(escapeRegExp(newerPublicFetchedAt)));
    assertPersonChoices(input);
  }

  // The out-of-scope version becomes unknown when the saved notice snapshot is stale.
  const otherVersionRow = findRow(review, "saved-v2");
  assert.equal(otherVersionRow.noticeCheck.status, "unknown");
  assert.equal(otherVersionRow.noticeCheck.stale, true);
  assert.equal(otherVersionRow.noticeCheck.needsPerson, false);
  assert.equal(otherVersionRow.noticeCheck.notice, null);
  assert.equal(otherVersionRow.noticeCheck.lastChecked, staleNoticeCheckedAt);
  assert.equal(otherVersionRow.scope, null);

  const otherHtml = renderNodes(
    withdrawalReviewScreen(
      makeReviewInput(otherVersionRow, otherVersionRow.noticeCheck),
    ).body,
  );
  assert.match(otherHtml, /unknown because the saved list is out of date/i);
  assert.match(
    otherHtml,
    new RegExp(`Last checked: ${escapeRegExp(staleNoticeCheckedAt)}`),
  );
  assert.doesNotMatch(otherHtml, /No withdrawn or on-hold notice/i);
  assert.doesNotMatch(
    otherHtml,
    new RegExp(escapeRegExp(newerPublicFetchedAt)),
  );
});

test("disappearance offline with no prior notice snapshot stays unknown without borrowing the public list date", async () => {
  const publicListWithoutBelt = buildPublicListSnapshot(false);
  const savedCopies = makeSavedCopiesSnapshot();
  const searchFile = memorySearchCacheFile();
  const noticeFiles = memoryNoticeFiles();
  const searchClock = makeClock(T_DISAPPEARED);
  const noticeClock = makeClock(T_DISAPPEARED);
  const publicFetchedAt = searchClock.iso();

  const searchResult = await createPublicBeltIndex({
    url: INDEX_URL,
    file: searchFile.api,
    now: searchClock.nowDate,
    keepMs: DAY_MS,
    parse: parsePublicBeltList,
    fetch: async () => new Response(publicListWithoutBelt, { status: 200 }),
  }).get();
  assert.equal(searchResult.fetchedAt, publicFetchedAt);
  assert.equal(
    searchResult.entries.some((entry) => entry.name === BELT_NAME),
    false,
  );

  const missingNotice = await createNoticeCacheReopen({
    path: NOTICE_CACHE_PATH,
    files: noticeFiles.api,
    now: noticeClock.nowDate,
    maxAgeMs: DAY_MS,
    supplier: () => {
      throw new Error("no notice feed available offline");
    },
  }).check({ belt: BELT_NAME, version: WITHDRAWN_VERSION });
  assert.equal(missingNotice.refreshed, false);
  assert.equal(missingNotice.source, "none");
  assert.equal(missingNotice.saved, null);
  assert.equal(noticeFiles.writes, 0);

  const review = reviewWithdrawalVersionScope({
    entries: savedCopies,
    saved: missingNotice.saved,
    now: noticeClock.nowDate(),
    maxAgeMs: DAY_MS,
  });

  for (const id of ["saved-v1", "imported-v1", "saved-v2"]) {
    const row = findRow(review, id);
    assert.equal(row.noticeCheck.status, "unknown");
    assert.equal(row.noticeCheck.stale, true);
    assert.equal(row.noticeCheck.needsPerson, false);
    assert.equal(row.noticeCheck.notice, null);
    assert.equal(row.noticeCheck.lastChecked, null);
    assert.equal(row.scope, null);

    const screen = withdrawalReviewScreen(
      makeReviewInput(row, row.noticeCheck),
    );
    const html = renderNodes(screen.body);
    assert.equal(screen.stage, "belt");
    assert.match(html, /never checked/i);
    assert.match(html, /No saved check is available\./);
    assert.doesNotMatch(html, /Last checked:/);
    assert.doesNotMatch(html, new RegExp(escapeRegExp(publicFetchedAt)));
    assert.doesNotMatch(html, /is withdrawn|is on hold|Reason:/i);
  }
});
