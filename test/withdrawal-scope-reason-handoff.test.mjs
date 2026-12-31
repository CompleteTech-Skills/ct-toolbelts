import test from "node:test";
import assert from "node:assert/strict";
import { readBeltNotices } from "../packages/core/src/belt-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { withdrawalReasonChangeReview } from "../packages/picker/src/withdrawal-reason-change-review.ts";
import { reviewWithdrawalVersionScope } from "../packages/picker/src/withdrawal-version-scope-review.ts";

const DAY = 24 * 60 * 60 * 1000;
const MAX_AGE_MS = 3 * DAY;

const INITIAL_NOW = new Date("2026-12-28T12:00:00.000Z");
const REFRESHED_NOW = new Date("2026-12-30T12:00:00.000Z");
const STALE_NOW = new Date("2027-01-05T12:00:00.000Z");

const PREVIOUS_GENERATED_AT = "2026-12-27T09:00:00.000Z";
const PREVIOUS_CHECKED_AT = "2026-12-27T10:00:00.000Z";
const PREVIOUS_ISSUED_AT = "2026-12-26T08:00:00.000Z";

const REFRESH_GENERATED_AT = "2026-12-29T09:00:00.000Z";
const REFRESH_CHECKED_AT = "2026-12-29T10:00:00.000Z";
const V1_ISSUED_AT = "2026-12-28T15:00:00.000Z";
const V2_ISSUED_AT = "2026-12-29T07:30:00.000Z";

const BELT = "starter";
const WHOLE_BELT_REASON =
  "Synthetic whole-belt withdrawal pending version audit.";
const REASON_V1 = "Synthetic issue affecting only starter 1.0.0.";
const REASON_V2 = "Synthetic separate issue affecting only starter 2.0.0.";

function deepFreeze(value) {
  if (value !== null && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
  return value;
}

function makeEntries() {
  return deepFreeze([
    { id: "saved-v1", source: "saved", beltName: BELT, version: "1.0.0" },
    { id: "imported-v1", source: "imported", beltName: BELT, version: "1.0.0" },
    { id: "saved-v2", source: "saved", beltName: BELT, version: "2.0.0" },
    { id: "imported-v2", source: "imported", beltName: BELT, version: "2.0.0" },
    { id: "saved-v3", source: "saved", beltName: BELT, version: "3.0.0" },
    { id: "imported-v3", source: "imported", beltName: BELT, version: "3.0.0" },
  ]);
}

function makePreviousSnapshot() {
  return deepFreeze({
    list: readBeltNotices({
      format_version: 1,
      generated_at: PREVIOUS_GENERATED_AT,
      notices: [
        {
          belt: BELT,
          version: null,
          state: "withdrawn",
          reason: WHOLE_BELT_REASON,
          at: PREVIOUS_ISSUED_AT,
        },
      ],
    }),
    checkedAt: PREVIOUS_CHECKED_AT,
  });
}

function makeRefreshedSnapshot() {
  return deepFreeze({
    list: readBeltNotices({
      format_version: 1,
      generated_at: REFRESH_GENERATED_AT,
      notices: [
        {
          belt: BELT,
          version: "1.0.0",
          state: "withdrawn",
          reason: REASON_V1,
          at: V1_ISSUED_AT,
        },
        {
          belt: BELT,
          version: "2.0.0",
          state: "withdrawn",
          reason: REASON_V2,
          at: V2_ISSUED_AT,
        },
      ],
    }),
    checkedAt: REFRESH_CHECKED_AT,
  });
}

function pairById(previousReview, currentReview) {
  const previousById = new Map(previousReview.rows.map((row) => [row.id, row]));
  return currentReview.rows.map((current) => {
    const previous = previousById.get(current.id);
    assert.ok(previous, `Missing previous row for ${current.id}`);
    return { previous, current };
  });
}

function handoff(previous, current) {
  const view = withdrawalReasonChangeReview({
    belt: current.beltName,
    version: current.version,
    previousBelt: previous.beltName,
    previousVersion: previous.version,
    previous: previous.noticeCheck,
    current: current.noticeCheck,
  });
  return { view, html: renderNodes(view.body) };
}

test("fresh refresh splits one whole-belt withdrawal into separate reasons for saved and imported copies", () => {
  const entries = makeEntries();
  const previousSnapshot = makePreviousSnapshot();
  const refreshedSnapshot = makeRefreshedSnapshot();
  const entriesBefore = JSON.stringify(entries);
  const previousBefore = JSON.stringify(previousSnapshot);
  const refreshedBefore = JSON.stringify(refreshedSnapshot);

  const previousReview = reviewWithdrawalVersionScope({
    entries,
    saved: previousSnapshot,
    now: INITIAL_NOW,
    maxAgeMs: MAX_AGE_MS,
  });
  const currentReview = reviewWithdrawalVersionScope({
    entries,
    saved: refreshedSnapshot,
    now: REFRESHED_NOW,
    maxAgeMs: MAX_AGE_MS,
  });

  for (const row of previousReview.rows) {
    assert.equal(row.scope, "whole-belt");
    assert.equal(row.noticeCheck.status, "warn");
    assert.equal(row.noticeCheck.needsPerson, true);
    assert.equal(row.noticeCheck.stale, false);
    assert.equal(row.noticeCheck.lastChecked, PREVIOUS_CHECKED_AT);
    assert.equal(row.noticeCheck.notice?.version, null);
    assert.equal(row.noticeCheck.notice?.reason, WHOLE_BELT_REASON);
  }

  const pairs = pairById(previousReview, currentReview);
  assert.equal(pairs.length, 6);

  const expectedByVersion = new Map([
    [
      "1.0.0",
      {
        ownReason: REASON_V1,
        otherReason: REASON_V2,
        ownIssuedAt: V1_ISSUED_AT,
        otherIssuedAt: V2_ISSUED_AT,
      },
    ],
    [
      "2.0.0",
      {
        ownReason: REASON_V2,
        otherReason: REASON_V1,
        ownIssuedAt: V2_ISSUED_AT,
        otherIssuedAt: V1_ISSUED_AT,
      },
    ],
  ]);

  for (const { previous, current } of pairs) {
    assert.equal(current.noticeCheck.lastChecked, REFRESH_CHECKED_AT);
    assert.equal(current.noticeCheck.stale, false);
    const { view, html } = handoff(previous, current);

    assert.ok(
      html.includes(`Current notice status for ${BELT} (${current.version})`),
    );
    assert.ok(html.includes("Earlier saved result (historical)"));
    assert.ok(html.includes(`Checked: ${PREVIOUS_CHECKED_AT}.`));
    assert.ok(html.includes(WHOLE_BELT_REASON));

    const named = expectedByVersion.get(current.version);
    if (named) {
      assert.equal(current.scope, "version");
      assert.equal(current.noticeCheck.status, "warn");
      assert.equal(current.noticeCheck.needsPerson, true);
      assert.equal(current.noticeCheck.notice?.version, current.version);
      assert.equal(current.noticeCheck.notice?.reason, named.ownReason);
      assert.equal(current.noticeCheck.notice?.at, named.ownIssuedAt);

      assert.ok(html.includes("Current notice: withdrawn."));
      assert.ok(html.includes(`Reason: ${named.ownReason}`));
      assert.ok(html.includes(`Notice issued: ${named.ownIssuedAt}`));
      assert.ok(html.includes(`Applies to: version ${current.version}`));
      assert.ok(
        html.includes(
          `The saved list was last checked on ${REFRESH_CHECKED_AT}.`,
        ),
      );
      assert.ok(
        html.includes("Reason changed; the notice state is unchanged."),
      );
      assert.ok(html.includes("You can still choose to load it."));
      assert.ok(view.announcement.includes("You can still choose to load it."));
      assert.ok(view.announcement.includes(named.ownReason));
      assert.ok(view.announcement.includes(REFRESH_CHECKED_AT));

      assert.equal(html.includes(named.otherReason), false);
      assert.equal(html.includes(named.otherIssuedAt), false);
      assert.equal(view.announcement.includes(named.otherReason), false);
    } else {
      assert.equal(current.version, "3.0.0");
      assert.equal(current.scope, null);
      assert.equal(current.noticeCheck.status, "clear");
      assert.equal(current.noticeCheck.needsPerson, false);
      assert.equal(current.noticeCheck.notice, null);

      assert.ok(
        html.includes(
          `No withdrawn or on-hold notice for ${BELT} appears in the current saved list.`,
        ),
      );
      assert.ok(
        html.includes(
          "The current saved result has no matching notice. This comparison alone does not establish that the earlier notice was lifted.",
        ),
      );
      assert.equal(html.includes(REASON_V1), false);
      assert.equal(html.includes(REASON_V2), false);
      assert.equal(html.includes("Applies to: version 1.0.0"), false);
      assert.equal(html.includes("Applies to: version 2.0.0"), false);
      assert.equal(view.announcement.includes(REASON_V1), false);
      assert.equal(view.announcement.includes(REASON_V2), false);
    }
  }

  assert.equal(JSON.stringify(entries), entriesBefore);
  assert.equal(JSON.stringify(previousSnapshot), previousBefore);
  assert.equal(JSON.stringify(refreshedSnapshot), refreshedBefore);
});

test("stale offline repeat retains version-scoped warnings and marks the absent version unknown", () => {
  const entries = makeEntries();
  const previousReview = reviewWithdrawalVersionScope({
    entries,
    saved: makePreviousSnapshot(),
    now: INITIAL_NOW,
    maxAgeMs: MAX_AGE_MS,
  });
  const staleReview = reviewWithdrawalVersionScope({
    entries,
    saved: makeRefreshedSnapshot(),
    now: STALE_NOW,
    maxAgeMs: MAX_AGE_MS,
  });

  for (const { previous, current } of pairById(previousReview, staleReview)) {
    assert.equal(current.noticeCheck.stale, true);
    assert.equal(current.noticeCheck.lastChecked, REFRESH_CHECKED_AT);
    const { view, html } = handoff(previous, current);

    assert.ok(
      html.includes(`Current notice status for ${BELT} (${current.version})`),
    );
    assert.ok(html.includes("out of date"));
    assert.ok(html.includes(`last checked on ${REFRESH_CHECKED_AT}.`));
    assert.ok(html.includes("Earlier saved result (historical)"));
    assert.ok(html.includes(`Checked: ${PREVIOUS_CHECKED_AT}.`));
    assert.ok(html.includes(WHOLE_BELT_REASON));

    if (current.version === "1.0.0" || current.version === "2.0.0") {
      const ownReason = current.version === "1.0.0" ? REASON_V1 : REASON_V2;
      const otherReason = current.version === "1.0.0" ? REASON_V2 : REASON_V1;
      assert.equal(current.scope, "version");
      assert.equal(current.noticeCheck.status, "warn");
      assert.equal(current.noticeCheck.needsPerson, true);
      assert.ok(html.includes(`Applies to: version ${current.version}`));
      assert.ok(html.includes(`Reason: ${ownReason}`));
      assert.ok(html.includes("The saved list is out of date."));
      assert.ok(html.includes("You can still choose to load it."));
      assert.ok(view.announcement.includes("You can still choose to load it."));
      assert.equal(html.includes(otherReason), false);
      assert.equal(view.announcement.includes(otherReason), false);
    } else {
      assert.equal(current.version, "3.0.0");
      assert.equal(current.scope, null);
      assert.equal(current.noticeCheck.status, "unknown");
      assert.equal(current.noticeCheck.needsPerson, false);
      assert.equal(current.noticeCheck.notice, null);
      assert.ok(
        html.includes(
          `The notice status for ${BELT} is unknown because the saved list is out of date. The list was last checked on ${REFRESH_CHECKED_AT}.`,
        ),
      );
      assert.ok(
        html.includes(
          "The current status is unknown. We cannot confirm that the earlier notice was lifted while offline.",
        ),
      );
      assert.equal(html.includes(REASON_V1), false);
      assert.equal(html.includes(REASON_V2), false);
      assert.equal(view.announcement.includes(REASON_V1), false);
      assert.equal(view.announcement.includes(REASON_V2), false);
    }
  }
});

test("cross-version pairs are not compared and do not transfer reasons across versions", () => {
  const entries = makeEntries();
  const previousReview = reviewWithdrawalVersionScope({
    entries,
    saved: makePreviousSnapshot(),
    now: INITIAL_NOW,
    maxAgeMs: MAX_AGE_MS,
  });
  const currentReview = reviewWithdrawalVersionScope({
    entries,
    saved: makeRefreshedSnapshot(),
    now: REFRESHED_NOW,
    maxAgeMs: MAX_AGE_MS,
  });

  const prevV1 = previousReview.rows.find((row) => row.id === "saved-v1");
  const currV2 = currentReview.rows.find((row) => row.id === "imported-v2");
  const prevV2 = previousReview.rows.find((row) => row.id === "imported-v2");
  const currV3 = currentReview.rows.find((row) => row.id === "saved-v3");
  assert.ok(prevV1 && currV2 && prevV2 && currV3);

  const mismatched = [handoff(prevV1, currV2), handoff(prevV2, currV3)];
  for (const { view, html } of mismatched) {
    assert.ok(
      html.includes(
        "A different belt selection was made, so these notice results were not compared.",
      ),
    );
    assert.equal(html.includes("Earlier saved result (historical)"), false);
    assert.equal(html.includes(WHOLE_BELT_REASON), false);
    assert.equal(html.includes("Reason changed;"), false);
    assert.equal(view.announcement.includes(WHOLE_BELT_REASON), false);
  }
  assert.equal(mismatched[0].html.includes(REASON_V1), false);
  assert.ok(mismatched[0].html.includes(REASON_V2));
  assert.equal(mismatched[1].html.includes(REASON_V1), false);
  assert.equal(mismatched[1].html.includes(REASON_V2), false);
});

test("duplicate entry ids are rejected without mutating saved fixtures", () => {
  const saved = makePreviousSnapshot();
  const snapshotBefore = JSON.stringify(saved);
  assert.throws(
    () =>
      reviewWithdrawalVersionScope({
        entries: [
          { id: "dup", source: "saved", beltName: BELT, version: "1.0.0" },
          { id: "dup", source: "imported", beltName: BELT, version: "2.0.0" },
        ],
        saved,
        now: INITIAL_NOW,
        maxAgeMs: MAX_AGE_MS,
      }),
    /Duplicate library belt entry id: dup/,
  );
  assert.equal(JSON.stringify(saved), snapshotBefore);
});
