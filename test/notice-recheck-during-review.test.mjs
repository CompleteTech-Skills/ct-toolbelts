import assert from "node:assert/strict";
import test from "node:test";
import { resolve } from "node:path";
import { createNoticeCacheReopen } from "../packages/core/src/notice-cache-reopen.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { withdrawalReviewScreen } from "../packages/picker/src/withdrawal-review-screen.ts";

const DAY = 24 * 60 * 60 * 1000;
const MAX_AGE = DAY;
const CACHE_PATH = resolve("test-cache", "notices.json");
const REASON = "A synthetic review finding.";
const ISSUE_AT = "2026-12-01T08:00:00.000Z";
const T0 = "2026-12-10T10:00:00.000Z";
const T1 = "2026-12-12T10:00:00.000Z";
const T2 = "2026-12-14T10:00:00.000Z";
const T3 = "2026-12-16T10:00:00.000Z";
const T_OFFLINE = "2026-12-18T10:00:00.000Z";
const T_REMOVED = "2026-12-20T10:00:00.000Z";

function memoryFiles() {
  const values = new Map();
  return {
    values,
    api: {
      async read(path) {
        return values.get(path) ?? null;
      },
      async replace(path, text) {
        values.set(path, text);
      },
      async withLock(_path, action) {
        return action();
      },
    },
  };
}

function clock(initial) {
  let value = new Date(initial);
  return {
    now: () => new Date(value),
    set(iso) {
      value = new Date(iso);
    },
  };
}

function notice(belt, version) {
  return {
    belt,
    version,
    state: "withdrawn",
    reason: REASON,
    at: ISSUE_AT,
  };
}

function payload(notices, generatedAt) {
  return { format_version: 1, generated_at: generatedAt, notices };
}

const entries = [
  { id: "same-v1", beltName: "starter", version: "1.0.0" },
  { id: "same-v2", beltName: "starter", version: "2.0.0" },
  { id: "neighbor", beltName: "starter-kit", version: "1.0.0" },
];

function screenFor(entry, noticeCheck) {
  return withdrawalReviewScreen({
    belt: {
      requestId: `request-${entry.id}`,
      name: entry.beltName,
      description: "Synthetic belt used for notice review.",
      warning: describeScore(
        { display: "10", level: "good" },
        { estimate: false, personPresent: true },
      ),
      items: [],
    },
    beltName: entry.beltName,
    version: entry.version,
    noticeCheck,
  });
}

function assertReview(entry, result, expected) {
  const { noticeCheck } = result;
  assert.equal(noticeCheck.status, expected.status, entry.id);
  assert.equal(noticeCheck.needsPerson, expected.needsPerson, entry.id);
  assert.equal(noticeCheck.lastChecked, expected.lastChecked, entry.id);
  assert.equal(noticeCheck.stale, expected.stale, entry.id);
  assert.equal(noticeCheck.notice?.reason ?? null, expected.reason, entry.id);
  const screen = screenFor(entry, noticeCheck);
  assert.equal(
    screen.stage,
    expected.needsPerson ? "notice-review" : "belt",
    entry.id,
  );
  const html = renderNodes(screen.body);
  assert.match(
    html,
    new RegExp(`Last checked: ${expected.lastChecked.replaceAll(".", "\\.")}`),
  );
  if (expected.reason === null) {
    assert.doesNotMatch(html, new RegExp(REASON));
  } else {
    assert.match(html, new RegExp(`Reason: ${REASON.replaceAll(".", "\\.")}`));
  }
  if (expected.stale && expected.reason !== null) {
    assert.match(html, /saved result is stale/);
  } else if (expected.stale) {
    assert.match(html, /out of date/);
  } else {
    assert.doesNotMatch(html, /saved result is stale|out of date/);
  }
}

test("review reflects notice scope changes while library entries stay unchanged", async () => {
  const storage = memoryFiles();
  const fakeClock = clock(T0);
  let nextPayload = payload([notice("starter", "1.0.0")], T0);
  let offline = false;
  const cache = createNoticeCacheReopen({
    path: CACHE_PATH,
    files: storage.api,
    now: fakeClock.now,
    maxAgeMs: MAX_AGE,
    supplier: () => {
      if (offline) throw new Error("synthetic offline interval");
      return nextPayload;
    },
  });

  async function checkAll(lastChecked, matchingVersions, stale = false) {
    for (const entry of entries) {
      const result = await cache.check({
        belt: entry.beltName,
        version: entry.version,
      });
      const match =
        matchingVersions.includes(entry.version) &&
        entry.beltName === "starter";
      assertReview(entry, result, {
        status: stale && !match ? "unknown" : match ? "warn" : "clear",
        needsPerson: match,
        lastChecked,
        stale,
        reason: match ? REASON : null,
      });
    }
  }

  assert.deepEqual(entries, [
    { id: "same-v1", beltName: "starter", version: "1.0.0" },
    { id: "same-v2", beltName: "starter", version: "2.0.0" },
    { id: "neighbor", beltName: "starter-kit", version: "1.0.0" },
  ]);

  await checkAll(T0, ["1.0.0"]);

  fakeClock.set(T1);
  nextPayload = payload([notice("starter", null)], T1);
  await checkAll(T1, ["1.0.0", "2.0.0"]);

  fakeClock.set(T2);
  nextPayload = payload([notice("starter", "2.0.0")], T2);
  await checkAll(T2, ["2.0.0"]);

  fakeClock.set(T_OFFLINE);
  offline = true;
  await checkAll(T2, ["2.0.0"], true);

  fakeClock.set(T_REMOVED);
  offline = false;
  nextPayload = payload([], T_REMOVED);
  await checkAll(T_REMOVED, []);

  assert.deepEqual(
    entries.map(({ id }) => id),
    ["same-v1", "same-v2", "neighbor"],
  );
});
