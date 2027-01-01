import assert from "node:assert/strict";
import test from "node:test";
import {
  checkBeltNotice,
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
const CACHE_PATH = "/synthetic/offset-clock-notices.json";
const BELT = "starter";
const AFFECTED_VERSION = "1.2.0";
const CONTROL_VERSION = "2.0.0";
const REASON = "A synthetic security issue was confirmed for version 1.2.0.";

// Explicit ISO timestamps spanning the repeated 01:00 hour at the end of EDT -> EST.
const ISSUED_AT = "2026-11-01T00:15:00.000-04:00"; // 04:15:00.000Z
const GENERATED_AT = "2026-11-01T00:30:00.000-04:00"; // 04:30:00.000Z
const SEEDED_CHECKED_AT = "2026-11-01T01:45:00.000-04:00"; // 05:45:00.000Z

const JUST_INSIDE_AT = "2026-11-01T01:44:59.999-05:00"; // 06:44:59.999Z (+3599999 ms)
const EXACT_BOUNDARY_AT = "2026-11-01T01:45:00.000-05:00"; // 06:45:00.000Z (+3600000 ms)
const JUST_OUTSIDE_AT = "2026-11-01T01:45:00.001-05:00"; // 06:45:00.001Z (+3600001 ms)

const REFRESHED_GENERATED_AT = "2026-11-01T01:46:00.000-05:00"; // 06:46:00.000Z
const REFRESH_COMPLETED_AT = "2026-11-01T01:50:00.000-05:00"; // 06:50:00.000Z

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function memoryFiles(initialEntries = []) {
  const values = new Map(initialEntries);
  let writes = 0;
  return {
    get writes() {
      return writes;
    },
    api: {
      async read(path) {
        return values.get(path) ?? null;
      },
      async replace(path, value) {
        writes += 1;
        values.set(path, value);
      },
      async withLock(_path, action) {
        return action();
      },
    },
    readRaw(path) {
      return values.get(path) ?? null;
    },
  };
}

function makeList(generatedAt = GENERATED_AT, issuedAt = ISSUED_AT) {
  return readBeltNotices({
    format_version: 1,
    generated_at: generatedAt,
    notices: [
      {
        belt: BELT,
        version: AFFECTED_VERSION,
        state: "withdrawn",
        reason: REASON,
        at: issuedAt,
      },
    ],
  });
}

function seedEnvelope(saved) {
  return `${JSON.stringify({ format: 1, value: saved })}\n`;
}

function reviewInput(noticeCheck, version) {
  return {
    belt: {
      requestId: `request-${version}`,
      name: "Starter belt",
      description: "Synthetic belt details.",
      warning: describeScore(
        { display: "10", level: "good" },
        { estimate: false, personPresent: true },
      ),
      items: [],
    },
    beltName: BELT,
    version,
    noticeCheck,
  };
}

function openCache({ storage, nowMs, supplier }) {
  return createNoticeCacheReopen({
    path: CACHE_PATH,
    files: storage.api,
    now: () => new Date(nowMs),
    maxAgeMs: HOUR_MS,
    supplier,
  });
}

test("notice cache freshness uses instants across the repeated DST offset change", async () => {
  const seededMs = Date.parse(SEEDED_CHECKED_AT);
  const justInsideMs = Date.parse(JUST_INSIDE_AT);
  const exactBoundaryMs = Date.parse(EXACT_BOUNDARY_AT);
  const justOutsideMs = Date.parse(JUST_OUTSIDE_AT);
  const refreshMs = Date.parse(REFRESH_COMPLETED_AT);

  // Confirm wall-clock strings do not reflect elapsed instant ordering.
  assert.ok(JUST_INSIDE_AT < SEEDED_CHECKED_AT);
  assert.equal(JUST_INSIDE_AT.slice(11, 19), "01:44:59");
  assert.equal(SEEDED_CHECKED_AT.slice(11, 19), "01:45:00");
  assert.equal(EXACT_BOUNDARY_AT.slice(11, 19), "01:45:00");
  assert.equal(justInsideMs - seededMs, HOUR_MS - 1);
  assert.equal(exactBoundaryMs - seededMs, HOUR_MS);
  assert.equal(justOutsideMs - seededMs, HOUR_MS + 1);
  assert.ok(Date.parse(REFRESHED_GENERATED_AT) > Date.parse(GENERATED_AT));
  assert.ok(refreshMs > justOutsideMs);

  const initialList = makeList(GENERATED_AT, ISSUED_AT);
  const seededSaved = { list: initialList, checkedAt: SEEDED_CHECKED_AT };
  const initialRaw = seedEnvelope(seededSaved);
  const storage = memoryFiles([[CACHE_PATH, initialRaw]]);

  const issuedPattern = new RegExp(`Notice issued: ${escapeRegExp(ISSUED_AT)}`);
  const seededCheckedPattern = new RegExp(
    `Last checked: ${escapeRegExp(SEEDED_CHECKED_AT)}`,
  );
  const reasonPattern = new RegExp(escapeRegExp(REASON));

  // Just inside maxAgeMs after the offset change: cache is still fresh.
  let supplierCalls = 0;
  const insideCache = openCache({
    storage,
    nowMs: justInsideMs,
    supplier: () => {
      supplierCalls += 1;
      throw new Error("fresh cache must not call supplier");
    },
  });

  assert.equal(
    needsRefresh(seededSaved, new Date(justInsideMs), HOUR_MS),
    false,
  );
  const insideAffected = await insideCache.check({
    belt: BELT,
    version: AFFECTED_VERSION,
  });
  assert.equal(insideAffected.refreshed, false);
  assert.equal(insideAffected.source, "cache");
  assert.equal(insideAffected.refreshError, null);
  assert.equal(insideAffected.noticeCheck.stale, false);
  assert.equal(insideAffected.noticeCheck.status, "warn");
  assert.equal(insideAffected.noticeCheck.needsPerson, true);
  assert.equal(insideAffected.noticeCheck.lastChecked, SEEDED_CHECKED_AT);
  assert.equal(insideAffected.noticeCheck.notice.at, ISSUED_AT);

  const insideControl = await insideCache.check({
    belt: BELT,
    version: CONTROL_VERSION,
  });
  assert.equal(insideControl.refreshed, false);
  assert.equal(insideControl.source, "cache");
  assert.equal(insideControl.noticeCheck.stale, false);
  assert.equal(insideControl.noticeCheck.status, "clear");
  assert.equal(insideControl.noticeCheck.needsPerson, false);
  assert.equal(insideControl.noticeCheck.notice, null);
  assert.equal(insideControl.noticeCheck.lastChecked, SEEDED_CHECKED_AT);
  assert.equal(supplierCalls, 0);

  const insideHtml = renderNodes(
    withdrawalReviewScreen(
      reviewInput(insideAffected.noticeCheck, AFFECTED_VERSION),
    ).body,
  );
  assert.match(insideHtml, /starter \(1\.2\.0\) is withdrawn/);
  assert.match(insideHtml, reasonPattern);
  assert.match(insideHtml, issuedPattern);
  assert.match(insideHtml, seededCheckedPattern);
  assert.doesNotMatch(insideHtml, /saved result is stale/i);

  const insideControlHtml = renderNodes(
    withdrawalReviewScreen(
      reviewInput(insideControl.noticeCheck, CONTROL_VERSION),
    ).body,
  );
  assert.match(insideControlHtml, /No withdrawn or on-hold notice/i);
  assert.match(insideControlHtml, seededCheckedPattern);

  // Exact inclusive boundary across the repeated 01:45:00 local time.
  assert.equal(
    needsRefresh(seededSaved, new Date(exactBoundaryMs), HOUR_MS),
    false,
  );
  const boundaryAffected = await openCache({
    storage,
    nowMs: exactBoundaryMs,
    supplier: () => {
      supplierCalls += 1;
      throw new Error("exact boundary must still be fresh");
    },
  }).check({ belt: BELT, version: AFFECTED_VERSION });
  assert.equal(boundaryAffected.refreshed, false);
  assert.equal(boundaryAffected.source, "cache");
  assert.equal(boundaryAffected.noticeCheck.stale, false);
  assert.equal(supplierCalls, 0);

  // Just outside maxAgeMs with unavailable supplier: keep stale warning and require a person.
  assert.equal(
    needsRefresh(seededSaved, new Date(justOutsideMs), HOUR_MS),
    true,
  );
  const offlineCache = openCache({
    storage,
    nowMs: justOutsideMs,
    supplier: () => {
      supplierCalls += 1;
      throw new Error("synthetic supplier unavailable after offset change");
    },
  });

  const staleAffected = await offlineCache.check({
    belt: BELT,
    version: AFFECTED_VERSION,
  });
  assert.equal(supplierCalls, 1);
  assert.equal(staleAffected.refreshed, false);
  assert.equal(staleAffected.source, "cache");
  assert.match(staleAffected.refreshError, /synthetic supplier unavailable/);
  assert.equal(staleAffected.noticeCheck.stale, true);
  assert.equal(staleAffected.noticeCheck.status, "warn");
  assert.equal(staleAffected.noticeCheck.needsPerson, true);
  assert.equal(staleAffected.noticeCheck.notice.reason, REASON);
  assert.equal(staleAffected.noticeCheck.notice.at, ISSUED_AT);
  assert.equal(staleAffected.noticeCheck.lastChecked, SEEDED_CHECKED_AT);
  assert.equal(storage.writes, 0);
  assert.equal(storage.readRaw(CACHE_PATH), initialRaw);

  const staleChronology = withdrawalDateChronology({
    notice: staleAffected.noticeCheck.notice,
    sourceList: staleAffected.saved.list,
    noticeCheck: staleAffected.noticeCheck,
  });
  assert.deepEqual(
    staleChronology.map(({ meaning, label, date }) => ({
      meaning,
      label,
      date,
    })),
    [
      { meaning: "notice-issued", label: "Notice issued", date: ISSUED_AT },
      {
        meaning: "list-generated",
        label: "List generated",
        date: GENERATED_AT,
      },
      {
        meaning: "last-checked",
        label: "Last checked",
        date: SEEDED_CHECKED_AT,
      },
    ],
  );
  assert.notEqual(staleChronology[2].date, staleChronology[0].date);
  assert.notEqual(staleChronology[2].date, staleChronology[1].date);

  const staleInput = reviewInput(staleAffected.noticeCheck, AFFECTED_VERSION);
  const staleScreen = withdrawalReviewScreen(staleInput);
  assert.equal(staleScreen.stage, "notice-review");
  const staleHtml = renderNodes(staleScreen.body);
  assert.match(staleHtml, /starter \(1\.2\.0\) is withdrawn/);
  assert.match(staleHtml, reasonPattern);
  assert.match(staleHtml, issuedPattern);
  assert.match(staleHtml, seededCheckedPattern);
  assert.match(staleHtml, /saved result is stale/i);
  assert.match(staleHtml, /Review notice and continue/);
  assert.doesNotMatch(staleHtml, /name="action" value="load-items"/);

  // An unrelated action must keep the person-review gate closed.
  const keptGate = readWithdrawalReviewAction(
    { request: [`request-${AFFECTED_VERSION}`], action: ["load-items"] },
    staleInput,
  );
  assert.equal(keptGate.stage, "notice-review");

  const staleControl = await offlineCache.check({
    belt: BELT,
    version: CONTROL_VERSION,
  });
  assert.equal(supplierCalls, 2);
  assert.equal(staleControl.refreshed, false);
  assert.equal(staleControl.source, "cache");
  assert.match(staleControl.refreshError, /synthetic supplier unavailable/);
  assert.equal(staleControl.noticeCheck.stale, true);
  assert.equal(staleControl.noticeCheck.status, "unknown");
  assert.equal(staleControl.noticeCheck.needsPerson, false);
  assert.equal(staleControl.noticeCheck.notice, null);
  assert.equal(staleControl.noticeCheck.lastChecked, SEEDED_CHECKED_AT);
  assert.equal(storage.writes, 0);

  const staleControlHtml = renderNodes(
    withdrawalReviewScreen(
      reviewInput(staleControl.noticeCheck, CONTROL_VERSION),
    ).body,
  );
  assert.match(
    staleControlHtml,
    /unknown because the saved list is out of date/i,
  );
  assert.match(staleControlHtml, seededCheckedPattern);
  assert.doesNotMatch(staleControlHtml, /No withdrawn or on-hold notice/i);

  // Successful refresh after the offset change updates lastChecked and clears staleness.
  const refreshedList = makeList(REFRESHED_GENERATED_AT, ISSUED_AT);
  const refreshedCache = openCache({
    storage,
    nowMs: refreshMs,
    supplier: () => {
      supplierCalls += 1;
      return refreshedList;
    },
  });

  const refreshedAffected = await refreshedCache.check({
    belt: BELT,
    version: AFFECTED_VERSION,
  });
  const expectedCheckedIso = new Date(refreshMs).toISOString();
  assert.equal(supplierCalls, 3);
  assert.equal(storage.writes, 1);
  assert.equal(refreshedAffected.refreshed, true);
  assert.equal(refreshedAffected.source, "supplier");
  assert.equal(refreshedAffected.refreshError, null);
  assert.equal(refreshedAffected.saved.checkedAt, expectedCheckedIso);
  assert.equal(
    refreshedAffected.saved.list.generated_at,
    REFRESHED_GENERATED_AT,
  );
  assert.equal(refreshedAffected.noticeCheck.stale, false);
  assert.equal(refreshedAffected.noticeCheck.status, "warn");
  assert.equal(refreshedAffected.noticeCheck.needsPerson, true);
  assert.equal(refreshedAffected.noticeCheck.lastChecked, expectedCheckedIso);
  assert.equal(refreshedAffected.noticeCheck.notice.at, ISSUED_AT);

  const refreshedChronology = withdrawalDateChronology({
    notice: refreshedAffected.noticeCheck.notice,
    sourceList: refreshedAffected.saved.list,
    noticeCheck: refreshedAffected.noticeCheck,
  });
  assert.deepEqual(
    refreshedChronology.map(({ meaning, date }) => ({ meaning, date })),
    [
      { meaning: "notice-issued", date: ISSUED_AT },
      { meaning: "list-generated", date: REFRESHED_GENERATED_AT },
      { meaning: "last-checked", date: expectedCheckedIso },
    ],
  );
  assert.notEqual(refreshedChronology[2].date, refreshedChronology[0].date);
  assert.notEqual(refreshedChronology[2].date, refreshedChronology[1].date);

  const refreshedHtml = renderNodes(
    withdrawalReviewScreen(
      reviewInput(refreshedAffected.noticeCheck, AFFECTED_VERSION),
    ).body,
  );
  assert.match(refreshedHtml, /starter \(1\.2\.0\) is withdrawn/);
  assert.match(refreshedHtml, reasonPattern);
  assert.match(refreshedHtml, issuedPattern);
  assert.match(
    refreshedHtml,
    new RegExp(`Last checked: ${escapeRegExp(expectedCheckedIso)}`),
  );
  assert.doesNotMatch(refreshedHtml, /saved result is stale/i);

  // Control version now reads clear from the freshly saved cache without another fetch.
  const refreshedControl = await refreshedCache.check({
    belt: BELT,
    version: CONTROL_VERSION,
  });
  assert.equal(supplierCalls, 3);
  assert.equal(refreshedControl.refreshed, false);
  assert.equal(refreshedControl.source, "cache");
  assert.equal(refreshedControl.noticeCheck.stale, false);
  assert.equal(refreshedControl.noticeCheck.status, "clear");
  assert.equal(refreshedControl.noticeCheck.needsPerson, false);
  assert.equal(refreshedControl.noticeCheck.lastChecked, expectedCheckedIso);

  const refreshedControlHtml = renderNodes(
    withdrawalReviewScreen(
      reviewInput(refreshedControl.noticeCheck, CONTROL_VERSION),
    ).body,
  );
  assert.match(refreshedControlHtml, /No withdrawn or on-hold notice/i);
  assert.match(
    refreshedControlHtml,
    new RegExp(`Last checked: ${escapeRegExp(expectedCheckedIso)}`),
  );
});

test("direct checkBeltNotice matches cache freshness for repeated-hour timestamps", () => {
  const saved = {
    list: makeList(GENERATED_AT, ISSUED_AT),
    checkedAt: SEEDED_CHECKED_AT,
  };

  const freshCheck = checkBeltNotice({
    belt: BELT,
    version: AFFECTED_VERSION,
    saved,
    now: new Date(JUST_INSIDE_AT),
    maxAgeMs: HOUR_MS,
  });
  assert.equal(freshCheck.stale, false);
  assert.equal(freshCheck.status, "warn");
  assert.equal(freshCheck.needsPerson, true);
  assert.equal(freshCheck.lastChecked, SEEDED_CHECKED_AT);

  const staleCheck = checkBeltNotice({
    belt: BELT,
    version: AFFECTED_VERSION,
    saved,
    now: new Date(JUST_OUTSIDE_AT),
    maxAgeMs: HOUR_MS,
  });
  assert.equal(staleCheck.stale, true);
  assert.equal(staleCheck.status, "warn");
  assert.equal(staleCheck.needsPerson, true);
  assert.equal(staleCheck.lastChecked, SEEDED_CHECKED_AT);
  assert.match(staleCheck.text, /saved list is out of date/i);

  const controlStale = checkBeltNotice({
    belt: BELT,
    version: CONTROL_VERSION,
    saved,
    now: new Date(JUST_OUTSIDE_AT),
    maxAgeMs: HOUR_MS,
  });
  assert.equal(controlStale.stale, true);
  assert.equal(controlStale.status, "unknown");
  assert.equal(controlStale.needsPerson, false);
  assert.equal(controlStale.lastChecked, SEEDED_CHECKED_AT);
});
