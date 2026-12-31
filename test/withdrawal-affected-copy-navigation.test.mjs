import test from "node:test";
import assert from "node:assert/strict";
import { readBeltNotices } from "../packages/core/src/belt-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  withdrawalAffectedCopyNavigation,
  readWithdrawalAffectedCopyNavigationAction,
} from "../packages/picker/src/withdrawal-affected-copy-navigation.ts";

const NOW = new Date("2026-12-30T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const CHECKED_AT = "2026-12-29T10:00:00.000Z";
const OLD_CHECKED_AT = "2026-12-20T10:00:00.000Z";

function belt(requestId, name) {
  return {
    requestId,
    name,
    description: "Synthetic belt details.",
    warning: { display: "10", level: "good", text: "No score warning." },
    items: [],
  };
}

function entry(id, source, beltName, version) {
  return {
    id,
    source,
    beltName,
    version,
    belt: belt(`request-${id}`, `${beltName} ${version}`),
  };
}

function notice(overrides = {}) {
  return {
    belt: "starter",
    version: "1.2.0",
    state: "withdrawn",
    reason: "Synthetic withdrawal reason.",
    at: "2026-12-28T08:00:00.000Z",
    ...overrides,
  };
}

function input(entries, notices = [notice()], checkedAt = CHECKED_AT) {
  return {
    entries,
    saved:
      checkedAt === null
        ? null
        : {
            list: readBeltNotices({
              format_version: 1,
              generated_at: "2026-12-29T09:00:00.000Z",
              notices,
            }),
            checkedAt,
          },
    now: NOW,
    maxAgeMs: 3 * DAY,
  };
}

test("labels duplicate names separately and distinguishes affected scope from copies needing a separate check", () => {
  const data = input([
    entry("saved-1", "saved", "starter", "1.2.0"),
    entry("imported-1", "imported", "starter", "1.2.0"),
    entry("saved-2", "saved", "starter", "2.0.0"),
    entry("other-1", "imported", "other", "1.2.0"),
  ]);
  const result = withdrawalAffectedCopyNavigation(data, "saved-1");
  assert.equal(result.stage, "copies");
  assert.deepEqual(
    result.rows.map((row) => [row.id, row.affected, row.requiresSeparateCheck]),
    [
      ["saved-1", true, false],
      ["imported-1", true, false],
      ["saved-2", false, true],
      ["other-1", false, true],
    ],
  );
  const html = renderNodes(result.body);
  assert.match(
    html,
    /aria-label="Review saved starter version 1\.2\.0, library ID saved-1"/,
  );
  assert.match(
    html,
    /aria-label="Review imported starter version 1\.2\.0, library ID imported-1"/,
  );
  assert.match(html, /Requires a separate check/);
  assert.match(html, /Last checked: 2026-12-29T10:00:00\.000Z/);
});

test("whole-belt notices affect multiple versions and keep dates and stale status visible", () => {
  const data = input(
    [
      entry("one", "saved", "starter", "1.0.0"),
      entry("two", "imported", "starter", "2.0.0"),
      entry("elsewhere", "saved", "other", "2.0.0"),
    ],
    [notice({ version: null })],
    OLD_CHECKED_AT,
  );
  const result = withdrawalAffectedCopyNavigation(data, "one");
  assert.deepEqual(
    result.rows.map((row) => row.affected),
    [true, true, false],
  );
  const html = renderNodes(result.body);
  assert.match(html, /Applies to all versions/);
  assert.match(html, /Last checked: 2026-12-20T10:00:00\.000Z/);
  assert.match(html, /saved notice data is stale/);
});

test("missing offline data prevents selecting an unknown copy as the starting warning", () => {
  const result = withdrawalAffectedCopyNavigation(
    input([entry("saved", "saved", "starter", "1.2.0")], [], null),
    "saved",
  );
  assert.equal(result.stage, "unavailable");
  assert.match(
    renderNodes(result.body),
    /No saved notice snapshot is available/,
  );
});

test("reopens the existing review for the chosen library ID and does not reuse another copy's decision", () => {
  const data = input([
    entry("first", "saved", "starter", "1.2.0"),
    entry("second", "imported", "starter", "1.2.0"),
  ]);
  const review = readWithdrawalAffectedCopyNavigationAction(
    { action: ["open-affected-copy-review"], entry: ["second"] },
    data,
    "first",
  );
  assert.equal(review.stage, "notice-review");
  assert.equal(review.entryId, "second");
  assert.match(renderNodes(review.body), /starter \(1\.2\.0\) is withdrawn/);
  assert.doesNotMatch(
    renderNodes(review.body),
    /value="(?:review-notice|cancel-notice)"/,
  );
});

test("refreshes by library ID and refuses a selected copy removed between views", () => {
  const selected = entry("selected", "saved", "starter", "1.2.0");
  const data = input([
    selected,
    entry("sibling", "imported", "starter", "1.2.0"),
  ]);
  const result = readWithdrawalAffectedCopyNavigationAction(
    { action: ["open-affected-copy-review"], entry: ["selected"] },
    input([entry("sibling", "imported", "starter", "1.2.0")]),
    "selected",
  );
  assert.equal(result.stage, "copies-unavailable");
  assert.match(
    renderNodes(result.body),
    /selected copy is no longer in the library/i,
  );
  assert.equal(
    withdrawalAffectedCopyNavigation(data, "selected").stage,
    "copies",
  );
});
