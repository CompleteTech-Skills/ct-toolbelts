import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createNoticeCacheReopen } from "../packages/core/src/notice-cache-reopen.ts";
import { nodeSettingsFiles } from "../packages/core/src/settings-file.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import {
  readWithdrawalReviewAction,
  withdrawalReviewScreen,
} from "../packages/picker/src/withdrawal-review-screen.ts";
import { reviewWithdrawalVersionScope } from "../packages/picker/src/withdrawal-version-scope-review.ts";

const DAY = 24 * 60 * 60 * 1000;
const T0 = "2026-12-20T10:00:00.000Z";
const T0_GEN = "2026-12-20T09:00:00.000Z";
const T_FRESH_MID = "2026-12-20T22:00:00.000Z";
const T_BOUNDARY = "2026-12-21T10:00:00.000Z";
const T_EXPIRED = "2026-12-21T10:00:00.001Z";
const T_FAILED_LATER = "2026-12-21T11:00:00.000Z";
const T_REFRESHED = "2026-12-21T12:00:00.000Z";
const T_REFRESHED_GEN = "2026-12-21T11:30:00.000Z";
const T_REUSE = "2026-12-21T12:30:00.000Z";

const ALPHA_REASON_1 = "Synthetic issue reported for alpha 1.0.0.";
const ALPHA_REASON_2 = "Synthetic issue confirmed and updated for alpha 1.0.0.";
const BETA_REASON = "Synthetic hold applies to every beta version.";

function makeClock(iso) {
  let current = Date.parse(iso);
  return {
    now: () => new Date(current),
    set(nextIso) {
      current = Date.parse(nextIso);
    },
  };
}

function noticeList(notices, generatedAt) {
  return {
    format_version: 1,
    generated_at: generatedAt,
    notices,
  };
}

function reviewInput(noticeCheck, beltName, version, requestId) {
  return {
    belt: {
      requestId,
      name: `${beltName} belt`,
      description: "Synthetic offline test belt.",
      warning: describeScore(
        { display: "10", level: "good" },
        { estimate: false, personPresent: true },
      ),
      items: [
        {
          id: `${beltName}-skill-1`,
          kind: "skill",
          name: "Helper",
          provider: "Example",
          trust: "community",
          tokens: 10,
        },
      ],
    },
    beltName,
    version,
    noticeCheck,
  };
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function assertDisplayedCheckDate(
  html,
  expectedDate,
  { staleLabel = false, hasSentence = false } = {},
) {
  const suffix = staleLabel ? " (saved result is stale)" : "";
  assert.deepEqual(html.match(/Last checked:[^<]*/gi), [
    `Last checked: ${expectedDate}${suffix}`,
  ]);
  assert.deepEqual(
    html.match(/last checked on [^\s<]+/gi) ?? [],
    hasSentence ? [`last checked on ${expectedDate}.`] : [],
  );
}

test("batch straddling cache expiry keeps last successful check date, version scope, reuse, and person choice", async (t) => {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "ct-recheck-batch-")),
  );
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const filePath = join(dir, "belt-notices.json");
  const files = nodeSettingsFiles();
  const clock = makeClock(T0);

  let supplierCalls = 0;
  let supplierMode = "initial";
  const supplier = async () => {
    supplierCalls += 1;
    if (supplierMode === "initial") {
      return noticeList(
        [
          {
            belt: "alpha",
            version: "1.0.0",
            state: "withdrawn",
            reason: ALPHA_REASON_1,
            at: "2026-12-19T08:00:00.000Z",
          },
          {
            belt: "beta",
            version: null,
            state: "withdrawn",
            reason: BETA_REASON,
            at: "2026-12-18T12:00:00.000Z",
          },
        ],
        T0_GEN,
      );
    }
    if (supplierMode === "fail") {
      throw new Error("offline\u202Erefresh failed");
    }
    return noticeList(
      [
        {
          belt: "alpha",
          version: "1.0.0",
          state: "withdrawn",
          reason: ALPHA_REASON_2,
          at: "2026-12-21T11:00:00.000Z",
        },
        {
          belt: "beta",
          version: null,
          state: "withdrawn",
          reason: BETA_REASON,
          at: "2026-12-18T12:00:00.000Z",
        },
      ],
      T_REFRESHED_GEN,
    );
  };

  const cache = createNoticeCacheReopen({
    path: filePath,
    files,
    now: clock.now,
    maxAgeMs: DAY,
    supplier,
  });

  const entries = [
    { id: "alpha-1", source: "saved", beltName: "alpha", version: "1.0.0" },
    { id: "alpha-2", source: "saved", beltName: "alpha", version: "2.0.0" },
    { id: "beta-3", source: "saved", beltName: "beta", version: "3.1.0" },
    { id: "gamma-0", source: "saved", beltName: "gamma", version: "0.5.0" },
  ];

  // Seed cache while fresh and check the first half of a batch before expiry.
  const initialAlpha1 = await cache.check({ belt: "alpha", version: "1.0.0" });
  assert.equal(supplierCalls, 1);
  assert.equal(initialAlpha1.refreshed, true);
  assert.equal(initialAlpha1.source, "supplier");
  assert.equal(initialAlpha1.refreshError, null);
  assert.equal(initialAlpha1.saved.checkedAt, T0);
  assert.equal(initialAlpha1.noticeCheck.status, "warn");
  assert.equal(initialAlpha1.noticeCheck.stale, false);
  assert.equal(initialAlpha1.noticeCheck.lastChecked, T0);
  assert.equal(initialAlpha1.noticeCheck.notice.reason, ALPHA_REASON_1);
  assert.equal(initialAlpha1.noticeCheck.notice.version, "1.0.0");

  clock.set(T_FRESH_MID);
  const freshAlpha2 = await cache.check({ belt: "alpha", version: "2.0.0" });
  assert.equal(supplierCalls, 1);
  assert.equal(freshAlpha2.refreshed, false);
  assert.equal(freshAlpha2.source, "cache");
  assert.deepEqual(freshAlpha2.saved, initialAlpha1.saved);
  assert.equal(freshAlpha2.noticeCheck.status, "clear");
  assert.equal(freshAlpha2.noticeCheck.notice, null);
  assert.equal(freshAlpha2.noticeCheck.stale, false);
  assert.equal(freshAlpha2.noticeCheck.lastChecked, T0);

  // At the exact max-age boundary the saved list is still fresh.
  clock.set(T_BOUNDARY);
  const boundaryBeta = await cache.check({ belt: "beta", version: "3.1.0" });
  assert.equal(supplierCalls, 1);
  assert.equal(boundaryBeta.refreshed, false);
  assert.equal(boundaryBeta.source, "cache");
  assert.deepEqual(boundaryBeta.saved, initialAlpha1.saved);
  assert.equal(boundaryBeta.noticeCheck.status, "warn");
  assert.equal(boundaryBeta.noticeCheck.stale, false);
  assert.equal(boundaryBeta.noticeCheck.lastChecked, T0);
  assert.equal(boundaryBeta.noticeCheck.notice.version, null);

  const rawBeforeFailure = await readFile(filePath, "utf8");

  // Cross expiration during the batch and let refresh fail for every belt.
  supplierMode = "fail";
  clock.set(T_EXPIRED);
  const failedGamma = await cache.check({ belt: "gamma", version: "0.5.0" });
  assert.equal(failedGamma.refreshed, false);
  assert.equal(failedGamma.source, "cache");
  assert.equal(failedGamma.noticeCheck.status, "unknown");
  assert.equal(failedGamma.noticeCheck.needsPerson, false);
  assert.equal(failedGamma.noticeCheck.stale, true);
  assert.equal(failedGamma.noticeCheck.lastChecked, T0);
  assert.doesNotMatch(failedGamma.refreshError, /[\p{Cc}\p{Cf}\u2028\u2029]/u);

  clock.set(T_FAILED_LATER);
  const failedAlpha1 = await cache.check({ belt: "alpha", version: "1.0.0" });
  const failedAlpha2 = await cache.check({ belt: "alpha", version: "2.0.0" });
  const failedBeta = await cache.check({ belt: "beta", version: "3.1.0" });
  assert.equal(supplierCalls, 5);

  for (const [entry, result] of [
    [entries[0], failedAlpha1],
    [entries[1], failedAlpha2],
    [entries[2], failedBeta],
    [entries[3], failedGamma],
  ]) {
    assert.equal(result.refreshed, false);
    assert.equal(result.source, "cache");
    assert.deepEqual(result.saved, initialAlpha1.saved);
    assert.equal(result.noticeCheck.stale, true);
    assert.equal(result.noticeCheck.lastChecked, T0);
    const screen = withdrawalReviewScreen(
      reviewInput(
        result.noticeCheck,
        entry.beltName,
        entry.version,
        `req-stale-${entry.id}`,
      ),
    );
    const html = renderNodes(screen.body);
    const withdrawn = result.noticeCheck.status === "warn";
    assert.equal(screen.stage, withdrawn ? "notice-review" : "belt");
    assertDisplayedCheckDate(html, T0, {
      staleLabel: withdrawn,
      hasSentence: !withdrawn,
    });
    assert.doesNotMatch(html, new RegExp(escapeRegExp(T_EXPIRED)));
    assert.doesNotMatch(html, new RegExp(escapeRegExp(T_FAILED_LATER)));
  }

  // Withdrawn warnings stay scoped to their own version while unaffected copies are unknown.
  assert.equal(failedAlpha1.noticeCheck.status, "warn");
  assert.equal(failedAlpha1.noticeCheck.notice.reason, ALPHA_REASON_1);
  assert.equal(failedAlpha1.noticeCheck.notice.version, "1.0.0");
  assert.equal(failedAlpha2.noticeCheck.status, "unknown");
  assert.equal(failedAlpha2.noticeCheck.notice, null);
  assert.equal(failedBeta.noticeCheck.status, "warn");
  assert.equal(failedBeta.noticeCheck.notice.reason, BETA_REASON);
  assert.equal(failedBeta.noticeCheck.notice.version, null);

  const staleScope = reviewWithdrawalVersionScope({
    entries,
    saved: failedBeta.saved,
    now: clock.now(),
    maxAgeMs: DAY,
  });
  assert.deepEqual(
    staleScope.rows.map((row) => [row.id, row.scope, row.noticeCheck.stale]),
    [
      ["alpha-1", "version", true],
      ["alpha-2", null, true],
      ["beta-3", "whole-belt", true],
      ["gamma-0", null, true],
    ],
  );
  assert.equal(await readFile(filePath, "utf8"), rawBeforeFailure);

  // Refresh succeeds with a changed reason only for alpha; beta stays unchanged.
  supplierMode = "updated";
  clock.set(T_REFRESHED);
  const refreshedAlpha1 = await cache.check({
    belt: "alpha",
    version: "1.0.0",
  });
  const callsAfterRefresh = supplierCalls;
  assert.equal(callsAfterRefresh, 6);
  assert.equal(refreshedAlpha1.refreshed, true);
  assert.equal(refreshedAlpha1.source, "supplier");
  assert.equal(refreshedAlpha1.refreshError, null);
  assert.equal(refreshedAlpha1.saved.checkedAt, T_REFRESHED);
  assert.equal(refreshedAlpha1.noticeCheck.status, "warn");
  assert.equal(refreshedAlpha1.noticeCheck.stale, false);
  assert.equal(refreshedAlpha1.noticeCheck.lastChecked, T_REFRESHED);
  assert.equal(refreshedAlpha1.noticeCheck.notice.reason, ALPHA_REASON_2);
  assert.equal(refreshedAlpha1.noticeCheck.notice.version, "1.0.0");

  // Reopen/subsequent checks reuse the later successful refresh without calling supplier.
  const reopened = createNoticeCacheReopen({
    path: filePath,
    files,
    now: clock.now,
    maxAgeMs: DAY,
    supplier,
  });
  clock.set(T_REUSE);
  const reusedAlpha2 = await reopened.check({
    belt: "alpha",
    version: "2.0.0",
  });
  const reusedBeta = await reopened.check({ belt: "beta", version: "3.1.0" });
  const reusedGamma = await reopened.check({ belt: "gamma", version: "0.5.0" });
  assert.equal(supplierCalls, callsAfterRefresh);

  assert.equal(reusedAlpha2.noticeCheck.status, "clear");
  assert.equal(reusedAlpha2.noticeCheck.notice, null);
  assert.equal(reusedBeta.noticeCheck.status, "warn");
  assert.equal(reusedBeta.noticeCheck.notice.reason, BETA_REASON);
  assert.equal(reusedBeta.noticeCheck.notice.version, null);
  assert.equal(reusedGamma.noticeCheck.status, "clear");
  assert.equal(reusedGamma.noticeCheck.notice, null);

  for (const [entry, result] of [
    [entries[0], refreshedAlpha1],
    [entries[1], reusedAlpha2],
    [entries[2], reusedBeta],
    [entries[3], reusedGamma],
  ]) {
    assert.equal(result.saved.checkedAt, T_REFRESHED);
    assert.deepEqual(result.saved.list, refreshedAlpha1.saved.list);
    assert.equal(result.noticeCheck.stale, false);
    assert.equal(result.noticeCheck.lastChecked, T_REFRESHED);
    const screen = withdrawalReviewScreen(
      reviewInput(
        result.noticeCheck,
        entry.beltName,
        entry.version,
        `req-fresh-${entry.id}`,
      ),
    );
    const html = renderNodes(screen.body);
    assert.equal(
      screen.stage,
      result.noticeCheck.status === "warn" ? "notice-review" : "belt",
    );
    assertDisplayedCheckDate(html, T_REFRESHED);
  }

  const freshScope = reviewWithdrawalVersionScope({
    entries,
    saved: reusedGamma.saved,
    now: clock.now(),
    maxAgeMs: DAY,
  });
  assert.equal(freshScope.rows[0].noticeCheck.notice.reason, ALPHA_REASON_2);
  assert.deepEqual(
    freshScope.rows.map((row) => [
      row.id,
      row.scope,
      row.noticeCheck.lastChecked,
    ]),
    [
      ["alpha-1", "version", T_REFRESHED],
      ["alpha-2", null, T_REFRESHED],
      ["beta-3", "whole-belt", T_REFRESHED],
      ["gamma-0", null, T_REFRESHED],
    ],
  );

  // Person's choice is preserved and never mutates the saved notice cache.
  const rawAfterRefresh = await readFile(filePath, "utf8");

  const alphaInput = reviewInput(
    refreshedAlpha1.noticeCheck,
    "alpha",
    "1.0.0",
    "req-choice-alpha",
  );
  const alphaGate = readWithdrawalReviewAction({}, alphaInput);
  assert.equal(alphaGate.stage, "notice-review");
  const alphaGateHtml = renderNodes(alphaGate.body);
  assertDisplayedCheckDate(alphaGateHtml, T_REFRESHED);
  assert.ok(alphaGateHtml.includes(ALPHA_REASON_2));

  const alphaCancelled = readWithdrawalReviewAction(
    { action: ["cancel-notice"], request: ["req-choice-alpha"] },
    alphaInput,
  );
  assert.equal(alphaCancelled.stage, "cancelled");
  assert.match(renderNodes(alphaCancelled.body), /not loaded/i);

  const betaInput = reviewInput(
    reusedBeta.noticeCheck,
    "beta",
    "3.1.0",
    "req-choice-beta",
  );
  const betaGate = readWithdrawalReviewAction({}, betaInput);
  assert.equal(betaGate.stage, "notice-review");
  const betaGateHtml = renderNodes(betaGate.body);
  assertDisplayedCheckDate(betaGateHtml, T_REFRESHED);
  assert.ok(betaGateHtml.includes(BETA_REASON));
  const betaContinued = readWithdrawalReviewAction(
    { action: ["review-notice"], request: ["req-choice-beta"] },
    betaInput,
  );
  assert.equal(betaContinued.stage, "belt");
  const betaHtml = renderNodes(betaContinued.body);
  assertDisplayedCheckDate(betaHtml, T_REFRESHED, { hasSentence: true });
  assert.match(betaHtml, /does not approve loading/i);

  assert.equal(await readFile(filePath, "utf8"), rawAfterRefresh);
});
