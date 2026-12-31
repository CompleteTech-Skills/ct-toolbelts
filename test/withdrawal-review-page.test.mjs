import assert from "node:assert/strict";
import test from "node:test";
import { createNoticeCacheReopen } from "../packages/core/src/notice-cache-reopen.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { withdrawalReviewPage } from "../packages/picker/src/withdrawal-review-page.ts";

const HOUR = 60 * 60 * 1000;
const MAX_AGE = 24 * HOUR;
const CHECKED_AT = "2026-12-28T10:00:00.000Z";
const AFTER_EXPIRY = "2026-12-30T12:00:00.000Z";
const PATH = "/synthetic/withdrawal-review-page/notices.json";

function memoryFiles() {
  const data = new Map();
  return {
    api: {
      async read(path) {
        return data.get(path) ?? null;
      },
      async replace(path, text) {
        data.set(path, text);
      },
      async withLock(_path, action) {
        return action();
      },
    },
  };
}

function entry(id, source, version) {
  const name = "shared-belt";
  return {
    id,
    source,
    beltName: name,
    version,
    belt: {
      requestId: `request-${id}`,
      name,
      description: "Synthetic local belt.",
      warning: describeScore(
        { display: "10", level: "good" },
        { estimate: false, personPresent: true },
      ),
      items: [],
    },
  };
}

function list(reason, generatedAt = CHECKED_AT) {
  return {
    format_version: 1,
    generated_at: generatedAt,
    notices: [
      {
        belt: "shared-belt",
        version: "1.2.0",
        state: "withdrawn",
        reason,
        at: generatedAt,
      },
    ],
  };
}

function cacheFor(files, clock, supplier) {
  return createNoticeCacheReopen({
    path: PATH,
    files: files.api,
    now: () => new Date(typeof clock === "function" ? clock() : clock),
    maxAgeMs: MAX_AGE,
    supplier,
  });
}

test("selects exact saved and imported copies and reconciles changed and stale reasons on each response", async () => {
  const files = memoryFiles();
  const entries = [
    entry("saved-copy", "saved", "1.2.0"),
    entry("imported-copy", "imported", "1.2.0"),
    entry("other-version", "saved", "1.3.0"),
  ];
  let clock = Date.parse(CHECKED_AT);
  await cacheFor(files, clock, () => list("Original reason.")).check({
    belt: "shared-belt",
    version: "1.2.0",
  });
  let page = await withdrawalReviewPage({
    entries,
    cache: cacheFor(files, clock, () => {
      throw Error("fresh cache must be reused");
    }),
    now: new Date(clock),
    maxAgeMs: MAX_AGE,
  });
  assert.equal(page.stage, "overview");
  assert.deepEqual(
    page.rows.map((row) => row.noticeCheck.status),
    ["warn", "warn", "clear"],
  );
  assert.match(renderNodes(page.body), /Saved — Warning: withdrawn/);
  assert.match(renderNodes(page.body), /Imported — Warning: withdrawn/);

  clock = Date.parse(AFTER_EXPIRY);
  const cleared = await withdrawalReviewPage({
    entries,
    cache: cacheFor(files, clock, () => ({
      format_version: 1,
      generated_at: AFTER_EXPIRY,
      notices: [],
    })),
    now: new Date(clock),
    maxAgeMs: MAX_AGE,
  });
  assert.deepEqual(
    cleared.rows.map((row) => row.noticeCheck.status),
    ["clear", "clear", "clear"],
  );
  assert.match(renderNodes(cleared.body), /Saved snapshot is current/);

  clock = Date.parse("2027-01-01T12:00:00.000Z");
  page = await withdrawalReviewPage(
    {
      entries,
      cache: cacheFor(files, clock, () =>
        list("Updated reason during review.", AFTER_EXPIRY),
      ),
      now: new Date(clock),
      maxAgeMs: MAX_AGE,
    },
    { action: ["open-notice-review"], entry: ["imported-copy"] },
  );
  assert.equal(page.stage, "notice-review");
  assert.equal(page.entryId, "imported-copy");
  assert.match(renderNodes(page.body), /Updated reason during review\./);
  assert.doesNotMatch(renderNodes(page.body), /Original reason\./);

  clock += MAX_AGE + 1;
  page = await withdrawalReviewPage(
    {
      entries,
      cache: cacheFor(files, clock, () => {
        throw Error("refresh unreadable");
      }),
      now: new Date(clock),
      maxAgeMs: MAX_AGE,
    },
    { action: ["open-notice-review"], entry: ["saved-copy"] },
  );
  const html = renderNodes(page.body);
  assert.equal(page.stage, "notice-review");
  assert.match(html, /Updated reason during review\./);
  assert.match(
    html,
    /Last checked: 2027-01-01T12:00:00\.000Z \(saved result is stale\)/,
  );
  assert.doesNotMatch(html, /load-items|approve/i);

  const returned = await withdrawalReviewPage(
    {
      entries,
      cache: cacheFor(files, clock, () => {
        throw Error("still offline");
      }),
      now: new Date(clock),
      maxAgeMs: MAX_AGE,
    },
    { action: ["back-to-overview"] },
  );
  assert.equal(returned.stage, "overview");
  assert.match(
    renderNodes(returned.body),
    /Last checked: 2027-01-01T12:00:00\.000Z/,
  );
});

test("uses the newest successful snapshot and evaluates after its completion time", async () => {
  const files = memoryFiles();
  const staleCheckedAt = "2026-12-28T10:00:00.000Z";
  const pageNow = Date.parse("2026-12-30T10:00:00.000Z");
  const refreshedAt = new Date(pageNow + 5).toISOString();
  const entries = [
    entry("saved-copy", "saved", "1.2.0"),
    entry("imported-copy", "imported", "1.3.0"),
  ];
  await cacheFor(files, Date.parse(staleCheckedAt), () =>
    list("Old notice.", staleCheckedAt),
  ).check({ belt: "shared-belt", version: "1.2.0" });

  let clock = pageNow;
  let supplierCalls = 0;
  const page = await withdrawalReviewPage({
    entries,
    cache: cacheFor(
      files,
      () => clock,
      async () => {
        supplierCalls += 1;
        if (supplierCalls === 1) throw Error("first check is offline");
        clock = pageNow + 5;
        return {
          format_version: 1,
          generated_at: refreshedAt,
          notices: [
            {
              belt: "shared-belt",
              version: "1.3.0",
              state: "withdrawn",
              reason: "Newest notice.",
              at: refreshedAt,
            },
          ],
        };
      },
    ),
    now: new Date(pageNow),
    maxAgeMs: MAX_AGE,
  });

  assert.equal(supplierCalls, 2);
  assert.equal(page.stage, "overview");
  assert.equal(page.evaluatedAt, refreshedAt);
  assert.equal(page.snapshotStatus, "current");
  assert.deepEqual(
    page.rows.map((row) => row.noticeCheck.status),
    ["clear", "warn"],
  );
  assert.match(renderNodes(page.body), /Newest notice\./);
  assert.doesNotMatch(renderNodes(page.body), /Old notice\./);
});

test("does not treat an unrefreshed future-dated cache as current", async () => {
  const files = memoryFiles();
  const futureCheckedAt = "2027-01-01T12:00:00.000Z";
  const pageNow = new Date("2026-12-30T10:00:00.000Z");
  const entries = [entry("saved-copy", "saved", "1.2.0")];
  await cacheFor(files, futureCheckedAt, () => ({
    format_version: 1,
    generated_at: futureCheckedAt,
    notices: [],
  })).check({
    belt: "shared-belt",
    version: "1.2.0",
  });

  const page = await withdrawalReviewPage({
    entries,
    cache: cacheFor(files, pageNow, () => {
      throw Error("supplier is offline");
    }),
    now: pageNow,
    maxAgeMs: MAX_AGE,
  });

  assert.equal(page.stage, "overview");
  assert.equal(page.evaluatedAt, pageNow.toISOString());
  assert.equal(page.snapshotStatus, "stale");
  assert.equal(page.rows[0]?.noticeCheck.status, "unknown");
});
