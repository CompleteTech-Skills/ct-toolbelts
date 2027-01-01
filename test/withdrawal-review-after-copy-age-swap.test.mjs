import assert from "node:assert/strict";
import test from "node:test";
import { readBeltNotices } from "../packages/core/src/belt-notices.ts";
import {
  renderNodes,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { reviewWithdrawalOfflineCopyAge } from "../packages/picker/src/withdrawal-offline-copy-age.ts";
import {
  readWithdrawalReviewAction,
  withdrawalReviewScreen,
} from "../packages/picker/src/withdrawal-review-screen.ts";

const NOW = new Date("2026-12-30T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_AGE_MS = 2 * DAY_MS;

const FRESH_CHECKED_AT = "2026-12-29T12:00:00.000Z";
const STALE_CHECKED_AT = "2026-12-27T11:59:59.999Z";
const GENERATED_AT = "2026-12-28T09:00:00.000Z";

const OLDER_COPY_TIME = "2026-12-28T10:00:00.000Z";
const NEWER_COPY_TIME = "2026-12-29T14:00:00.000Z";

const V1_NOTICE = {
  belt: "sample",
  version: "1.0.0",
  state: "withdrawn",
  at: "2026-12-26T08:00:00.000Z",
  reason: "First version withdrawn after review.",
};

const V11_NOTICE = {
  belt: "sample",
  version: "1.1.0",
  state: "on-hold",
  at: "2026-12-27T09:00:00.000Z",
  reason: "Second version paused pending check.",
};

const WARNING = describeScore(
  { display: "10", level: "good" },
  { estimate: false, personPresent: true },
);

function makeSaved(checkedAt, notices = [V1_NOTICE, V11_NOTICE]) {
  return {
    checkedAt,
    list: readBeltNotices({
      format_version: 1,
      generated_at: GENERATED_AT,
      notices: notices.map((notice) => ({ ...notice })),
    }),
  };
}

function makeEntries({ savedOlder }) {
  const savedTime = savedOlder ? OLDER_COPY_TIME : NEWER_COPY_TIME;
  const importedTime = savedOlder ? NEWER_COPY_TIME : OLDER_COPY_TIME;
  return [
    {
      id: "saved-v1",
      origin: "saved",
      name: "sample",
      version: "1.0.0",
      storedAt: savedTime,
    },
    {
      id: "imported-v1",
      origin: "imported",
      name: "sample",
      version: "1.0.0",
      storedAt: importedTime,
    },
    {
      id: "saved-v11",
      origin: "saved",
      name: "sample",
      version: "1.1.0",
      storedAt: savedTime,
    },
    {
      id: "imported-v11",
      origin: "imported",
      name: "sample",
      version: "1.1.0",
      storedAt: importedTime,
    },
    {
      id: "unaffected-v2",
      origin: savedOlder ? "saved" : "imported",
      name: "sample",
      version: "2.0.0",
      storedAt: importedTime,
    },
  ];
}

function makeReviewInput(row) {
  return {
    belt: {
      requestId: `req-${row.id}`,
      name: `Sample ${row.version}`,
      description: "Synthetic offline belt details.",
      warning: WARNING,
      items: [
        {
          id: `skill-${row.id}`,
          kind: "skill",
          name: "Writer",
          provider: "Example",
          trust: "community",
          tokens: 10,
        },
      ],
    },
    beltName: row.name,
    version: row.version,
    noticeCheck: row.noticeCheck,
  };
}

function expectedAffectedDetails(version) {
  if (version === "1.0.0") {
    return { state: "withdrawn", notice: V1_NOTICE };
  }
  return { state: "on hold", notice: V11_NOTICE };
}

test("swapping saved and imported copy ages preserves review gate, reasons, and last check date", () => {
  const listVariants = [
    {
      label: "fresh list",
      checkedAt: FRESH_CHECKED_AT,
      stale: false,
      unaffectedStatus: "clear",
      timings: (savedOlder) => ({
        saved: savedOlder ? "earlier" : "later",
        imported: savedOlder ? "later" : "earlier",
      }),
    },
    {
      label: "stale list",
      checkedAt: STALE_CHECKED_AT,
      stale: true,
      unaffectedStatus: "unknown",
      timings: () => ({ saved: "later", imported: "later" }),
    },
  ];

  for (const variant of listVariants) {
    const snapshots = new Map();

    for (const savedOlder of [true, false]) {
      const request = {
        entries: makeEntries({ savedOlder }),
        saved: makeSaved(variant.checkedAt),
        now: NOW,
        maxAgeMs: MAX_AGE_MS,
      };
      const before = structuredClone(request);
      const offline = reviewWithdrawalOfflineCopyAge(request);

      assert.deepEqual(request, before, `${variant.label} input mutated`);
      assert.equal(offline.lastChecked, variant.checkedAt);
      assert.equal(offline.stale, variant.stale);

      const offlineRendered = renderUpdate(offline.view);
      assert.ok(offlineRendered.main.includes(variant.checkedAt));
      assert.ok(offlineRendered.announcement.includes(variant.checkedAt));
      assert.match(offlineRendered.main, /you decide/i);
      assert.doesNotMatch(offlineRendered.main, /<(form|button|input|a)\b/i);
      if (variant.stale) {
        assert.match(offlineRendered.main, /out of date/i);
      }

      const expectedTimings = variant.timings(savedOlder);
      const screensByVersion = new Map();

      for (const row of offline.rows) {
        const input = makeReviewInput(row);
        const screen = withdrawalReviewScreen(input);
        const html = renderNodes(screen.body);

        assert.ok(
          html.includes(`Last checked: ${variant.checkedAt}`),
          `${variant.label} ${row.id} should show last check date`,
        );

        if (row.version === "2.0.0") {
          assert.equal(row.noticeCheck.status, variant.unaffectedStatus);
          assert.equal(row.noticeCheck.needsPerson, false);
          assert.equal(screen.stage, "belt");
          assert.match(html, /name="action" value="load-items"/);
          assert.match(html, /Reviewing this notice does not approve loading/);
          assert.doesNotMatch(html, /Review notice and continue/);
          assert.doesNotMatch(html, /name="confirmed"/);
          assert.doesNotMatch(html, new RegExp(V1_NOTICE.reason));
          assert.doesNotMatch(html, new RegExp(V11_NOTICE.reason));
          continue;
        }

        assert.equal(row.timing, expectedTimings[row.origin]);
        assert.equal(row.noticeCheck.status, "warn");
        assert.equal(row.noticeCheck.needsPerson, true);
        assert.equal(screen.stage, "notice-review");

        const { state, notice } = expectedAffectedDetails(row.version);
        const otherReason =
          row.version === "1.0.0" ? V11_NOTICE.reason : V1_NOTICE.reason;

        assert.match(
          html,
          new RegExp(
            `<h2>sample \\(${row.version.replace(".", "\\.")}\\) is ${state}</h2>`,
          ),
        );
        assert.ok(html.includes(`Reason: ${notice.reason}`));
        assert.ok(!html.includes(otherReason));
        assert.ok(html.includes(`Notice issued: ${notice.at}`));
        assert.match(
          html,
          /A person must review this warning before the belt form is available\./,
        );
        assert.match(html, /Review notice and continue/);
        assert.match(html, /Cancel/);
        assert.doesNotMatch(html, /name="action" value="load-items"/);
        assert.doesNotMatch(html, /name="confirmed"/);
        if (variant.stale) {
          assert.ok(html.includes("(saved result is stale)"));
        } else {
          assert.ok(!html.includes("(saved result is stale)"));
        }

        const key = `${row.origin}:${row.version}`;
        screensByVersion.set(key, {
          stage: screen.stage,
          title: screen.view.title,
          announcement: screen.view.announcement,
          html: html.replaceAll(`req-${row.id}`, "REQ"),
        });
      }

      snapshots.set(savedOlder, screensByVersion);
    }

    assert.deepEqual(
      snapshots.get(true),
      snapshots.get(false),
      `${variant.label}: swapping saved and imported copy ages must not change review screens`,
    );
  }
});

test("list age changes independently from copy storage times for cancel and explicit continuation", () => {
  const scenarios = [
    {
      name: "saved older with fresh list",
      savedOlder: true,
      checkedAt: FRESH_CHECKED_AT,
      expectedStale: false,
    },
    {
      name: "imported older with fresh list",
      savedOlder: false,
      checkedAt: FRESH_CHECKED_AT,
      expectedStale: false,
    },
    {
      name: "saved older with stale list",
      savedOlder: true,
      checkedAt: STALE_CHECKED_AT,
      expectedStale: true,
    },
    {
      name: "imported older with stale list",
      savedOlder: false,
      checkedAt: STALE_CHECKED_AT,
      expectedStale: true,
    },
  ];

  for (const scenario of scenarios) {
    const offline = reviewWithdrawalOfflineCopyAge({
      entries: makeEntries({ savedOlder: scenario.savedOlder }),
      saved: makeSaved(scenario.checkedAt),
      now: NOW,
      maxAgeMs: MAX_AGE_MS,
    });
    assert.equal(offline.stale, scenario.expectedStale, scenario.name);

    for (const row of offline.rows) {
      if (row.version === "2.0.0") continue;

      const input = makeReviewInput(row);
      const beforeInput = structuredClone(input);
      const { notice } = expectedAffectedDetails(row.version);

      const cancelled = readWithdrawalReviewAction(
        { action: ["cancel-notice"], request: [input.belt.requestId] },
        input,
      );
      assert.equal(cancelled.stage, "cancelled", `${scenario.name} ${row.id}`);
      const cancelHtml = renderNodes(cancelled.body);
      assert.match(cancelHtml, /Cancelled\. The belt was not loaded\./);
      assert.doesNotMatch(cancelHtml, /name="action" value="load-items"/);
      assert.doesNotMatch(cancelHtml, /name="confirmed"/);

      const continued = readWithdrawalReviewAction(
        { action: ["review-notice"], request: [input.belt.requestId] },
        input,
      );
      assert.equal(continued.stage, "belt", `${scenario.name} ${row.id}`);
      const continueHtml = renderNodes(continued.body);
      assert.ok(continueHtml.includes(`Last checked: ${scenario.checkedAt}`));
      assert.ok(continueHtml.includes(notice.reason));
      assert.match(
        continueHtml,
        /Reviewing this notice does not approve loading/,
      );
      assert.match(continueHtml, /name="action" value="load-items"/);
      assert.doesNotMatch(continueHtml, /name="confirmed"/);

      const wrongRequest = readWithdrawalReviewAction(
        { action: ["review-notice"], request: ["wrong-request"] },
        input,
      );
      assert.equal(wrongRequest.stage, "notice-review");
      const missingAction = readWithdrawalReviewAction(
        { request: [input.belt.requestId] },
        input,
      );
      assert.equal(missingAction.stage, "notice-review");

      assert.deepEqual(input, beforeInput);
    }
  }
});

test("missing offline list keeps every copy unknown without fabricating a warning or approval", () => {
  for (const savedOlder of [true, false]) {
    const offline = reviewWithdrawalOfflineCopyAge({
      entries: makeEntries({ savedOlder }),
      saved: null,
      now: NOW,
      maxAgeMs: MAX_AGE_MS,
    });
    assert.equal(offline.lastChecked, null);
    assert.equal(offline.stale, true);

    for (const row of offline.rows) {
      assert.equal(row.timing, "indeterminate");
      assert.equal(row.noticeCheck.status, "unknown");
      assert.equal(row.noticeCheck.needsPerson, false);

      const screen = withdrawalReviewScreen(makeReviewInput(row));
      const html = renderNodes(screen.body);
      assert.equal(screen.stage, "belt");
      assert.match(html, /No saved check is available\./);
      assert.match(html, /Reviewing this notice does not approve loading/);
      assert.doesNotMatch(html, /Review notice and continue/);
      assert.doesNotMatch(html, /name="confirmed"/);
    }
  }
});
