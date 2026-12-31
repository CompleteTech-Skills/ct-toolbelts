import assert from "node:assert/strict";
import test from "node:test";
import { checkBeltNotice } from "../packages/core/src/belt-notices.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import { reviewWithdrawalOfflineCopyAge } from "../packages/picker/src/withdrawal-offline-copy-age.ts";

const checkedAt = "2026-12-28T12:00:00.000Z";
const earlier = "2026-12-28T11:59:59.999Z";
const later = "2026-12-28T12:00:00.001Z";
const notice = {
  belt: "sample",
  version: "1.0.0",
  state: "withdrawn",
  at: "2026-12-26T10:00:00.000Z",
  reason: "Revision withdrawn for review.",
};

function input() {
  return {
    entries: [
      {
        id: "original",
        origin: "saved",
        name: "sample",
        version: "1.0.0",
        storedAt: earlier,
      },
      {
        id: "twin",
        origin: "imported",
        name: "sample",
        version: "1.0.0",
        storedAt: later,
      },
      {
        id: "other",
        origin: "saved",
        name: "sample",
        version: "2.0.0",
        storedAt: later,
      },
    ],
    saved: {
      checkedAt,
      list: {
        format_version: 1,
        generated_at: "2026-12-27T12:00:00.000Z",
        notices: [{ ...notice }],
      },
    },
    now: new Date("2026-12-29T12:00:00.000Z"),
    maxAgeMs: 86_400_000,
  };
}

test("saved and imported twins straddle the check but retain identical warnings", () => {
  const request = input();
  const before = structuredClone(request);
  const result = reviewWithdrawalOfflineCopyAge(request);
  assert.deepEqual(request, before);
  assert.equal(result.lastChecked, checkedAt);
  assert.equal(result.stale, false);
  assert.deepEqual(
    result.rows.map((row) => [row.id, row.timing, row.noticeCheck.status]),
    [
      ["original", "earlier", "warn"],
      ["twin", "later", "warn"],
      ["other", "later", "clear"],
    ],
  );
  for (const [i, entry] of request.entries.entries()) {
    assert.deepEqual(
      result.rows[i].noticeCheck,
      checkBeltNotice({
        belt: entry.name,
        version: entry.version,
        saved: request.saved,
        now: request.now,
        maxAgeMs: request.maxAgeMs,
      }),
    );
  }
  const { main, announcement } = renderUpdate(result.view);
  assert.ok(main.includes(checkedAt));
  assert.ok(announcement.includes(checkedAt));
  assert.match(announcement, /2 stored later/i);
  assert.match(main, /storage time alone.*withdrawn/i);
  assert.match(main, /you decide/i);
  const rows = main.match(/<tr>.*?<\/tr>/g).slice(1);
  assert.match(
    rows[0],
    /saved.*original.*earlier.*withdrawn.*Revision withdrawn/i,
  );
  assert.ok(rows[0].includes(earlier));
  assert.match(
    rows[1],
    /imported.*twin.*later.*withdrawn.*Revision withdrawn/i,
  );
  assert.ok(rows[1].includes(later));
  assert.match(rows[2], /2\.0\.0.*later.*no matching notice/i);
  assert.doesNotMatch(main, /<(form|button|input|a)\b/i);
});

test("equal instants and missing or invalid library times cannot establish order", () => {
  const request = input();
  request.saved.checkedAt = "2026-12-28T14:00:00+02:00";
  request.entries[0].storedAt = checkedAt;
  delete request.entries[1].storedAt;
  request.entries[2].storedAt = "2026-02-30T11:00:00.000Z";
  const { rows, view } = reviewWithdrawalOfflineCopyAge(request);
  assert.deepEqual(
    rows.map((row) => row.timing),
    Array(3).fill("indeterminate"),
  );
  assert.deepEqual(
    rows.map((row) => row.noticeCheck.needsPerson),
    [true, true, false],
  );
  const { main } = renderUpdate(view);
  assert.match(main, /same timestamp.*order.*unknown/i);
  assert.match(main, /storage time unavailable/i);
  assert.doesNotMatch(main, /2026-02-30/);
});

test("a list without a usable check date still warns, a missing list leaves every copy unknown", () => {
  const request = input();
  request.saved.checkedAt = "unavailable-date";
  const undated = reviewWithdrawalOfflineCopyAge(request);
  assert.equal(undated.lastChecked, null);
  assert.equal(undated.stale, true);
  assert.ok(undated.rows.every((row) => row.timing === "indeterminate"));
  assert.deepEqual(
    undated.rows.map((row) => row.noticeCheck.status),
    ["warn", "warn", "unknown"],
  );
  const { main } = renderUpdate(undated.view);
  assert.match(main, /check date.*unavailable/i);
  assert.match(undated.view.announcement, /order is unknown for all copies/i);
  assert.doesNotMatch(main, /unavailable-date/);
  assert.equal(main.split(notice.reason).length - 1, 2);

  const missing = reviewWithdrawalOfflineCopyAge({ ...request, saved: null });
  assert.equal(missing.lastChecked, null);
  assert.ok(
    missing.rows.every(
      (row) =>
        row.timing === "indeterminate" && row.noticeCheck.status === "unknown",
    ),
  );
  assert.match(renderUpdate(missing.view).main, /no saved check/i);
});

test("expiry preserves all matches and a supplied refresh recomputes both order and results", () => {
  const request = input();
  request.now = new Date(request.now.getTime() + 1);
  request.saved.list.notices.push({
    ...notice,
    state: "on-hold",
    version: null,
    reason: "All versions under review.",
  });
  const expired = reviewWithdrawalOfflineCopyAge(request);
  assert.equal(expired.stale, true);
  assert.ok(expired.rows.every((row) => row.noticeCheck.needsPerson));
  assert.equal(expired.rows[1].timing, "later");
  const old = renderUpdate(expired.view).main;
  assert.match(old, /out of date/i);
  assert.equal(old.split("All versions under review.").length - 1, 3);
  assert.equal(old.split(notice.reason).length - 1, 2);

  request.saved.checkedAt = "2026-12-29T11:00:00.000Z";
  request.saved.list.notices = [
    { ...notice, version: "2.0.0", reason: "New finding." },
  ];
  const refreshed = reviewWithdrawalOfflineCopyAge(request);
  assert.equal(refreshed.lastChecked, request.saved.checkedAt);
  assert.equal(refreshed.stale, false);
  assert.ok(refreshed.rows.every((row) => row.timing === "earlier"));
  assert.deepEqual(
    refreshed.rows.map((row) => row.noticeCheck.status),
    ["clear", "clear", "warn"],
  );
  const { main } = renderUpdate(refreshed.view);
  assert.match(main, /New finding/);
  assert.doesNotMatch(
    main,
    /out of date|All versions under review|Revision withdrawn/i,
  );
  assert.equal(expired.rows[1].noticeCheck.notice.reason, notice.reason);
});

test("empty libraries retain the check date and duplicate IDs cannot merge two copies", () => {
  const request = input();
  const empty = reviewWithdrawalOfflineCopyAge({ ...request, entries: [] });
  assert.deepEqual(empty.rows, []);
  assert.ok(renderUpdate(empty.view).main.includes(checkedAt));
  request.entries[1].id = request.entries[0].id;
  assert.throws(() => reviewWithdrawalOfflineCopyAge(request), /duplicate/i);
});

test("the offline view shows only copy metadata and treats supplied labels and reasons as text", () => {
  const request = input();
  request.entries[0].id = "first\u202ecopy";
  request.entries[0].text = "Unused belt contents";
  request.saved.list.notices[0].reason = "Review <sample>\nagain.";
  const result = reviewWithdrawalOfflineCopyAge(request);
  const { main } = renderUpdate(result.view);
  assert.match(main, /first copy/);
  assert.match(main, /Review &lt;sample&gt; again/);
  assert.doesNotMatch(JSON.stringify(result), /Unused belt contents/);
});

test("a stale list leaves unmatched copies unknown without moving the check date", () => {
  const request = input();
  request.now = new Date(request.now.getTime() + 1);
  const result = reviewWithdrawalOfflineCopyAge(request);
  assert.equal(result.lastChecked, checkedAt);
  assert.equal(result.stale, true);
  assert.deepEqual(
    result.rows.map((row) => row.noticeCheck.status),
    ["warn", "warn", "unknown"],
  );
  assert.match(result.view.announcement, /1 unknown/i);
  assert.match(renderUpdate(result.view).main, /2\.0\.0.*later.*Unknown/);
});
