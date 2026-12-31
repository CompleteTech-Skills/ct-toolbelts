import assert from "node:assert/strict";
import test from "node:test";
import { checkBeltNotice } from "../packages/core/src/belt-notices.ts";
import { pickerTableHeaderProblems } from "../packages/picker/src/picker-accessible-table-headers.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { withdrawalVersionTransitionTable } from "../packages/picker/src/withdrawal-version-transition-table.ts";

const checkedAt = "2026-12-29T11:00:00.000Z";
const withdrawal = {
  belt: "starter",
  version: "2.0.0-rc.2",
  state: "withdrawn",
  reason: "Review <build> & packaging.",
  at: "2026-12-27T09:00:00.000Z",
};
const hold = {
  ...withdrawal,
  version: null,
  state: "on-hold",
  reason: "Publisher review pending.",
};

function comparison(notices, overrides = {}) {
  return {
    belt: "starter",
    currentVersion: "2.0.0-rc.1",
    availableVersions: ["2.0.0", "2.0.0-rc.2"],
    saved: {
      checkedAt,
      list: {
        format_version: 1,
        generated_at: "2026-12-28T10:00:00.000Z",
        notices,
      },
    },
    now: new Date("2026-12-29T12:00:00.000Z"),
    maxAgeMs: 3_600_000,
    ...overrides,
  };
}

function display(input) {
  const { rows, view } = withdrawalVersionTransitionTable(input);
  const html = renderNodes(view.body);
  assert.deepEqual(pickerTableHeaderProblems(view.body), []);
  assert.doesNotMatch(
    html,
    /<(?:form|button|input|a)\b|\b(?:safe|recommended)\b/i,
  );
  const rendered = html.match(/<tr><th scope="row">.*?<\/tr>/gs) ?? [];
  assert.equal(rendered.length, rows.length);
  for (const [index, row] of rows.entries()) {
    assert.deepEqual(
      row.noticeCheck,
      checkBeltNotice({ ...input, version: row.version }),
    );
    assert.ok(rendered[index].includes(row.version));
    assert.ok(
      rendered[index].includes(row.noticeCheck.lastChecked ?? "Unavailable"),
    );
  }
  return { rows, rendered, html };
}

test("compares exact prereleases with the current version once in supplied order", () => {
  const input = comparison([withdrawal, { ...hold, belt: "other" }], {
    availableVersions: ["2.0.0", "2.0.0-rc.1", "2.0.0-rc.2", "2.0.0"],
  });
  const before = structuredClone(input);
  const { rows, rendered, html } = display(input);
  assert.deepEqual(input, before);
  assert.deepEqual(
    rows.map((row) => [row.version, row.current, row.noticeCheck.status]),
    [
      ["2.0.0-rc.1", true, "clear"],
      ["2.0.0", false, "clear"],
      ["2.0.0-rc.2", false, "warn"],
    ],
  );
  assert.match(html, /starter/);
  assert.match(html, /<th scope="col">Last checked<\/th>/);
  assert.match(rendered[0], /Current.*No matching notice in the saved list/);
  assert.match(
    rendered[1],
    /Alternative.*No matching notice in the saved list/,
  );
  assert.match(
    rendered[2],
    /Alternative.*Withdrawn.*Review &lt;build&gt; &amp; packaging\./,
  );
  assert.doesNotMatch(html, /Publisher review|<build>|stale/i);
});

test("keeps a belt-wide hold visible alongside the current version's withdrawal", () => {
  const { rows, rendered } = display(
    comparison([hold, withdrawal], {
      currentVersion: withdrawal.version,
      availableVersions: ["2.0.0-rc.1", "2.0.0"],
    }),
  );
  assert.deepEqual(
    rows.map((row) => row.noticeCheck.notice),
    [withdrawal, hold, hold],
  );
  for (const row of rendered) {
    assert.match(row, /On hold.*all versions.*Publisher review pending\./);
  }
  assert.match(rendered[0], /Current.*Withdrawn.*Review &lt;build&gt;/);
  for (const row of rendered.slice(1))
    assert.doesNotMatch(row, /Withdrawn|packaging/);
});

test("one millisecond past expiry keeps warnings and marks unmatched versions unknown", () => {
  const { rows, rendered, html } = display(
    comparison([withdrawal], {
      now: new Date("2026-12-29T12:00:00.001Z"),
      currentVersion: withdrawal.version,
      availableVersions: ["2.0.0"],
    }),
  );
  assert.deepEqual(
    rows.map(({ noticeCheck }) => [noticeCheck.status, noticeCheck.stale]),
    [
      ["warn", true],
      ["unknown", true],
    ],
  );
  assert.match(rendered[0], /Withdrawn.*packaging.*stale/i);
  assert.match(rendered[1], /Unknown.*stale/i);
  assert.doesNotMatch(html, /No matching notice/);
});

test("missing cache leaves all versions unknown without fetching a list", (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () =>
    assert.fail("unexpected fetch"),
  );
  const { rows, rendered } = display(comparison([], { saved: null }));
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(rows.length, 3);
  for (const row of rendered) assert.match(row, /Unknown.*Unavailable/);
});

test("an undated cache still shows the current warning when there are no alternatives", () => {
  const input = comparison([{ ...withdrawal, reason: "Review\nrelease." }], {
    currentVersion: withdrawal.version,
    availableVersions: [],
  });
  input.saved.checkedAt = "invalid";
  const { rendered } = display(input);
  assert.equal(rendered.length, 1);
  assert.match(
    rendered[0],
    /Current.*Withdrawn.*Review release\..*Unavailable.*stale/,
  );
});
