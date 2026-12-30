import test from "node:test";
import assert from "node:assert/strict";
import {
  checkBeltNotice,
  readBeltNotices,
} from "../packages/core/src/belt-notices.ts";

const now = new Date("2026-12-30T12:00:00.000Z");
const checkedAt = "2026-12-30T11:00:00.000Z";
const issueAt = "2026-12-29T18:00:00.000Z";
const makeNotice = (overrides = {}) => ({
  belt: "research",
  version: "2.0.0",
  state: "withdrawn",
  reason: "Publisher reported a harmful instruction.",
  at: issueAt,
  ...overrides,
});
const makeList = (notices) =>
  readBeltNotices({ format_version: 1, generated_at: checkedAt, notices });
const check = (notices, overrides = {}) =>
  checkBeltNotice({
    belt: "research",
    version: "2.0.0",
    saved: { list: makeList(notices), checkedAt },
    now,
    maxAgeMs: 24 * 60 * 60 * 1000,
    ...overrides,
  });

test("withdrawn and on-hold warnings distinguish issue date from check date", async (t) => {
  for (const state of ["withdrawn", "on-hold"]) {
    await t.test(state, () => {
      const result = check([makeNotice({ state })]);
      assert.equal(result.status, "warn");
      assert.equal(result.needsPerson, true);
      assert.match(
        result.text,
        /notice was issued on 2026-12-29T18:00:00\.000Z/i,
      );
      assert.match(result.text, /last checked on 2026-12-30T11:00:00\.000Z/i);
      assert.doesNotMatch(result.text, /saved list is out of date/i);
    });
  }
});

test("version-wide match warns for a different requested version", () => {
  const result = check([makeNotice({ version: null })], { version: "9.0.0" });
  assert.equal(result.status, "warn");
  assert.equal(result.needsPerson, true);
  assert.equal(result.notice.version, null);
  assert.match(result.text, /last checked on 2026-12-30T11:00:00\.000Z/i);
});

test("stale matched warning explains the saved result is stale", () => {
  const result = check([makeNotice()], {
    saved: {
      list: makeList([makeNotice()]),
      checkedAt: "2026-12-20T11:00:00.000Z",
    },
  });
  assert.equal(result.status, "warn");
  assert.equal(result.stale, true);
  assert.equal(result.needsPerson, true);
  assert.match(result.text, /notice was issued on 2026-12-29T18:00:00\.000Z/i);
  assert.match(result.text, /saved list is out of date/i);
  assert.match(result.text, /last checked on 2026-12-20T11:00:00\.000Z/i);
});

test("stale matched warning does not invent an unusable check date", () => {
  const result = check([makeNotice()], {
    saved: { list: makeList([makeNotice()]), checkedAt: "not a date" },
  });
  assert.equal(result.status, "warn");
  assert.equal(result.stale, true);
  assert.equal(result.needsPerson, true);
  assert.equal(result.lastChecked, null);
  assert.match(result.text, /notice was issued on 2026-12-29T18:00:00\.000Z/i);
  assert.match(result.text, /saved list is out of date/i);
  assert.match(result.text, /last check date is unavailable/i);
  assert.doesNotMatch(result.text, /not a date/);
});

test("stale nonmatch stays unknown and includes its last valid check date", () => {
  const result = check([], {
    version: "other",
    saved: {
      list: makeList([]),
      checkedAt: "2026-12-20T11:00:00.000Z",
    },
  });
  assert.equal(result.status, "unknown");
  assert.equal(result.needsPerson, false);
  assert.match(result.text, /2026-12-20T11:00:00\.000Z/);
});
