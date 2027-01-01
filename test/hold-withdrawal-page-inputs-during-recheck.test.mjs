import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { withdrawalReviewPage } from "../packages/picker/src/withdrawal-review-page.ts";
import { readWithdrawalReviewAction } from "../packages/picker/src/withdrawal-review-screen.ts";

const start = Date.parse("2026-12-20T10:00:00.000Z");
const at = (ms) => new Date(start + ms).toISOString();

function copy(id, source, version) {
  return {
    id,
    source,
    beltName: "shared-belt",
    version,
    belt: {
      requestId: `request-${id}`,
      name: "shared-belt",
      warning: describeScore(
        { display: "80", level: "strong-warning" },
        { estimate: false, personPresent: true },
      ),
      items: [
        {
          id: "helper",
          kind: "skill",
          name: "Original helper",
          provider: null,
          trust: "unknown",
          tokens: 10,
        },
      ],
    },
  };
}

function cacheResult(checkedAt, version, reason, refreshed = false) {
  return {
    refreshed,
    saved: {
      checkedAt,
      list: {
        format_version: 1,
        generated_at: checkedAt,
        notices: [
          {
            belt: "shared-belt",
            version,
            state: "withdrawn",
            reason,
            at: at(-2_000),
          },
        ],
      },
    },
  };
}

function assertReview(page, id, version, reason, checkedAt, stale) {
  assert.equal(page.stage, "notice-review");
  assert.equal(page.entryId, id);
  const html = renderNodes(page.body);
  assert.ok(html.includes(`shared-belt (${version}) is withdrawn`));
  assert.deepEqual(html.match(/Reason: [^<]+/g), [`Reason: ${reason}`]);
  assert.deepEqual(html.match(/Last checked: [^<]+/g), [
    `Last checked: ${checkedAt}${stale ? " (saved result is stale)" : ""}`,
  ]);
  assert.match(html, /A person must review/);
  assert.doesNotMatch(html, /load-items|approve|review-notice/);
}

test("overlapping reviews keep their selected copies, versions and freshness when checks finish in reverse", async () => {
  const checks = [];
  const saved = copy("local", "saved", "1.0.0");
  const imported = copy("received", "imported", "1.0.0");
  const other = copy("other", "saved", "2.0.0");
  const input = {
    entries: [saved, imported, other],
    now: new Date(start + 1_000),
    maxAgeMs: 1_000,
    cache: {
      check(pair) {
        const { promise, resolve } = Promise.withResolvers();
        checks.push({ pair, resolve });
        return promise;
      },
    },
  };
  const values = { action: ["open-notice-review"], entry: [saved.id] };
  const first = withdrawalReviewPage(input, values);

  saved.version = "2.0.0";
  imported.version = "2.0.0";
  other.version = "3.0.0";
  values.entry[0] = imported.id;
  input.now.setTime(start + 3_000);
  input.maxAgeMs = 500;
  const second = withdrawalReviewPage(input, values);

  assert.deepEqual(
    checks.map(({ pair }) => pair),
    [
      { belt: "shared-belt", version: "1.0.0" },
      { belt: "shared-belt", version: "2.0.0" },
      { belt: "shared-belt", version: "2.0.0" },
      { belt: "shared-belt", version: "3.0.0" },
    ],
  );
  input.entries.splice(1, 1);
  input.now.setTime(start + 2_500);
  input.maxAgeMs = 1_000;
  checks[3].resolve(cacheResult(at(2_000), "2.0.0", "Second warning"));
  checks[2].resolve(cacheResult(at(1_000), "2.0.0", "Superseded"));
  const importedPage = await second;
  checks[1].resolve(cacheResult(at(-1_000), "1.0.0", "Earlier"));
  checks[0].resolve(cacheResult(at(0), "1.0.0", "First warning"));
  const savedPage = await first;

  assertReview(savedPage, "local", "1.0.0", "First warning", at(0), false);
  assertReview(
    importedPage,
    "received",
    "2.0.0",
    "Second warning",
    at(2_000),
    true,
  );
});

test("the overview keeps the original action and nested belt details even if the first check edits them", async () => {
  const pending = Promise.withResolvers();
  const entry = copy("local", "saved", "1.0.0");
  const original = structuredClone(entry.belt);
  const values = { action: ["back-to-overview"], entry: [entry.id] };
  const input = {
    entries: [entry],
    now: new Date(start),
    maxAgeMs: 1_000,
    cache: {
      check() {
        values.action[0] = "open-notice-review";
        entry.belt.requestId = "replacement";
        entry.belt.warning.confirm = "none";
        entry.belt.items[0].name = "Replacement helper";
        entry.belt.items.push({ ...entry.belt.items[0], id: "extra" });
        input.now.setTime(start + 5_000);
        return pending.promise;
      },
    },
  };
  const overview = withdrawalReviewPage(input, values);
  pending.resolve(cacheResult(at(100), "1.0.0", "Updated reason", true));
  const page = await overview;
  assert.equal(page.stage, "overview");
  assert.equal(page.evaluatedAt, at(100));
  assert.equal(page.lastChecked, at(100));
  assert.equal(page.stale, false);
  const { reviewInput } = page.rows[0];
  assert.deepEqual(reviewInput.belt, original);
  assert.equal(reviewInput.noticeCheck.needsPerson, true);
  assert.equal(reviewInput.noticeCheck.notice.reason, "Updated reason");

  const choose = (action, request = original.requestId) =>
    readWithdrawalReviewAction(
      { action: [action], request: [request] },
      reviewInput,
    );
  assert.equal(choose("review-notice", "replacement").stage, "notice-review");
  assert.equal(choose("cancel-notice").stage, "cancelled");
  const continued = choose("review-notice");
  assert.equal(continued.stage, "belt");
  assert.match(renderNodes(continued.body), /Original helper/);
  assert.match(renderNodes(continued.body), /name="confirmed"/);
});

test("an invalid starting clock is rejected before any cache check", async () => {
  const input = {
    entries: [copy("local", "saved", "1.0.0")],
    now: new Date(NaN),
    maxAgeMs: 1_000,
    cache: { check: () => assert.fail("unexpected cache check") },
  };
  await assert.rejects(withdrawalReviewPage(input), /now must be a valid Date/);
});
