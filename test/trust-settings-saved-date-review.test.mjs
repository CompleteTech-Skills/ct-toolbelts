import test from "node:test";
import assert from "node:assert/strict";
import {
  checkTrustState,
  emptyTrustState,
  listTrust,
} from "../packages/core/src/trust-settings.ts";
import {
  buildTrustSavedDateReview,
  createTrustSavedDateReviewScreen,
  parseSavedAt,
  renderTrustSavedDateReview,
  TRUST_REVIEW_CANCEL_ACTION,
  TRUST_REVIEW_MODE_ACTION,
  TRUST_REVIEW_REFRESH_ACTION,
  TRUST_REVIEW_SELECT_ACTION,
  TRUST_REVIEW_STEP_ACTION,
} from "../packages/picker/src/trust-settings-saved-date-review.ts";
import { startPicker } from "../packages/picker/src/picker-server.ts";

const grant = (overrides = {}) => {
  const result = {
    valid: true,
    scope: "skill",
    scopeId: "skill:alpha",
    setting: "one-time",
    operations: ["load"],
    itemId: "skill:alpha",
    approvedVersion: "v1",
    ...overrides,
  };
  for (const key of Object.keys(result)) {
    if (result[key] === undefined) delete result[key];
  }
  return result;
};

const saved = (g, label = g.scopeId, savedAt = "2026-06-01T12:00:00Z") => ({
  grant: g,
  label,
  savedAt,
});

function memoryReader(initial) {
  let current = initial;
  let reads = 0;
  return {
    get reads() {
      return reads;
    },
    set(next) {
      current = next;
    },
    async read() {
      reads += 1;
      if (current instanceof Error) throw current;
      return current;
    },
  };
}

test("parseSavedAt handles explicit offsets and rejects unrecognized strings", () => {
  const utc = parseSavedAt("2026-03-15T12:00:00Z");
  const plusTwo = parseSavedAt("2026-03-15T14:00:00+02:00");
  const minusFive = parseSavedAt("2026-03-15T07:00:00-05:00");
  const frac = parseSavedAt("2026-03-15T12:00:00.250000Z");

  assert.equal(utc.status, "dated");
  assert.equal(plusTwo.status, "dated");
  assert.equal(minusFive.status, "dated");
  assert.equal(plusTwo.epochMs, utc.epochMs);
  assert.equal(minusFive.epochMs, utc.epochMs);
  assert.equal(plusTwo.fractionNanos, utc.fractionNanos);
  assert.equal(minusFive.fractionNanos, utc.fractionNanos);
  assert.equal(frac.status, "dated");
  assert.equal(frac.epochMs, utc.epochMs + 250);
  assert.equal(frac.fractionNanos, 250000000);

  for (const invalid of [
    null,
    "",
    "   ",
    "2026-03-15",
    "2026-03-15 12:00:00",
    "2026-03-15T12:00:00",
    "2026-02-30T12:00:00Z",
    "2026-03-15T25:00:00Z",
    "2026-03-15T12:00:00+24:00",
    "2026-03-15T12:00:00+02:60",
    "last Tuesday",
    "Mar 15, 2026",
  ]) {
    assert.deepEqual(
      parseSavedAt(invalid),
      { status: "undated", raw: invalid },
      `expected ${String(invalid)} to stay undated`,
    );
  }
});

test("orders differently-offset timestamps denoting the same instant and keeps every record reachable", () => {
  const state = checkTrustState({
    grants: [
      saved(
        grant({ scopeId: "skill:later", itemId: "skill:later" }),
        "Later",
        "2026-05-01T10:00:00Z",
      ),
      saved(
        grant({ scopeId: "skill:same-z", itemId: "skill:same-z" }),
        "Same Instant",
        "2026-03-15T12:00:00Z",
      ),
      saved(
        grant({ scopeId: "skill:same-plus", itemId: "skill:same-plus" }),
        "Same Instant",
        "2026-03-15T14:00:00+02:00",
      ),
      saved(
        grant({ scopeId: "skill:same-minus", itemId: "skill:same-minus" }),
        "Same Instant",
        "2026-03-15T07:00:00-05:00",
      ),
      saved(
        grant({ scopeId: "skill:earlier", itemId: "skill:earlier" }),
        "Earlier",
        "2026-01-10T08:00:00Z",
      ),
    ],
    organizations: [],
  });

  const expectedRows = listTrust(state);
  const oldest = buildTrustSavedDateReview(state, { mode: "oldest-first" });
  const newest = buildTrustSavedDateReview(state, { mode: "newest-first" });

  assert.equal(oldest.orderedEntries.length, expectedRows.length);
  assert.equal(newest.orderedEntries.length, expectedRows.length);
  assert.deepEqual(
    new Set(oldest.orderedEntries.map((entry) => entry.row.key)),
    new Set(expectedRows.map((row) => row.key)),
  );

  assert.equal(oldest.dated[0].row.scopeId, "skill:earlier");
  assert.equal(oldest.dated[4].row.scopeId, "skill:later");
  const oldestSame = oldest.dated.slice(1, 4).map((e) => e.row.scopeId);
  assert.deepEqual(
    new Set(oldestSame),
    new Set(["skill:same-z", "skill:same-plus", "skill:same-minus"]),
  );
  for (const entry of oldest.dated.slice(1, 4)) {
    assert.equal(entry.parsed.status, "dated");
    assert.equal(entry.parsed.epochMs, Date.parse("2026-03-15T12:00:00Z"));
  }

  assert.equal(newest.dated[0].row.scopeId, "skill:later");
  assert.equal(newest.dated[4].row.scopeId, "skill:earlier");
  // Same-instant records keep deterministic tie-break order in both directions
  assert.deepEqual(
    newest.dated.slice(1, 4).map((e) => e.row.key),
    oldest.dated.slice(1, 4).map((e) => e.row.key),
  );
});

test("separates marked organizations without a saved date and leaves unrecognized strings undated", () => {
  const state = checkTrustState({
    grants: [
      saved(
        grant({ scopeId: "skill:dated", itemId: "skill:dated" }),
        "Dated Skill",
        "2026-02-01T00:00:00Z",
      ),
      saved(
        grant({
          scope: "source",
          scopeId: "source:unparsed",
          itemId: undefined,
          approvedVersion: undefined,
          setting: "one-time-plus-updates",
          operations: ["search"],
        }),
        "Unparsed Source",
        "not-a-timestamp",
      ),
      saved(
        grant({
          scope: "provider",
          scopeId: "provider:no-tz",
          itemId: undefined,
          approvedVersion: undefined,
          setting: "never-ask",
          operations: ["search", "download"],
        }),
        "No TZ Provider",
        "2026-02-01 09:30:00",
      ),
    ],
    organizations: [
      { login: "acme-org", membership: "confirmed" },
      { login: "beta-org", membership: "unchecked" },
    ],
  });

  const model = buildTrustSavedDateReview(state, { mode: "oldest-first" });
  assert.equal(model.dated.length, 1);
  assert.equal(model.dated[0].row.scopeId, "skill:dated");
  assert.equal(model.undated.length, 2);
  assert.deepEqual(model.undated.map((e) => e.row.scopeId).sort(), [
    "provider:no-tz",
    "source:unparsed",
  ]);
  assert.equal(model.missingOrganizations.length, 2);
  assert.deepEqual(
    model.missingOrganizations.map((e) => e.row.scopeId),
    ["acme-org", "beta-org"],
  );
  for (const org of model.missingOrganizations) {
    assert.equal(org.dateStatus, "missing-organization");
    assert.equal(org.row.savedAt, null);
  }

  const view = renderTrustSavedDateReview(model);
  const html = JSON.stringify(view);
  assert.match(html, /By saved date/);
  assert.match(html, /Undated/);
  assert.match(html, /Organizations without a saved date/);
  assert.match(html, /unrecognized saved date/i);
  assert.match(html, /not-a-timestamp/);
  assert.match(html, /2026-02-01 09:30:00/);
  assert.match(html, /no saved date/i);
  assert.doesNotMatch(html, /trust-remove|removeTrust|value="agent"/i);
});

test("preserves key, group, exact scope and version when labels repeat", () => {
  const state = checkTrustState({
    grants: [
      saved(
        grant({
          scope: "skill",
          scopeId: "skill:shared",
          itemId: "skill:shared",
          approvedVersion: "1.0.0",
        }),
        "Shared Tool",
        "2026-04-01T00:00:00Z",
      ),
      saved(
        grant({
          scope: "skill",
          scopeId: "skill:shared",
          itemId: "skill:shared",
          approvedVersion: "2.0.0",
        }),
        "Shared Tool",
        "2026-04-01T00:00:00Z",
      ),
      saved(
        grant({
          scope: "belt",
          scopeId: "belt:shared",
          itemId: "belt:shared",
          approvedVersion: "1.0.0",
        }),
        "Shared Tool",
        "2026-04-01T00:00:00Z",
      ),
      saved(
        grant({
          scope: "provider",
          scopeId: "provider:shared",
          itemId: undefined,
          approvedVersion: undefined,
          setting: "never-ask",
          operations: ["search", "download"],
        }),
        "Shared Tool",
        "2026-04-01T00:00:00Z",
      ),
    ],
    organizations: [],
  });

  const model = buildTrustSavedDateReview(state, { mode: "oldest-first" });
  assert.equal(model.orderedEntries.length, 4);

  const keys = model.orderedEntries.map((e) => e.row.key);
  assert.equal(new Set(keys).size, 4);

  const byKey = new Map(model.orderedEntries.map((e) => [e.row.key, e]));
  for (const row of listTrust(state)) {
    const entry = byKey.get(row.key);
    assert.ok(entry, `missing row ${row.key}`);
    assert.equal(entry.row.key, row.key);
    assert.equal(entry.row.group, row.group);
    assert.equal(entry.row.scopeId, row.scopeId);
    assert.equal(entry.row.version, row.version);
    assert.equal(entry.row.label, "Shared Tool");
  }

  const scopes = new Set(model.orderedEntries.map((e) => e.scope));
  assert.deepEqual(scopes, new Set(["skill", "belt", "provider"]));

  const view = renderTrustSavedDateReview(model);
  const rendered = JSON.stringify(view);
  assert.match(rendered, /scope: skill \(skill:shared\)/);
  assert.match(rendered, /scope: belt \(belt:shared\)/);
  assert.match(rendered, /scope: provider \(provider:shared\)/);
  assert.match(rendered, /version: 1\.0\.0/);
  assert.match(rendered, /version: 2\.0\.0/);
  assert.match(rendered, /group: approval/);
  assert.match(rendered, /group: provider/);
});

test("screen supports chronological navigation, switching back to groups, and refresh removing selected record", async () => {
  const first = checkTrustState({
    grants: [
      saved(
        grant({ scopeId: "skill:one", itemId: "skill:one" }),
        "One",
        "2026-01-01T00:00:00Z",
      ),
      saved(
        grant({ scopeId: "skill:two", itemId: "skill:two" }),
        "Two",
        "2026-02-01T00:00:00Z",
      ),
    ],
    organizations: [{ login: "org-one", membership: "confirmed" }],
  });
  const rows = listTrust(first);
  const keyOne = rows.find((r) => r.scopeId === "skill:one").key;
  const keyTwo = rows.find((r) => r.scopeId === "skill:two").key;
  const keyOrg = rows.find((r) => r.scopeId === "org-one").key;

  const reader = memoryReader(first);
  const screen = createTrustSavedDateReviewScreen(reader);

  const initialHtml = await screen.page();
  assert.match(initialHtml, /Review approvals by saved date/);
  assert.match(initialHtml, /oldest-first/i);
  assert.match(initialHtml, /newest-first/i);
  assert.match(initialHtml, /groups/i);

  // Step through all 3 records in oldest-first order (dated -> org without saved date)
  const selectOne = await screen.actions[TRUST_REVIEW_SELECT_ACTION]({
    key: [keyOne],
  });
  assert.match(selectOne.main, /Selected record/);
  assert.match(selectOne.main, /skill:one/);

  const stepTwo = await screen.actions[TRUST_REVIEW_STEP_ACTION]({
    direction: ["next"],
  });
  assert.match(stepTwo.main, /skill:two/);

  const stepOrg = await screen.actions[TRUST_REVIEW_STEP_ACTION]({
    direction: ["next"],
  });
  assert.match(stepOrg.main, /org-one/);
  assert.match(stepOrg.main, /no saved date/i);

  // Cannot step past the last record
  const stepPastEnd = await screen.actions[TRUST_REVIEW_STEP_ACTION]({
    direction: ["next"],
  });
  assert.match(stepPastEnd.announcement ?? "", /end|last/i);
  assert.match(stepPastEnd.main, /org-one/);

  // Step back to skill:two
  const stepBack = await screen.actions[TRUST_REVIEW_STEP_ACTION]({
    direction: ["previous"],
  });
  assert.match(stepBack.main, /skill:two/);

  // Switch back to existing groups view
  const groupView = await screen.actions[TRUST_REVIEW_MODE_ACTION]({
    mode: ["groups"],
  });
  assert.match(groupView.main, /Saved approvals/);
  assert.match(groupView.main, /Trusted providers/);
  assert.match(groupView.main, /Trusted sources/);
  assert.match(groupView.main, /Marked organizations/);
  assert.match(groupView.main, /skill:two/);

  // Invalid mode change has no side effects
  const badMode = await screen.actions[TRUST_REVIEW_MODE_ACTION]({
    mode: ["invalid"],
  });
  assert.match(badMode.announcement ?? "", /choose/i);
  assert.match(badMode.main, /Saved approvals/);
  assert.match(badMode.main, /skill:two/);

  // Invalid select key has no side effects
  const badSelect = await screen.actions[TRUST_REVIEW_SELECT_ACTION]({
    key: ["missing-key"],
  });
  assert.match(badSelect.announcement ?? "", /no longer present|not found/i);
  assert.match(badSelect.main, /skill:two/);

  // Return to oldest-first and refresh after removing the selected record (skill:two)
  await screen.actions[TRUST_REVIEW_MODE_ACTION]({ mode: ["oldest-first"] });
  reader.set(
    checkTrustState({
      grants: [
        saved(
          grant({ scopeId: "skill:one", itemId: "skill:one" }),
          "One",
          "2026-01-01T00:00:00Z",
        ),
      ],
      organizations: [{ login: "org-one", membership: "confirmed" }],
    }),
  );
  const refreshed = await screen.actions[TRUST_REVIEW_REFRESH_ACTION]({});
  assert.match(refreshed.announcement ?? "", /no longer present/i);
  assert.doesNotMatch(refreshed.main, /skill:two/);
  assert.match(refreshed.main, /skill:one/);
  assert.match(refreshed.main, /org-one/);

  // Confirm keyOne and keyOrg are still selectable and keyTwo is gone
  const selectOrg = await screen.actions[TRUST_REVIEW_SELECT_ACTION]({
    key: [keyOrg],
  });
  assert.match(selectOrg.main, /org-one/);
  const selectRemoved = await screen.actions[TRUST_REVIEW_SELECT_ACTION]({
    key: [keyTwo],
  });
  assert.match(selectRemoved.announcement ?? "", /no longer present/i);

  const cancelled = await screen.actions[TRUST_REVIEW_CANCEL_ACTION]({});
  assert.match(cancelled.main, /No changes made/);
});

test("handles read failures and empty snapshots cleanly without side effects", async () => {
  const emptyScreen = createTrustSavedDateReviewScreen(
    memoryReader(emptyTrustState),
  );
  const emptyHtml = await emptyScreen.page();
  assert.match(emptyHtml, /No dated saved entries\./);
  assert.match(emptyHtml, /No marked organizations without a saved date\./);

  const failingReader = memoryReader(new Error("boom"));
  const failingScreen = createTrustSavedDateReviewScreen(failingReader);
  const failHtml = await failingScreen.page();
  assert.match(failHtml, /Current settings could not be read\./);

  assert.throws(() => createTrustSavedDateReviewScreen(null), TypeError);
});

test("actions keep showing the unreadable notice after refresh fails", async () => {
  const reader = memoryReader(
    checkTrustState({
      grants: [
        saved(
          grant({ scopeId: "skill:kept", itemId: "skill:kept" }),
          "Kept skill",
        ),
      ],
      organizations: [],
    }),
  );
  const screen = createTrustSavedDateReviewScreen(reader);
  assert.match(await screen.page(), /skill:kept/);

  reader.set(new Error("read failed"));
  const refreshed = await screen.actions[TRUST_REVIEW_REFRESH_ACTION]({});
  assert.match(
    refreshed.announcement ?? "",
    /Current settings could not be read/,
  );

  const changedMode = await screen.actions[TRUST_REVIEW_MODE_ACTION]({
    mode: ["newest-first"],
  });
  assert.match(
    changedMode.announcement ?? "",
    /Current settings could not be read/,
  );
  assert.match(changedMode.main, /Current settings could not be read/);
  assert.doesNotMatch(changedMode.main, /skill:kept/);
});

test("serves read-only view safely over startPicker without exposing write actions", async () => {
  const state = checkTrustState({
    grants: [
      saved(
        grant({
          scopeId: "skill:http",
          itemId: "skill:http",
          approvedVersion: "1.2.3",
        }),
        "HTTP\u0007Skill",
        "2026-07-01T12:00:00+02:00",
      ),
    ],
    organizations: [{ login: "http-org", membership: "unchecked" }],
  });

  const controller = new AbortController();
  const picker = await startPicker(
    createTrustSavedDateReviewScreen(memoryReader(state)),
    { sessionEnded: controller.signal },
  );
  try {
    const launch = await fetch(picker.url, { redirect: "manual" });
    assert.equal(launch.status, 303);
    const cookie = launch.headers.get("set-cookie").split(";")[0];
    const origin = new URL(picker.url).origin;

    const page = await fetch(`${origin}/`, { headers: { Cookie: cookie } });
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /HTTPSkill/);
    assert.doesNotMatch(html, /\u0007/);
    assert.doesNotMatch(html, /trust-remove/);

    const post = await fetch(`${origin}/action`, {
      method: "POST",
      headers: {
        Cookie: cookie,
        Origin: origin,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        action: TRUST_REVIEW_MODE_ACTION,
        mode: "groups",
      }),
    });
    assert.equal(post.status, 200);
    const update = await post.json();
    assert.match(update.main, /Saved approvals/);
    assert.match(update.main, /Marked organizations/);
  } finally {
    controller.abort();
    await picker.close();
  }
});
