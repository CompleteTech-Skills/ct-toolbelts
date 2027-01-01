import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import {
  checkBeltNotice,
  isBeltNoticeDate,
  needsRefresh,
  readBeltNotices,
} from "../packages/core/src/belt-notices.ts";
import { createNoticeCacheReopen } from "../packages/core/src/notice-cache-reopen.ts";
import { SettingsFileError } from "../packages/core/src/settings-file.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import { announceWithdrawalOfflineDate } from "../packages/picker/src/withdrawal-offline-date-announcement.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const CACHE_PATH = resolve("cache", "belt-notices.json");
const REASON = "Synthetic security issue reported for 1.2.0.";

const IMPOSSIBLE_DATES = [
  "2026-02-30T12:00:00.000Z",
  "2026-02-29T12:00:00.000Z",
  "2026-02-29T12:00:00.000+09:00",
  "2026-04-31T10:00:00.000+02:00",
  "2026-06-31T00:00:00.000-05:00",
  "1900-02-29T00:00:00.000Z",
  "2026-02-30",
  "February 30, 2026",
  "2026/02/30",
];

function memoryFiles(initial = new Map()) {
  const values = new Map(initial);
  const locks = new Map();
  let writes = 0;
  return {
    values,
    get writes() {
      return writes;
    },
    api: {
      async read(path) {
        return values.has(path) ? values.get(path) : null;
      },
      async replace(path, text) {
        writes += 1;
        values.set(path, text);
      },
      async withLock(path, action) {
        const previous = locks.get(path) ?? Promise.resolve();
        let release;
        const current = new Promise((res) => {
          release = res;
        });
        locks.set(path, current);
        await previous;
        try {
          return await action();
        } finally {
          if (locks.get(path) === current) locks.delete(path);
          release();
        }
      },
    },
  };
}

function makeList(notices, generatedAt = "2026-02-28T10:00:00.000Z") {
  return readBeltNotices({
    format_version: 1,
    generated_at: generatedAt,
    notices,
  });
}

function makeNotice(overrides = {}) {
  return {
    belt: "starter",
    version: "1.2.0",
    state: "withdrawn",
    reason: REASON,
    at: "2026-02-27T08:00:00.000Z",
    ...overrides,
  };
}

test("isBeltNoticeDate rejects impossible calendar dates and accepts valid leap days with offsets", () => {
  for (const invalid of IMPOSSIBLE_DATES) {
    assert.equal(
      isBeltNoticeDate(invalid),
      false,
      `Expected invalid: ${invalid}`,
    );
  }

  for (const valid of [
    "2024-02-29T12:00:00.000Z",
    "2024-02-29T23:30:00.000-02:00",
    "2024-02-29T00:30:00.000+02:00",
    "2024-02-29T23:30:00-0200",
    "2000-02-29T00:00:00.000Z",
    "2026-12-30T12:00:00.000Z",
    "2026-12-30",
  ]) {
    assert.equal(isBeltNoticeDate(valid), true, `Expected valid: ${valid}`);
  }
});

test("readBeltNotices rejects impossible calendar dates in generated_at and notice dates", () => {
  for (const invalid of IMPOSSIBLE_DATES) {
    assert.throws(
      () =>
        readBeltNotices({
          format_version: 1,
          generated_at: invalid,
          notices: [],
        }),
      TypeError,
    );
    assert.throws(
      () =>
        readBeltNotices({
          format_version: 1,
          generated_at: "2026-02-28T10:00:00.000Z",
          notices: [makeNotice({ at: invalid })],
        }),
      TypeError,
    );
  }
});

test("rollover into the freshness window stays stale, warns on withdrawal, and leaves unmatched copies unknown", () => {
  // Date.parse("2026-02-30T12:00:00.000Z") silently rolls over to 2026-03-02T12:00:00.000Z.
  const now = new Date("2026-03-02T12:05:00.000Z");
  const badCheckedAt = "2026-02-30T12:00:00.000Z";
  assert.equal(
    Date.parse(badCheckedAt),
    Date.parse("2026-03-02T12:00:00.000Z"),
  );

  const list = makeList([makeNotice()]);
  const saved = { list, checkedAt: badCheckedAt };

  assert.equal(needsRefresh(saved, now, DAY_MS), true);

  const warned = checkBeltNotice({
    belt: "starter",
    version: "1.2.0",
    saved,
    now,
    maxAgeMs: DAY_MS,
  });
  assert.equal(warned.status, "warn");
  assert.equal(warned.stale, true);
  assert.equal(warned.needsPerson, true);
  assert.equal(warned.lastChecked, null);
  assert.match(warned.text, /out of date; its last check date is unavailable/i);
  assert.match(warned.text, /still choose to load/i);
  assert.doesNotMatch(warned.text, /2026-02-30/);

  const unmatched = checkBeltNotice({
    belt: "starter",
    version: "2.0.0",
    saved,
    now,
    maxAgeMs: DAY_MS,
  });
  assert.equal(unmatched.status, "unknown");
  assert.equal(unmatched.stale, true);
  assert.equal(unmatched.needsPerson, false);
  assert.equal(unmatched.lastChecked, null);
  assert.match(
    unmatched.text,
    /unknown because the saved list is out of date/i,
  );
  assert.doesNotMatch(unmatched.text, /2026-02-30/);
});

test("notice cache reader rejects impossible calendar days with SettingsFileError and leaves cache untouched", async () => {
  const now = new Date("2026-03-02T12:05:00.000Z");

  for (const invalid of IMPOSSIBLE_DATES) {
    const raw = `${JSON.stringify({
      format: 1,
      value: {
        list: makeList([makeNotice()]),
        checkedAt: invalid,
      },
    })}\n`;
    const storage = memoryFiles(new Map([[CACHE_PATH, raw]]));
    let supplierCalls = 0;

    const reopened = createNoticeCacheReopen({
      path: CACHE_PATH,
      files: storage.api,
      now: () => new Date(now.getTime()),
      maxAgeMs: DAY_MS,
      supplier: () => {
        supplierCalls += 1;
        throw new Error("should not call supplier on invalid cache record");
      },
    });

    await assert.rejects(
      () => reopened.check({ belt: "starter", version: "1.2.0" }),
      (error) =>
        error instanceof SettingsFileError &&
        error.message === `Invalid settings file: ${CACHE_PATH}`,
    );
    assert.equal(supplierCalls, 0);
    assert.equal(storage.writes, 0);
    assert.equal(storage.values.get(CACHE_PATH), raw);
  }
});

test("offline date announcement treats impossible checkedAt as stale with unavailable date and consistent visible/spoken output", () => {
  const now = new Date("2026-03-02T12:05:00.000Z");
  const badCheckedAt = "2026-02-30T12:00:00.000Z";
  const result = announceWithdrawalOfflineDate({
    entries: [
      {
        id: "saved-old",
        source: "saved",
        beltName: "starter",
        version: "1.2.0",
      },
      {
        id: "saved-other",
        source: "saved",
        beltName: "starter",
        version: "2.0.0",
      },
    ],
    saved: {
      list: makeList([makeNotice()]),
      checkedAt: badCheckedAt,
    },
    now,
    maxAgeMs: DAY_MS,
  });

  assert.equal(result.snapshotStatus, "stale");
  assert.equal(result.stale, true);
  assert.equal(result.lastChecked, null);
  assert.deepEqual(result.counts, {
    total: 2,
    affected: 1,
    warn: 1,
    unknown: 1,
    clear: 0,
  });
  assert.equal(result.rows[0].noticeCheck.status, "warn");
  assert.equal(result.rows[0].noticeCheck.needsPerson, true);
  assert.equal(result.rows[0].noticeCheck.lastChecked, null);
  assert.equal(result.rows[1].noticeCheck.status, "unknown");
  assert.equal(result.rows[1].noticeCheck.lastChecked, null);

  const expectedSentence =
    "Saved check date is unavailable (saved list is out of date).";
  assert.ok(result.announcement.startsWith(expectedSentence));
  assert.doesNotMatch(result.announcement, /2026-02-30/);

  const rendered = renderUpdate(result.view);
  assert.match(
    rendered.main,
    /Saved check date is unavailable \(saved list is out of date\)\./,
  );
  assert.match(rendered.main, /You can still decide/);
  assert.doesNotMatch(rendered.main, /2026-02-30/);
});

test("valid leap day equivalents across numeric offsets crossing UTC midnight agree at the exact age boundary", () => {
  const checkedUtc = "2024-03-01T01:30:00.000Z";
  const checkedOffset = "2024-02-29T23:30:00.000-02:00";
  assert.equal(Date.parse(checkedUtc), Date.parse(checkedOffset));

  const list = makeList(
    [makeNotice({ at: "2024-02-29T00:30:00.000+02:00" })],
    "2024-02-29T23:00:00.000-02:00",
  );
  const baseMs = Date.parse(checkedUtc);

  const steps = [
    {
      label: "1ms before boundary",
      now: new Date(baseMs + DAY_MS - 1),
      stale: false,
      status: "current",
      unmatched: "clear",
    },
    {
      label: "exact boundary",
      now: new Date(baseMs + DAY_MS),
      stale: false,
      status: "current",
      unmatched: "clear",
    },
    {
      label: "1ms after boundary",
      now: new Date(baseMs + DAY_MS + 1),
      stale: true,
      status: "stale",
      unmatched: "unknown",
    },
  ];

  for (const step of steps) {
    const savedUtc = { list, checkedAt: checkedUtc };
    const savedOffset = { list, checkedAt: checkedOffset };

    assert.equal(
      needsRefresh(savedUtc, step.now, DAY_MS),
      step.stale,
      step.label,
    );
    assert.equal(
      needsRefresh(savedOffset, step.now, DAY_MS),
      step.stale,
      step.label,
    );

    const viewUtc = announceWithdrawalOfflineDate({
      entries: [
        { id: "u", source: "saved", beltName: "starter", version: "2.0.0" },
      ],
      saved: savedUtc,
      now: step.now,
      maxAgeMs: DAY_MS,
    });
    const viewOffset = announceWithdrawalOfflineDate({
      entries: [
        { id: "o", source: "saved", beltName: "starter", version: "2.0.0" },
      ],
      saved: savedOffset,
      now: step.now,
      maxAgeMs: DAY_MS,
    });

    assert.equal(viewUtc.snapshotStatus, step.status, step.label);
    assert.equal(viewOffset.snapshotStatus, step.status, step.label);
    assert.equal(
      viewUtc.rows[0].noticeCheck.status,
      step.unmatched,
      step.label,
    );
    assert.equal(
      viewOffset.rows[0].noticeCheck.status,
      step.unmatched,
      step.label,
    );
    assert.equal(viewOffset.lastChecked, checkedOffset, step.label);

    const renderedOffset = renderUpdate(viewOffset.view);
    assert.ok(viewOffset.announcement.includes(checkedOffset), step.label);
    assert.ok(renderedOffset.main.includes(checkedOffset), step.label);
  }
});

test("valid leap day with positive offset crossing back into February 28 parses consistently", () => {
  const checkedOffset = "2024-02-29T00:30:00.000+02:00";
  const checkedUtc = "2024-02-28T22:30:00.000Z";
  assert.equal(Date.parse(checkedOffset), Date.parse(checkedUtc));

  const now = new Date(Date.parse(checkedUtc) + DAY_MS);
  const list = makeList([]);

  assert.equal(needsRefresh({ checkedAt: checkedOffset }, now, DAY_MS), false);
  const check = checkBeltNotice({
    belt: "starter",
    version: "2.0.0",
    saved: { list, checkedAt: checkedOffset },
    now,
    maxAgeMs: DAY_MS,
  });
  assert.equal(check.status, "clear");
  assert.equal(check.stale, false);
  assert.equal(check.lastChecked, checkedOffset);
});
