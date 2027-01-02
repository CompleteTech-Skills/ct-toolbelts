import assert from "node:assert/strict";
import test from "node:test";
import { checkBeltNotice } from "../packages/core/src/belt-notices.ts";
import { pickerTableHeaderProblems } from "../packages/picker/src/picker-accessible-table-headers.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { withdrawalVersionCopyTiming } from "../packages/picker/src/withdrawal-version-copy-timing.ts";

const checkedAt = "2026-12-29T11:00:00.000Z";
const withdrawal = {
  belt: "sample",
  version: "1.0.0",
  state: "withdrawn",
  reason: "Review <release> & packaging.",
  at: "2026-12-28T09:00:00.000Z",
};

function input() {
  return {
    belt: "sample",
    currentVersion: "1.0.0",
    availableVersions: ["2.0.0", "1.0.0"],
    entries: [
      {
        id: "saved-old",
        origin: "saved",
        name: "sample",
        version: "1.0.0",
        storedAt: "2026-12-29T10:59:59.999Z",
      },
      {
        id: "imported-new",
        origin: "imported",
        name: "sample",
        version: "1.0.0",
        storedAt: "2026-12-29T11:00:00.001Z",
      },
    ],
    saved: {
      checkedAt,
      list: {
        format_version: 1,
        generated_at: "2026-12-28T12:00:00.000Z",
        notices: [withdrawal],
      },
    },
    now: new Date("2026-12-29T11:30:00.000Z"),
    maxAgeMs: 3_600_000,
  };
}

test("keeps same-version reasons with saved and imported copies on each side of one check", () => {
  const request = input();
  const before = structuredClone(request);
  const result = withdrawalVersionCopyTiming(request);
  assert.deepEqual(request, before);
  assert.equal(result.lastChecked, checkedAt);
  assert.equal(result.stale, false);
  assert.deepEqual(
    result.rows.map((row) => [
      row.version,
      row.noticeCheck.status,
      row.copies.map((copy) => [copy.origin, copy.timing]),
    ]),
    [
      [
        "1.0.0",
        "warn",
        [
          ["saved", "earlier"],
          ["imported", "later"],
        ],
      ],
      ["2.0.0", "clear", []],
    ],
  );
  for (const row of result.rows) {
    assert.deepEqual(
      row.noticeCheck,
      checkBeltNotice({
        belt: request.belt,
        version: row.version,
        saved: request.saved,
        now: request.now,
        maxAgeMs: request.maxAgeMs,
      }),
    );
  }
  assert.deepEqual(pickerTableHeaderProblems(result.view.body), []);
  const html = renderNodes(result.view.body);
  assert.match(html, /Review &lt;release&gt; &amp; packaging\./);
  assert.match(html, /Saved copy saved-old.*earlier than the last check/);
  assert.match(html, /Imported copy imported-new.*later than the last check/);
  assert.match(
    html,
    /2\.0\.0.*No matching notice.*No saved or imported local copy/,
  );
  assert.match(
    html,
    /newer local copy does not make an older saved notice list current or clear the copy/i,
  );
  assert.match(html, /you decide whether to use each copy/i);
  assert.doesNotMatch(html, /<(?:form|button|input|a)\b/i);
});

test("shows unknown dates and does not clear a newer copy when the snapshot expires while details are open", () => {
  const request = input();
  delete request.entries[1].storedAt;
  request.entries.push({
    id: "imported-unmatched",
    origin: "imported",
    name: "sample",
    version: "2.0.0",
    storedAt: "2026-12-29T11:00:00.001Z",
  });
  request.now = new Date(checkedAt);
  const open = withdrawalVersionCopyTiming(request);
  assert.equal(open.rows[0].copies[1].timing, "indeterminate");
  assert.equal(open.rows[0].copies[1].storedAt, null);

  request.now = new Date("2026-12-29T12:00:00.001Z");
  const expired = withdrawalVersionCopyTiming(request);
  assert.equal(expired.stale, true);
  assert.deepEqual(
    expired.rows.map((row) => [row.noticeCheck.status, row.noticeCheck.stale]),
    [
      ["warn", true],
      ["unknown", true],
    ],
  );
  assert.deepEqual(
    expired.rows[0].copies.map((copy) => copy.timing),
    ["earlier", "indeterminate"],
  );
  assert.equal(expired.rows[1].copies[0].timing, "later");
  const html = renderNodes(expired.view.body);
  assert.match(html, /saved list is out of date/i);
  assert.match(html, /Withdrawn.*Review &lt;release&gt; &amp; packaging\./);
  assert.match(html, /Unknown; not clear/);
  assert.match(html, /storage date unknown; order unknown/);
  assert.match(html, /later than the last check/);
  assert.match(
    html,
    /newer local copy does not make an older saved notice list current or clear the copy/i,
  );
});

test("rejects duplicate copy identities", () => {
  const request = input();
  request.entries[1].id = request.entries[0].id;
  assert.throws(() => withdrawalVersionCopyTiming(request), /duplicate/i);
});
