import assert from "node:assert/strict";
import { access, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  checkBeltNotice,
  needsRefresh,
  readBeltNotices,
} from "../packages/core/src/belt-notices.ts";
import { createNoticeCacheReopen } from "../packages/core/src/notice-cache-reopen.ts";
import { nodeSettingsFiles } from "../packages/core/src/settings-file.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { withdrawalReviewScreen } from "../packages/picker/src/withdrawal-review-screen.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const BELT_NAME = "starter";
const BELT_VERSION = "1.2.0";
const OBSERVED_AT = "2026-12-20T10:00:00.000Z";
const OBSERVED_MS = Date.parse(OBSERVED_AT);
const ISSUED_AT = "2026-12-19T08:00:00.000Z";
const REASON = "A synthetic security issue was confirmed.";

const BOUNDARY_STEPS = [
  {
    label: "just before expiry",
    offsetMs: DAY_MS - 1,
    expectedStale: false,
  },
  {
    label: "exactly at the freshness boundary",
    offsetMs: DAY_MS,
    expectedStale: false,
  },
  {
    label: "immediately after expiry",
    offsetMs: DAY_MS + 1,
    expectedStale: true,
  },
];

function makeClock(initialMs) {
  let currentMs = initialMs;
  return {
    now: () => new Date(currentMs),
    setMs(nextMs) {
      currentMs = nextMs;
    },
  };
}

function makeNotice(overrides = {}) {
  return {
    belt: BELT_NAME,
    version: BELT_VERSION,
    state: "withdrawn",
    reason: REASON,
    at: ISSUED_AT,
    ...overrides,
  };
}

function makeList(notices, generatedAt = OBSERVED_AT) {
  return readBeltNotices({
    format_version: 1,
    generated_at: generatedAt,
    notices,
  });
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function makeReviewInput(noticeCheck) {
  return {
    belt: {
      requestId: "request-1",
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
    beltName: BELT_NAME,
    version: BELT_VERSION,
    noticeCheck,
  };
}

async function withTempCache(t) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "ct-withdrawal-age-boundary-")),
  );
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return {
    filePath: join(dir, "belt-notices.json"),
    files: nodeSettingsFiles(),
  };
}

async function persistFixture(filePath, files, notices) {
  const list = makeList(notices);
  const seedClock = makeClock(OBSERVED_MS);
  const seeder = createNoticeCacheReopen({
    path: filePath,
    files,
    now: seedClock.now,
    maxAgeMs: DAY_MS,
    supplier: () => list,
  });
  const seeded = await seeder.check({ belt: BELT_NAME, version: BELT_VERSION });
  assert.equal(seeded.refreshed, true);
  assert.equal(seeded.source, "supplier");
  assert.equal(seeded.saved.checkedAt, OBSERVED_AT);
  const raw = await readFile(filePath, "utf8");
  return { saved: { list, checkedAt: OBSERVED_AT }, raw };
}

test("exact withdrawal keeps its reason and check date across the freshness boundary", async (t) => {
  const { filePath, files } = await withTempCache(t);
  const { saved, raw: persistedRaw } = await persistFixture(filePath, files, [
    makeNotice(),
  ]);

  const observedPattern = new RegExp(
    `Last checked: ${escapeRegExp(OBSERVED_AT)}`,
  );
  const issuedPattern = new RegExp(`Notice issued: ${escapeRegExp(ISSUED_AT)}`);
  const reasonPattern = new RegExp(escapeRegExp(REASON));

  for (const step of BOUNDARY_STEPS) {
    await t.test(step.label, async () => {
      const clock = makeClock(OBSERVED_MS + step.offsetMs);
      const currentNow = clock.now();
      let supplierCalls = 0;

      const directStale = needsRefresh(saved, currentNow, DAY_MS);
      const directCheck = checkBeltNotice({
        belt: BELT_NAME,
        version: BELT_VERSION,
        saved,
        now: currentNow,
        maxAgeMs: DAY_MS,
      });

      const reopened = createNoticeCacheReopen({
        path: filePath,
        files,
        now: clock.now,
        maxAgeMs: DAY_MS,
        supplier: () => {
          supplierCalls += 1;
          throw new Error("offline fixture supplier unavailable");
        },
      });
      const result = await reopened.check({
        belt: BELT_NAME,
        version: BELT_VERSION,
      });

      assert.equal(directStale, step.expectedStale);
      assert.equal(directCheck.stale, step.expectedStale);
      assert.equal(result.noticeCheck.stale, step.expectedStale);
      assert.deepEqual(result.noticeCheck, directCheck);

      assert.equal(result.refreshed, false);
      assert.equal(result.source, "cache");
      assert.equal(result.saved.checkedAt, OBSERVED_AT);
      assert.equal(result.noticeCheck.status, "warn");
      assert.equal(result.noticeCheck.needsPerson, true);
      assert.equal(result.noticeCheck.lastChecked, OBSERVED_AT);
      assert.equal(result.noticeCheck.notice.state, "withdrawn");
      assert.equal(result.noticeCheck.notice.reason, REASON);
      assert.equal(result.noticeCheck.notice.at, ISSUED_AT);
      assert.match(result.noticeCheck.text, reasonPattern);
      assert.match(
        result.noticeCheck.text,
        new RegExp(escapeRegExp(OBSERVED_AT)),
      );
      assert.match(
        result.noticeCheck.text,
        new RegExp(escapeRegExp(ISSUED_AT)),
      );

      if (step.expectedStale) {
        assert.equal(supplierCalls, 1);
        assert.match(
          result.refreshError,
          /offline fixture supplier unavailable/,
        );
        assert.match(result.noticeCheck.text, /saved list is out of date/i);
      } else {
        assert.equal(supplierCalls, 0);
        assert.equal(result.refreshError, null);
        assert.doesNotMatch(
          result.noticeCheck.text,
          /saved list is out of date/i,
        );
      }

      const screen = withdrawalReviewScreen(
        makeReviewInput(result.noticeCheck),
      );
      const html = renderNodes(screen.body);
      assert.equal(screen.stage, "notice-review");
      assert.match(html, /<h2>starter \(1\.2\.0\) is withdrawn/);
      assert.match(html, reasonPattern);
      assert.match(html, issuedPattern);
      assert.match(html, observedPattern);
      assert.doesNotMatch(html, /name="action" value="load-items"/);

      if (step.expectedStale) {
        assert.match(html, /saved result is stale/i);
      } else {
        assert.doesNotMatch(html, /saved result is stale/i);
      }

      assert.equal(await readFile(filePath, "utf8"), persistedRaw);
    });
  }
});

test("previously clear list stays clear until expiry, then becomes unknown anchored to last check", async (t) => {
  const { filePath, files } = await withTempCache(t);
  const { saved, raw: persistedRaw } = await persistFixture(
    filePath,
    files,
    [],
  );
  const observedPattern = new RegExp(escapeRegExp(OBSERVED_AT));

  for (const step of BOUNDARY_STEPS) {
    await t.test(step.label, async () => {
      const clock = makeClock(OBSERVED_MS + step.offsetMs);
      const currentNow = clock.now();
      let supplierCalls = 0;

      const directStale = needsRefresh(saved, currentNow, DAY_MS);
      const directCheck = checkBeltNotice({
        belt: BELT_NAME,
        version: BELT_VERSION,
        saved,
        now: currentNow,
        maxAgeMs: DAY_MS,
      });

      const reopened = createNoticeCacheReopen({
        path: filePath,
        files,
        now: clock.now,
        maxAgeMs: DAY_MS,
        supplier: () => {
          supplierCalls += 1;
          throw new Error("offline fixture supplier unavailable");
        },
      });
      const result = await reopened.check({
        belt: BELT_NAME,
        version: BELT_VERSION,
      });

      assert.equal(directStale, step.expectedStale);
      assert.equal(directCheck.stale, step.expectedStale);
      assert.equal(result.noticeCheck.stale, step.expectedStale);
      assert.deepEqual(result.noticeCheck, directCheck);

      assert.equal(result.refreshed, false);
      assert.equal(result.source, "cache");
      assert.equal(result.saved.checkedAt, OBSERVED_AT);
      assert.equal(result.noticeCheck.needsPerson, false);
      assert.equal(result.noticeCheck.notice, null);
      assert.equal(result.noticeCheck.lastChecked, OBSERVED_AT);

      const screen = withdrawalReviewScreen(
        makeReviewInput(result.noticeCheck),
      );
      const html = renderNodes(screen.body);
      assert.equal(screen.stage, "belt");
      assert.match(
        html,
        new RegExp(`Last checked: ${escapeRegExp(OBSERVED_AT)}`),
      );
      assert.doesNotMatch(html, /Review notice and continue/);

      if (step.expectedStale) {
        assert.equal(supplierCalls, 1);
        assert.equal(result.noticeCheck.status, "unknown");
        assert.notEqual(result.noticeCheck.status, "clear");
        assert.match(
          result.refreshError,
          /offline fixture supplier unavailable/,
        );
        assert.match(result.noticeCheck.text, /out of date/i);
        assert.match(result.noticeCheck.text, observedPattern);
        assert.match(html, /unknown because the saved list is out of date/i);
        assert.doesNotMatch(html, /No withdrawn or on-hold notice/i);
      } else {
        assert.equal(supplierCalls, 0);
        assert.equal(result.refreshError, null);
        assert.equal(result.noticeCheck.status, "clear");
        assert.match(html, /No withdrawn or on-hold notice/i);
      }

      assert.equal(await readFile(filePath, "utf8"), persistedRaw);
    });
  }
});

test("no prior check stays unknown and never claims a fresh check across boundary timestamps", async (t) => {
  const { filePath, files } = await withTempCache(t);

  for (const step of BOUNDARY_STEPS) {
    await t.test(step.label, async () => {
      const clock = makeClock(OBSERVED_MS + step.offsetMs);
      const currentNow = clock.now();
      let supplierCalls = 0;

      assert.equal(needsRefresh(null, currentNow, DAY_MS), true);
      const directCheck = checkBeltNotice({
        belt: BELT_NAME,
        version: BELT_VERSION,
        saved: null,
        now: currentNow,
        maxAgeMs: DAY_MS,
      });

      const reopened = createNoticeCacheReopen({
        path: filePath,
        files,
        now: clock.now,
        maxAgeMs: DAY_MS,
        supplier: () => {
          supplierCalls += 1;
          throw new Error("offline fixture supplier unavailable");
        },
      });
      const result = await reopened.check({
        belt: BELT_NAME,
        version: BELT_VERSION,
      });

      assert.equal(supplierCalls, 1);
      assert.deepEqual(result.noticeCheck, directCheck);
      assert.equal(result.refreshed, false);
      assert.equal(result.source, "none");
      assert.equal(result.saved, null);
      assert.match(result.refreshError, /offline fixture supplier unavailable/);
      assert.equal(result.noticeCheck.status, "unknown");
      assert.notEqual(result.noticeCheck.status, "clear");
      assert.equal(result.noticeCheck.needsPerson, false);
      assert.equal(result.noticeCheck.stale, true);
      assert.equal(result.noticeCheck.notice, null);
      assert.equal(result.noticeCheck.lastChecked, null);
      assert.match(result.noticeCheck.text, /never checked/i);

      const screen = withdrawalReviewScreen(
        makeReviewInput(result.noticeCheck),
      );
      const html = renderNodes(screen.body);
      assert.equal(screen.stage, "belt");
      assert.match(html, /never checked/i);
      assert.match(html, /No saved check is available\./);
      assert.doesNotMatch(html, /Last checked:/);
      assert.doesNotMatch(html, /No withdrawn or on-hold notice/i);

      await assert.rejects(() => access(filePath), { code: "ENOENT" });
    });
  }
});

test("unusable check date is treated as stale and never claims a fresh check", () => {
  const now = new Date(OBSERVED_MS);
  const invalidSaved = { list: makeList([]), checkedAt: "not-a-date" };

  assert.equal(needsRefresh(invalidSaved, now, DAY_MS), true);
  const check = checkBeltNotice({
    belt: BELT_NAME,
    version: BELT_VERSION,
    saved: invalidSaved,
    now,
    maxAgeMs: DAY_MS,
  });
  assert.equal(check.status, "unknown");
  assert.equal(check.stale, true);
  assert.equal(check.needsPerson, false);
  assert.equal(check.lastChecked, null);
  assert.match(check.text, /never been checked/i);
  assert.doesNotMatch(check.text, /not-a-date/);

  const screen = withdrawalReviewScreen(makeReviewInput(check));
  const html = renderNodes(screen.body);
  assert.equal(screen.stage, "belt");
  assert.match(html, /No saved check is available\./);
  assert.doesNotMatch(html, /Last checked:/);
  assert.doesNotMatch(html, /No withdrawn or on-hold notice/i);
});
