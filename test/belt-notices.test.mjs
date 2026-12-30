import test from "node:test";
import assert from "node:assert/strict";
import {
  checkBeltNotice,
  needsRefresh,
  readBeltNotices,
} from "../packages/core/src/belt-notices.ts";

const now = new Date("2026-12-30T12:00:00.000Z");
const checkedAt = "2026-12-30T11:00:00.000Z";
const notice = (overrides = {}) => ({
  belt: "research",
  version: "2.0.0",
  state: "withdrawn",
  reason: "The publisher reported a harmful instruction.",
  at: "2026-12-29T18:00:00.000Z",
  ...overrides,
});
const list = (notices = [notice()], generatedAt = checkedAt) => ({
  format_version: 1,
  generated_at: generatedAt,
  notices,
});
const check = (overrides = {}) =>
  checkBeltNotice({
    belt: "research",
    version: "2.0.0",
    saved: { list: readBeltNotices(list()), checkedAt },
    now,
    maxAgeMs: 24 * 60 * 60 * 1000,
    ...overrides,
  });

test("withdrawn exact version warns and other versions do not match", () => {
  const result = check();
  assert.equal(result.status, "warn");
  assert.equal(result.needsPerson, true);
  assert.equal(result.notice.version, "2.0.0");
  assert.match(result.text, /research/);
  assert.match(result.text, /harmful instruction/);
  assert.match(result.text, /still choose to load/i);
  assert.equal(check({ version: "2.1.0" }).status, "clear");
});

test("null version covers every version and withdrawn wins over on-hold", () => {
  const result = check({
    version: "9.0.0",
    saved: {
      list: readBeltNotices(
        list([
          notice({
            state: "on-hold",
            version: null,
            reason: "Review pending.",
          }),
          notice({ version: null, reason: "Confirmed issue." }),
          notice({
            state: "on-hold",
            version: null,
            reason: "Review pending.",
          }),
        ]),
      ),
      checkedAt,
    },
  });
  assert.equal(result.status, "warn");
  assert.equal(result.notice.state, "withdrawn");
  assert.equal(result.notice.reason, "Confirmed issue.");
});

test("stale matching notices still warn", () => {
  const result = check({
    saved: {
      list: readBeltNotices(list()),
      checkedAt: "2026-12-20T11:00:00.000Z",
    },
  });
  assert.equal(result.status, "warn");
  assert.equal(result.stale, true);
  assert.equal(result.needsPerson, true);
});

test("stale lists never return clear; offline text shows last checked date", () => {
  const result = check({
    version: "other",
    saved: {
      list: readBeltNotices(list([])),
      checkedAt: "2026-12-20T11:00:00.000Z",
    },
  });
  assert.equal(result.status, "unknown");
  assert.equal(result.stale, true);
  assert.equal(result.needsPerson, false);
  assert.match(result.text, /2026-12-20/);
});

test("no saved list says it was never checked", () => {
  const result = check({ saved: null });
  assert.equal(result.status, "unknown");
  assert.equal(result.notice, null);
  assert.equal(result.lastChecked, null);
  assert.match(result.text, /never checked/i);
});

test("future check date is stale", () => {
  assert.equal(
    needsRefresh({ checkedAt: "2026-12-31T12:00:00.000Z" }, now, 1000),
    true,
  );
  assert.equal(
    check({
      saved: {
        list: readBeltNotices(list([])),
        checkedAt: "2026-12-31T12:00:00.000Z",
      },
    }).stale,
    true,
  );
});

test("fresh unmatched list is clear", () => {
  const result = check({
    version: "other",
    saved: { list: readBeltNotices(list([])), checkedAt },
  });
  assert.equal(result.status, "clear");
  assert.equal(result.needsPerson, false);
  assert.equal(result.stale, false);
});

test("display text replaces control and direction characters", () => {
  const result = check({
    saved: {
      list: readBeltNotices(
        list([notice({ belt: "re\u202Esearch", reason: "bad\nreason" })]),
      ),
      checkedAt,
    },
  });
  assert.doesNotMatch(
    result.text,
    /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/,
  );
});

test("notice reader copies known fields and refuses malformed lists", () => {
  const source = list();
  const parsed = readBeltNotices(source);
  assert.deepEqual(parsed, source);
  assert.notEqual(parsed, source);
  assert.notEqual(parsed.notices, source.notices);
  assert.notEqual(parsed.notices[0], source.notices[0]);

  for (const invalid of [
    { ...source, extra: true },
    { ...source, generated_at: "not a date" },
    { ...source, notices: [notice({ extra: true })] },
    { ...source, notices: [notice({ at: "not a date" })] },
    { ...source, notices: [notice({ reason: "  " })] },
    { ...source, notices: [notice({ reason: "x".repeat(501) })] },
    { ...source, notices: Array.from({ length: 10001 }, () => notice()) },
    { ...source, notices: [notice({ state: "active" })] },
    { ...source, format_version: 2 },
  ]) {
    assert.throws(() => readBeltNotices(invalid), TypeError);
  }
});

test("refresh age must be positive and finite", () => {
  for (const maxAgeMs of [0, -1, Infinity, NaN]) {
    assert.throws(() => needsRefresh(null, now, maxAgeMs), TypeError);
    assert.throws(() => check({ maxAgeMs }), TypeError);
  }
});
