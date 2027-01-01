import test from "node:test";
import assert from "node:assert/strict";
import {
  checkBeltNotice,
  readBeltNotices,
} from "../packages/core/src/belt-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  readWithdrawalAffectedCopyNavigationAction,
  withdrawalAffectedCopyNavigation,
} from "../packages/picker/src/withdrawal-affected-copy-navigation.ts";
import { withdrawalReasonChangeReview } from "../packages/picker/src/withdrawal-reason-change-review.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const INITIAL_CHECKED_AT = "2026-12-27T10:00:00.000Z";
const UPDATED_CHECKED_AT = "2026-12-29T10:00:00.000Z";
const FRESH_NOW = new Date("2026-12-30T12:00:00.000Z");
const OFFLINE_STALE_NOW = new Date("2027-01-05T12:00:00.000Z");
const MAX_AGE_MS = 3 * DAY_MS;

function makeBelt(requestId, name) {
  return {
    requestId,
    name,
    description: "Synthetic fixture belt.",
    warning: { display: "10", level: "good", text: "No score warning." },
    items: [],
  };
}

function makeEntry(id, source, beltName, version) {
  return {
    id,
    source,
    beltName,
    version,
    belt: makeBelt(`req-${id}`, `${beltName} ${version}`),
  };
}

function makeNotice(overrides = {}) {
  return {
    belt: "shared-belt",
    version: "1.0.0",
    state: "on-hold",
    reason: "Initial fixture review reason.",
    at: "2026-12-27T08:00:00.000Z",
    ...overrides,
  };
}

function makeList(notices, generatedAt = "2026-12-29T09:00:00.000Z") {
  return readBeltNotices({
    format_version: 1,
    generated_at: generatedAt,
    notices,
  });
}

function makeInput({
  entries,
  notices,
  checkedAt = INITIAL_CHECKED_AT,
  now = FRESH_NOW,
  generatedAt = "2026-12-29T09:00:00.000Z",
}) {
  return {
    entries,
    saved:
      checkedAt === null
        ? null
        : {
            list: makeList(notices, generatedAt),
            checkedAt,
          },
    now,
    maxAgeMs: MAX_AGE_MS,
  };
}

function checkEntry(entry, saved, now = FRESH_NOW) {
  return checkBeltNotice({
    belt: entry.beltName,
    version: entry.version,
    saved,
    now,
    maxAgeMs: MAX_AGE_MS,
  });
}

function countOpenButtons(html) {
  return (html.match(/value="open-affected-copy-review"/g) ?? []).length;
}

const LIBRARY_ENTRIES = [
  makeEntry("saved-v1", "saved", "shared-belt", "1.0.0"),
  makeEntry("imported-v1", "imported", "shared-belt", "1.0.0"),
  makeEntry("saved-v2", "saved", "shared-belt", "2.0.0"),
  makeEntry("imported-v2", "imported", "shared-belt", "2.0.0"),
  makeEntry("saved-v3", "saved", "shared-belt", "3.0.0"),
  makeEntry("other-v1", "imported", "other-belt", "1.0.0"),
];

test("revising one reason, withdrawing another version, and clearing a notice updates reasons per copy", () => {
  const initialNotices = [
    makeNotice({
      version: "1.0.0",
      state: "on-hold",
      reason: "V1 initial hold reason.",
    }),
    makeNotice({
      version: "3.0.0",
      state: "on-hold",
      reason: "V3 earlier hold reason.",
    }),
  ];
  const updatedNotices = [
    makeNotice({
      version: "1.0.0",
      state: "on-hold",
      reason: "V1 revised hold reason.",
      at: "2026-12-29T08:00:00.000Z",
    }),
    makeNotice({
      version: "2.0.0",
      state: "withdrawn",
      reason: "V2 newly withdrawn reason.",
      at: "2026-12-29T08:30:00.000Z",
    }),
  ];

  const initialInput = makeInput({
    entries: LIBRARY_ENTRIES,
    notices: initialNotices,
    checkedAt: INITIAL_CHECKED_AT,
    generatedAt: "2026-12-27T09:00:00.000Z",
  });
  const updatedInput = makeInput({
    entries: LIBRARY_ENTRIES,
    notices: updatedNotices,
    checkedAt: UPDATED_CHECKED_AT,
    generatedAt: "2026-12-29T09:00:00.000Z",
  });

  // V1 (saved and imported): reason revised, state unchanged, no V2/V3 leakage
  for (const id of ["saved-v1", "imported-v1"]) {
    const entry = LIBRARY_ENTRIES.find((candidate) => candidate.id === id);
    const review = withdrawalReasonChangeReview({
      belt: entry.beltName,
      version: entry.version,
      previousBelt: entry.beltName,
      previousVersion: entry.version,
      previous: checkEntry(entry, initialInput.saved),
      current: checkEntry(entry, updatedInput.saved),
    });
    const html = renderNodes(review.body);
    assert.match(html, /Reason changed; the notice state is unchanged\./);
    assert.match(html, /V1 revised hold reason\./);
    assert.match(html, /Earlier saved result \(historical\)/);
    assert.match(html, /V1 initial hold reason\./);
    assert.doesNotMatch(html, /V2 newly withdrawn reason\./);
    assert.doesNotMatch(html, /V3 earlier hold reason\./);
  }

  // V2 (saved and imported): newly withdrawn version receives only V2's reason
  for (const id of ["saved-v2", "imported-v2"]) {
    const entry = LIBRARY_ENTRIES.find((candidate) => candidate.id === id);
    const review = withdrawalReasonChangeReview({
      belt: entry.beltName,
      version: entry.version,
      previousBelt: entry.beltName,
      previousVersion: entry.version,
      previous: checkEntry(entry, initialInput.saved),
      current: checkEntry(entry, updatedInput.saved),
    });
    const html = renderNodes(review.body);
    assert.match(html, /New version-specific notice applies to 2\.0\.0\./);
    assert.match(html, /Current notice: withdrawn\./);
    assert.match(html, /V2 newly withdrawn reason\./);
    assert.doesNotMatch(html, /V1 revised hold reason\./);
    assert.doesNotMatch(html, /V3 earlier hold reason\./);
  }

  // V3: previous notice cleared before revisiting; does not claim lifted
  const v3Entry = LIBRARY_ENTRIES.find(
    (candidate) => candidate.id === "saved-v3",
  );
  const v3Review = withdrawalReasonChangeReview({
    belt: v3Entry.beltName,
    version: v3Entry.version,
    previousBelt: v3Entry.beltName,
    previousVersion: v3Entry.version,
    previous: checkEntry(v3Entry, initialInput.saved),
    current: checkEntry(v3Entry, updatedInput.saved),
  });
  const v3Html = renderNodes(v3Review.body);
  assert.match(v3Html, /no matching notice/);
  assert.match(v3Html, /does not establish that the earlier notice was lifted/);
  assert.match(v3Html, /V3 earlier hold reason\./);
  assert.doesNotMatch(v3Html, /V1 revised hold reason\./);
  assert.doesNotMatch(v3Html, /V2 newly withdrawn reason\./);

  // Unrelated belt sharing version 1.0.0 is not affected by shared-belt notices
  const otherEntry = LIBRARY_ENTRIES.find(
    (candidate) => candidate.id === "other-v1",
  );
  const otherCheck = checkEntry(otherEntry, updatedInput.saved);
  assert.equal(otherCheck.status, "clear");
  assert.equal(otherCheck.notice, null);
});

test("navigation skips resolved entries and scopes affected copies to matching belt and version", () => {
  const updatedNotices = [
    makeNotice({
      version: "1.0.0",
      state: "on-hold",
      reason: "V1 revised hold reason.",
      at: "2026-12-29T08:00:00.000Z",
    }),
    makeNotice({
      version: "2.0.0",
      state: "withdrawn",
      reason: "V2 newly withdrawn reason.",
      at: "2026-12-29T08:30:00.000Z",
    }),
  ];
  const updatedInput = makeInput({
    entries: LIBRARY_ENTRIES,
    notices: updatedNotices,
    checkedAt: UPDATED_CHECKED_AT,
  });

  // Revisiting the cleared V3 selection returns unavailable
  const revisitedV3 = withdrawalAffectedCopyNavigation(
    updatedInput,
    "saved-v3",
  );
  assert.equal(revisitedV3.stage, "unavailable");
  assert.match(renderNodes(revisitedV3.body), /no current warning to review/i);

  // Navigating from saved-v1 marks only V1 copies affected and skips resolved V3 and other-belt
  const nav = withdrawalAffectedCopyNavigation(updatedInput, "saved-v1");
  assert.equal(nav.stage, "copies");
  assert.equal(nav.scope, "version");
  assert.deepEqual(
    nav.rows.map((row) => [
      row.id,
      row.affected,
      row.requiresSeparateCheck,
      row.noticeRow.noticeCheck.needsPerson,
    ]),
    [
      ["saved-v1", true, false, true],
      ["imported-v1", true, false, true],
      ["saved-v2", false, true, true],
      ["imported-v2", false, true, true],
      ["saved-v3", false, true, false],
      ["other-v1", false, true, false],
    ],
  );

  const navHtml = renderNodes(nav.body);
  assert.equal(countOpenButtons(navHtml), 4);
  assert.doesNotMatch(navHtml, /library ID saved-v3/);
  assert.doesNotMatch(navHtml, /library ID other-v1/);

  // Attempting to open the resolved V3 entry stays on navigation without opening a review
  const skippedAction = readWithdrawalAffectedCopyNavigationAction(
    { action: ["open-affected-copy-review"], entry: ["saved-v3"] },
    updatedInput,
    "saved-v1",
  );
  assert.equal(skippedAction.stage, "copies");
  assert.equal(skippedAction.selectedId, "saved-v1");
});

test("opening an affected copy keeps the user's choice available without invoking a load or changing policy", () => {
  const notices = [
    makeNotice({
      version: "1.0.0",
      state: "on-hold",
      reason: "V1 revised hold reason.",
    }),
    makeNotice({
      version: "2.0.0",
      state: "withdrawn",
      reason: "V2 newly withdrawn reason.",
    }),
  ];
  const snapshot = Object.freeze({
    list: makeList(notices),
    checkedAt: UPDATED_CHECKED_AT,
  });
  const frozenEntries = LIBRARY_ENTRIES.map((entry) =>
    Object.freeze({ ...entry, belt: Object.freeze({ ...entry.belt }) }),
  );
  const input = {
    entries: frozenEntries,
    saved: snapshot,
    now: FRESH_NOW,
    maxAgeMs: MAX_AGE_MS,
  };

  // Open imported-v2 from saved-v1 navigation: exact library ID and only V2 reason shown
  const review = readWithdrawalAffectedCopyNavigationAction(
    { action: ["open-affected-copy-review"], entry: ["imported-v2"] },
    input,
    "saved-v1",
  );
  assert.equal(review.stage, "notice-review");
  assert.equal(review.entryId, "imported-v2");

  const html = renderNodes(review.body);
  assert.match(html, /shared-belt \(2\.0\.0\) is withdrawn/);
  assert.match(html, /V2 newly withdrawn reason\./);
  assert.doesNotMatch(html, /V1 revised hold reason\./);
  // Read-only review does not invoke a load or emit policy-changing actions
  assert.doesNotMatch(
    html,
    /value="(?:review-notice|cancel-notice|load|install|approve)"/,
  );
  assert.match(html, /value="back-to-overview"/);
  assert.equal(snapshot.checkedAt, UPDATED_CHECKED_AT);
});

test("offline refresh retains the actual last-check date and marks stale or missing data without lifting notices", () => {
  const previousNotices = [
    makeNotice({
      version: "1.0.0",
      state: "withdrawn",
      reason: "V1 withdrawn before going offline.",
    }),
  ];
  const priorInput = makeInput({
    entries: LIBRARY_ENTRIES,
    notices: previousNotices,
    checkedAt: UPDATED_CHECKED_AT,
    now: FRESH_NOW,
  });
  // Offline refresh using the same cached snapshot after maxAgeMs has elapsed
  const staleOfflineInput = makeInput({
    entries: LIBRARY_ENTRIES,
    notices: previousNotices,
    checkedAt: UPDATED_CHECKED_AT,
    now: OFFLINE_STALE_NOW,
  });

  const staleNav = withdrawalAffectedCopyNavigation(
    staleOfflineInput,
    "saved-v1",
  );
  assert.equal(staleNav.stage, "copies");
  const staleNavHtml = renderNodes(staleNav.body);
  assert.match(staleNavHtml, /Last checked: 2026-12-29T10:00:00\.000Z/);
  assert.match(staleNavHtml, /saved notice data is stale/);
  assert.doesNotMatch(staleNavHtml, /2027-01-05/);

  const v1Entry = LIBRARY_ENTRIES.find(
    (candidate) => candidate.id === "saved-v1",
  );
  const staleReview = withdrawalReasonChangeReview({
    belt: v1Entry.beltName,
    version: v1Entry.version,
    previousBelt: v1Entry.beltName,
    previousVersion: v1Entry.version,
    previous: checkEntry(v1Entry, priorInput.saved, FRESH_NOW),
    current: checkEntry(v1Entry, staleOfflineInput.saved, OFFLINE_STALE_NOW),
  });
  const staleReviewHtml = renderNodes(staleReview.body);
  assert.match(
    staleReviewHtml,
    /Freshness changed; the notice content and state are unchanged\./,
  );
  assert.match(staleReviewHtml, /2026-12-29T10:00:00\.000Z/);
  assert.doesNotMatch(staleReviewHtml, /2027-01-05/);

  // Missing offline snapshot does not claim the earlier notice was lifted
  const missingReview = withdrawalReasonChangeReview({
    belt: v1Entry.beltName,
    version: v1Entry.version,
    previousBelt: v1Entry.beltName,
    previousVersion: v1Entry.version,
    previous: checkEntry(v1Entry, priorInput.saved, FRESH_NOW),
    current: checkEntry(v1Entry, null, OFFLINE_STALE_NOW),
  });
  const missingHtml = renderNodes(missingReview.body);
  assert.match(missingHtml, /status is unknown/);
  assert.match(
    missingHtml,
    /cannot confirm that the earlier notice was lifted/,
  );
  assert.match(missingHtml, /V1 withdrawn before going offline\./);
  assert.match(missingHtml, /2026-12-29T10:00:00\.000Z/);
});

test("different belt or version selections are never compared against each other", () => {
  const notices = [
    makeNotice({
      version: "1.0.0",
      state: "on-hold",
      reason: "V1 hold reason.",
    }),
    makeNotice({
      version: "2.0.0",
      state: "withdrawn",
      reason: "V2 withdrawn reason.",
    }),
  ];
  const input = makeInput({
    entries: LIBRARY_ENTRIES,
    notices,
    checkedAt: UPDATED_CHECKED_AT,
  });
  const v1 = LIBRARY_ENTRIES.find((candidate) => candidate.id === "saved-v1");
  const v2 = LIBRARY_ENTRIES.find((candidate) => candidate.id === "saved-v2");

  const review = withdrawalReasonChangeReview({
    belt: v2.beltName,
    version: v2.version,
    previousBelt: v1.beltName,
    previousVersion: v1.version,
    previous: checkEntry(v1, input.saved),
    current: checkEntry(v2, input.saved),
  });
  const html = renderNodes(review.body);
  assert.match(html, /different belt selection/);
  assert.match(html, /V2 withdrawn reason\./);
  assert.doesNotMatch(html, /V1 hold reason\./);
  assert.doesNotMatch(html, /State changed from/);
});
