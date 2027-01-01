import assert from "node:assert/strict";
import test from "node:test";
import {
  checkBeltNotice,
  needsRefresh,
  readBeltNotices,
} from "../packages/core/src/belt-notices.ts";
import { createNoticeCacheReopen } from "../packages/core/src/notice-cache-reopen.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { withdrawalReviewScreen } from "../packages/picker/src/withdrawal-review-screen.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const BELT = "starter";
const VERSION = "1.2.0";
const REASON = "A synthetic security issue was confirmed for this version.";

const fixtures = [
  {
    name: "offset timestamps",
    issuedAt: "2027-01-01T00:00:00.000+02:00",
    generatedAt: "2027-01-01T00:15:00.000+02:00",
    checkedAt: "2027-01-01T00:30:00.000+02:00",
    newerGeneratedAt: "2026-12-31T23:00:00.000Z",
  },
  {
    name: "equivalent UTC timestamps",
    issuedAt: "2026-12-31T22:00:00.000Z",
    generatedAt: "2026-12-31T22:15:00.000Z",
    checkedAt: "2026-12-31T22:30:00.000Z",
    newerGeneratedAt: "2026-12-31T23:00:00.000Z",
  },
];

function memoryFiles() {
  const values = new Map();
  return {
    api: {
      async read(path) {
        return values.get(path) ?? null;
      },
      async replace(path, value) {
        values.set(path, value);
      },
      async withLock(_path, action) {
        return action();
      },
    },
    values,
  };
}

function list(issuedAt, generatedAt, reason = REASON) {
  return readBeltNotices({
    format_version: 1,
    generated_at: generatedAt,
    notices: [
      {
        belt: BELT,
        version: VERSION,
        state: "withdrawn",
        reason,
        at: issuedAt,
      },
    ],
  });
}

function review(noticeCheck) {
  return withdrawalReviewScreen({
    belt: {
      requestId: "request-starter",
      name: "Starter belt",
      description: "Synthetic belt details.",
      warning: describeScore(
        { display: "10", level: "good" },
        { estimate: false, personPresent: true },
      ),
      items: [],
    },
    beltName: BELT,
    version: VERSION,
    noticeCheck,
  });
}

function cache({ storage, now, supplier }) {
  return createNoticeCacheReopen({
    path: "/synthetic/notices.json",
    files: storage.api,
    now,
    maxAgeMs: DAY_MS,
    supplier,
  });
}

test("withdrawal review history is consistent for equivalent UTC offsets", async (t) => {
  const outcomes = [];

  for (const fixture of fixtures) {
    await t.test(fixture.name, async () => {
      const instants = Object.fromEntries(
        ["issuedAt", "generatedAt", "checkedAt", "newerGeneratedAt"].map(
          (key) => [key, Date.parse(fixture[key])],
        ),
      );
      assert.equal(instants.issuedAt, Date.parse(fixtures[1].issuedAt));
      assert.equal(instants.generatedAt, Date.parse(fixtures[1].generatedAt));
      assert.equal(instants.checkedAt, Date.parse(fixtures[1].checkedAt));
      if (fixture.name === "offset timestamps") {
        assert.ok(fixture.newerGeneratedAt < fixture.generatedAt);
      } else {
        assert.ok(fixture.newerGeneratedAt > fixture.generatedAt);
      }
      assert.ok(instants.newerGeneratedAt > instants.generatedAt);

      const storage = memoryFiles();
      let nowMs = instants.checkedAt;
      const clock = () => new Date(nowMs);
      let supplierCalls = 0;
      const initial = cache({
        storage,
        now: clock,
        supplier: () => {
          supplierCalls += 1;
          return list(fixture.issuedAt, fixture.generatedAt);
        },
      });
      const loaded = await initial.check({ belt: BELT, version: VERSION });
      assert.equal(loaded.refreshed, true);
      assert.equal(loaded.saved.checkedAt, new Date(nowMs).toISOString());
      assert.equal(loaded.noticeCheck.notice.at, fixture.issuedAt);

      // Reopen from injected local storage at the inclusive freshness edge.
      nowMs += DAY_MS;
      assert.equal(needsRefresh(loaded.saved, clock(), DAY_MS), false);
      const reopened = await cache({
        storage,
        now: clock,
        supplier: () => {
          supplierCalls += 1;
          throw new Error("fresh local cache should be reused");
        },
      }).check({ belt: BELT, version: VERSION });
      assert.equal(reopened.refreshed, false);
      assert.equal(reopened.source, "cache");
      assert.equal(reopened.noticeCheck.stale, false);
      assert.equal(supplierCalls, 1);

      const boundaryReview = review(reopened.noticeCheck);
      assert.equal(boundaryReview.stage, "notice-review");
      const boundaryHtml = renderNodes(boundaryReview.body);
      assert.match(boundaryHtml, new RegExp(REASON));
      assert.match(boundaryHtml, /starter \(1\.2\.0\) is withdrawn/);
      assert.doesNotMatch(boundaryHtml, /saved result is stale/);
      assert.match(boundaryHtml, /Last checked: 2026-12-31T22:30:00\.000Z/);
      assert.match(boundaryHtml, /Notice issued:/);

      // One millisecond past the inclusive boundary, a failed refresh keeps
      // the last good withdrawal reason and marks the cached result stale.
      nowMs += 1;
      assert.equal(needsRefresh(loaded.saved, clock(), DAY_MS), true);
      const offline = await cache({
        storage,
        now: clock,
        supplier: () => {
          supplierCalls += 1;
          throw new Error("synthetic refresh unavailable");
        },
      }).check({ belt: BELT, version: VERSION });
      assert.equal(offline.refreshed, false);
      assert.equal(offline.source, "cache");
      assert.equal(offline.noticeCheck.stale, true);
      assert.equal(offline.noticeCheck.notice.reason, REASON);
      assert.equal(offline.noticeCheck.lastChecked, loaded.saved.checkedAt);
      const staleHtml = renderNodes(review(offline.noticeCheck).body);
      assert.match(staleHtml, new RegExp(REASON));
      assert.match(staleHtml, /starter \(1\.2\.0\) is withdrawn/);
      assert.match(staleHtml, /saved result is stale/);
      assert.match(staleHtml, /Last checked: 2026-12-31T22:30:00\.000Z/);
      assert.match(staleHtml, /Notice issued:/);

      // An actually newer publication can have a lexically earlier timestamp
      // when its offset differs; compare instants and accept the refresh.
      const refreshed = await cache({
        storage,
        now: clock,
        supplier: () =>
          list(fixture.issuedAt, fixture.newerGeneratedAt, REASON),
      }).check({ belt: BELT, version: VERSION });
      assert.equal(refreshed.refreshed, true);
      assert.equal(refreshed.noticeCheck.stale, false);
      assert.equal(refreshed.noticeCheck.notice.reason, REASON);
      assert.equal(
        Date.parse(refreshed.saved.list.generated_at),
        instants.newerGeneratedAt,
      );
      assert.equal(refreshed.saved.checkedAt, new Date(nowMs).toISOString());
      outcomes.push({
        reason: refreshed.noticeCheck.notice.reason,
        version: refreshed.noticeCheck.notice.version,
        stale: refreshed.noticeCheck.stale,
        lastChecked: Date.parse(refreshed.noticeCheck.lastChecked),
        issuedAt: Date.parse(refreshed.noticeCheck.notice.at),
        html: renderNodes(review(refreshed.noticeCheck).body),
      });
      assert.equal(supplierCalls, 2);
    });
  }

  assert.equal(outcomes[0].reason, outcomes[1].reason);
  assert.equal(outcomes[0].version, outcomes[1].version);
  assert.equal(outcomes[0].stale, outcomes[1].stale);
  assert.equal(outcomes[0].lastChecked, outcomes[1].lastChecked);
  assert.equal(outcomes[0].issuedAt, outcomes[1].issuedAt);
  for (const outcome of outcomes) {
    assert.match(outcome.html, new RegExp(REASON));
    assert.match(outcome.html, /starter \(1\.2\.0\) is withdrawn/);
    assert.doesNotMatch(outcome.html, /saved result is stale/);
    assert.match(outcome.html, /Last checked: 2027-01-01T22:30:00\.001Z/);
  }
});
