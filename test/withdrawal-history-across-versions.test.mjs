import assert from "node:assert/strict";
import test from "node:test";
import { createNoticeCacheReopen } from "../packages/core/src/notice-cache-reopen.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { withdrawalReviewScreen } from "../packages/picker/src/withdrawal-review-screen.ts";

const DAY = 24 * 60 * 60 * 1000;
const T0 = "2026-12-20T10:00:00.000Z";
const T_OFFLINE = "2026-12-23T10:00:00.000Z";
const T_UPDATED = "2026-12-25T10:00:00.000Z";
const T_CURRENT = "2026-12-28T10:00:00.000Z";
const CACHE_PATH = "/synthetic/belt-notices.json";

function memoryFiles() {
  const values = new Map();
  const locks = new Map();
  return {
    values,
    api: {
      async read(path) {
        return values.get(path) ?? null;
      },
      async replace(path, text) {
        values.set(path, text);
      },
      async withLock(path, action) {
        const previous = locks.get(path) ?? Promise.resolve();
        let release;
        const current = new Promise((resolve) => {
          release = resolve;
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

function makeClock(iso) {
  let current = new Date(iso);
  return {
    now: () => new Date(current.getTime()),
    set(iso) {
      current = new Date(iso);
    },
  };
}

function notice(version, state, reason, at) {
  return { belt: "starter", version, state, reason, at };
}

function noticeList(notices, generated_at) {
  return { format_version: 1, generated_at, notices };
}

function reviewInput(noticeCheck, version) {
  return {
    belt: {
      requestId: `request-${version}`,
      name: "Starter belt",
      description: "Synthetic belt details.",
      warning: describeScore(
        { display: "10", level: "good" },
        { estimate: false, personPresent: true },
      ),
      items: [
        {
          id: "skill-1",
          kind: "skill",
          name: "Writer",
          provider: "Example",
          trust: "community",
          tokens: 10,
        },
      ],
    },
    beltName: "starter",
    version,
    noticeCheck,
  };
}

function assertReview(result, version, reason, checkedAt, stale = false) {
  const screen = withdrawalReviewScreen(
    reviewInput(result.noticeCheck, version),
  );
  const html = renderNodes(screen.body);
  assert.equal(screen.stage, "notice-review");
  assert.match(
    html,
    new RegExp(
      `starter \\(${version}\\) is ${result.noticeCheck.notice.state === "on-hold" ? "on hold" : "withdrawn"}`,
    ),
  );
  assert.match(
    html,
    new RegExp(`Reason: ${reason.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
  );
  assert.match(
    html,
    new RegExp(
      `Last checked: ${checkedAt.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`,
    ),
  );
  if (stale) assert.match(html, /saved result is stale/);
  assert.match(
    html,
    new RegExp(checkedAt.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
  );
  assert.match(
    screen.view.announcement,
    new RegExp(
      `starter is ${result.noticeCheck.notice.state === "on-hold" ? "on hold" : "withdrawn"}`,
    ),
  );
  assert.match(screen.view.announcement, new RegExp(reason));
  return { screen, html };
}

test("saved withdrawal history stays version-specific across offline and refreshed lists", async () => {
  const files = memoryFiles();
  const clock = makeClock(T0);
  let supplierCalls = 0;
  let supplier = () =>
    noticeList(
      [
        notice(
          "1.0.0",
          "withdrawn",
          "Synthetic issue affects the older version.",
          "2026-12-19T08:00:00.000Z",
        ),
      ],
      T0,
    );
  const cache = createNoticeCacheReopen({
    path: CACHE_PATH,
    files: files.api,
    now: clock.now,
    maxAgeMs: DAY,
    supplier: () => {
      supplierCalls += 1;
      return supplier();
    },
  });

  const oldInitial = await cache.check({ belt: "starter", version: "1.0.0" });
  const newInitial = await cache.check({ belt: "starter", version: "2.0.0" });
  assert.equal(supplierCalls, 1);
  assert.equal(oldInitial.noticeCheck.status, "warn");
  assert.equal(oldInitial.noticeCheck.lastChecked, T0);
  assertReview(
    oldInitial,
    "1.0.0",
    "Synthetic issue affects the older version.",
    T0,
  );
  assert.equal(newInitial.noticeCheck.status, "clear");
  assert.equal(newInitial.noticeCheck.lastChecked, T0);
  const newInitialScreen = withdrawalReviewScreen(
    reviewInput(newInitial.noticeCheck, "2.0.0"),
  );
  assert.equal(newInitialScreen.stage, "belt");
  assert.match(
    newInitialScreen.view.announcement,
    /No withdrawn or on-hold notice/,
  );
  assert.match(
    newInitialScreen.view.announcement,
    /appears in the current saved list/,
  );
  assert.match(
    renderNodes(newInitialScreen.body),
    /Last checked: 2026-12-20T10:00:00\.000Z/,
  );

  clock.set(T_OFFLINE);
  supplier = () => {
    throw new Error("synthetic offline interval");
  };
  const oldOffline = await cache.check({ belt: "starter", version: "1.0.0" });
  const newOffline = await cache.check({ belt: "starter", version: "2.0.0" });
  assert.equal(supplierCalls, 3);
  assert.equal(oldOffline.refreshed, false);
  assert.equal(oldOffline.noticeCheck.status, "warn");
  assert.equal(oldOffline.noticeCheck.stale, true);
  assert.equal(oldOffline.saved.checkedAt, T0);
  assertReview(
    oldOffline,
    "1.0.0",
    "Synthetic issue affects the older version.",
    T0,
    true,
  );
  assert.equal(newOffline.refreshed, false);
  assert.equal(newOffline.noticeCheck.status, "unknown");
  assert.notEqual(newOffline.noticeCheck.status, "clear");
  assert.equal(newOffline.noticeCheck.stale, true);
  assert.equal(newOffline.noticeCheck.lastChecked, T0);
  const unknownScreen = withdrawalReviewScreen(
    reviewInput(newOffline.noticeCheck, "2.0.0"),
  );
  assert.equal(unknownScreen.stage, "belt");
  assert.match(
    renderNodes(unknownScreen.body),
    /Last checked: 2026-12-20T10:00:00\.000Z/,
  );
  assert.match(unknownScreen.view.announcement, /unknown/);
  assert.match(
    unknownScreen.view.announcement,
    /last checked on 2026-12-20T10:00:00\.000Z/,
  );
  assert.doesNotMatch(unknownScreen.view.announcement, /current saved list/);

  clock.set(T_UPDATED);
  supplier = () =>
    noticeList(
      [
        notice(
          "1.0.0",
          "withdrawn",
          "Older version remains withdrawn.",
          "2026-12-19T08:00:00.000Z",
        ),
        notice(
          "2.0.0",
          "on-hold",
          "Synthetic review affects the newer version.",
          "2026-12-24T11:00:00.000Z",
        ),
      ],
      T_UPDATED,
    );
  const oldUpdated = await cache.check({ belt: "starter", version: "1.0.0" });
  const newUpdated = await cache.check({ belt: "starter", version: "2.0.0" });
  assert.equal(supplierCalls, 4);
  assert.equal(oldUpdated.refreshed, true);
  assert.equal(oldUpdated.noticeCheck.status, "warn");
  assertReview(
    oldUpdated,
    "1.0.0",
    "Older version remains withdrawn.",
    T_UPDATED,
  );
  assert.equal(newUpdated.refreshed, false);
  assert.equal(newUpdated.noticeCheck.status, "warn");
  assertReview(
    newUpdated,
    "2.0.0",
    "Synthetic review affects the newer version.",
    T_UPDATED,
  );
  assert.match(
    renderNodes(
      withdrawalReviewScreen(reviewInput(newUpdated.noticeCheck, "2.0.0")).body,
    ),
    /Notice issued: 2026-12-24T11:00:00\.000Z/,
  );

  clock.set(T_CURRENT);
  supplier = () => noticeList([], T_CURRENT);
  const oldCurrent = await cache.check({ belt: "starter", version: "1.0.0" });
  const newCurrent = await cache.check({ belt: "starter", version: "2.0.0" });
  assert.equal(supplierCalls, 5);
  for (const [version, result] of [
    ["1.0.0", oldCurrent],
    ["2.0.0", newCurrent],
  ]) {
    assert.equal(result.noticeCheck.status, "clear");
    assert.equal(result.noticeCheck.notice, null);
    assert.equal(result.noticeCheck.lastChecked, T_CURRENT);
    const screen = withdrawalReviewScreen(
      reviewInput(result.noticeCheck, version),
    );
    assert.equal(screen.stage, "belt");
    assert.match(screen.view.announcement, /No withdrawn or on-hold notice/);
    assert.match(screen.view.announcement, /appears in the current saved list/);
    assert.match(
      renderNodes(screen.body),
      /Last checked: 2026-12-28T10:00:00\.000Z/,
    );
  }
});
