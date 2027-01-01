import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  findRetained,
  retainedAnnouncement,
  retainedSection,
} from "../packages/picker/src/retained-items.ts";
import { composeRetainedRestartReloadedIdentities } from "../packages/picker/src/retained-restart-reloaded-identities.ts";
import { composeRetainedSearchView } from "../packages/picker/src/retained-search-badges.ts";

function sessionItem(id, name, tokens, overrides = {}) {
  return {
    id,
    kind: "skill",
    name,
    tokens,
    loaded: false,
    inContext: true,
    ...overrides,
  };
}

function searchRow(id, name, kind = "skill") {
  return {
    id,
    kind,
    name,
    provider: "example",
    sources: ["skills.sh"],
    trust: "Trust not known",
    scores: [],
  };
}

function countOccurrences(text, needle) {
  return text.split(needle).length - 1;
}

const SHARED_NAME = "shared-helper";
const OLD_A_ID = "skill:shared-a";
const OLD_B_ID = "skill:shared-b";
const NEW_C_ID = "skill:shared-c";

const BEFORE_ITEMS = [
  sessionItem(OLD_A_ID, SHARED_NAME, 120),
  sessionItem(OLD_B_ID, SHARED_NAME, 80),
];

const SEARCH_ROWS = [
  searchRow("row-a", SHARED_NAME),
  searchRow("row-b", SHARED_NAME),
  searchRow("row-c", SHARED_NAME),
];

const RESULT_TO_USAGE_IDS = new Map([
  ["row-a", OLD_A_ID],
  ["row-b", OLD_B_ID],
  ["row-c", NEW_C_ID],
]);

const SEARCH_STATE = {
  state: "results",
  text: SHARED_NAME,
  rows: SEARCH_ROWS,
  skipped: [],
};

test("before snapshot matches both same-name staying items across ordinary section and search badges", () => {
  const staying = findRetained(BEFORE_ITEMS);
  assert.deepEqual(
    staying.map(({ id, tokens }) => ({ id, tokens })),
    [
      { id: OLD_A_ID, tokens: 120 },
      { id: OLD_B_ID, tokens: 80 },
    ],
  );

  const section = retainedSection(staying, { supported: true });
  assert.notEqual(section, null);
  const sectionHtml = renderNodes([section]);
  assert.match(sectionHtml, /Still in the conversation/);
  assert.match(sectionHtml, /estimated 200 tokens/);
  assert.match(sectionHtml, /shared-helper \(1 of 2\)/);
  assert.match(sectionHtml, /shared-helper \(2 of 2\)/);
  assert.match(sectionHtml, /about 120 tokens \(estimate\)/);
  assert.match(sectionHtml, /about 80 tokens \(estimate\)/);
  assert.equal(countOccurrences(sectionHtml, 'value="new-session"'), 1);

  const badgeView = composeRetainedSearchView({
    searchState: SEARCH_STATE,
    retainedSnapshot: { staying },
    resultToUsageIds: RESULT_TO_USAGE_IDS,
    newSession: { supported: true },
  });
  assert.deepEqual(
    badgeView.matched.map(({ index, resultId, usageId, item }) => ({
      index,
      resultId,
      usageId,
      tokens: item.tokens,
    })),
    [
      { index: 0, resultId: "row-a", usageId: OLD_A_ID, tokens: 120 },
      { index: 1, resultId: "row-b", usageId: OLD_B_ID, tokens: 80 },
    ],
  );
  assert.deepEqual(
    badgeView.retainedItems.map(({ id }) => id),
    [OLD_A_ID, OLD_B_ID],
  );
  const badgeHtml = renderNodes(badgeView.view.body);
  assert.match(badgeHtml, /id="result-retained-0"[^>]*>.*120 tokens estimate/);
  assert.match(badgeHtml, /id="result-retained-1"[^>]*>.*80 tokens estimate/);
  assert.doesNotMatch(badgeHtml, /id="result-retained-2"/);
  assert.equal(countOccurrences(badgeHtml, 'value="new-session"'), 1);
  assert.equal(
    badgeView.view.announcement,
    `3 results, 0 skipped sources. ${retainedAnnouncement(staying)}`,
  );
});

test("confirmed fresh session separates reloaded identity, absent identity, and new same-name retained ID", () => {
  const previousItems = BEFORE_ITEMS.map((item) => ({ ...item }));
  const observedItems = [
    sessionItem(OLD_A_ID, SHARED_NAME, 180, { loaded: true }),
    sessionItem(NEW_C_ID, SHARED_NAME, 45, { loaded: false, inContext: true }),
  ];
  const beforeJson = JSON.stringify({ previousItems, observedItems });

  const restarted = composeRetainedRestartReloadedIdentities({
    previousSessionId: "session-before",
    previousItems,
    request: "requested",
    observation: {
      sessionId: "session-after",
      items: observedItems,
    },
    newSession: { supported: true },
  });

  // Snapshot inputs are read-only and never mutated.
  assert.equal(JSON.stringify({ previousItems, observedItems }), beforeJson);

  assert.equal(restarted.clearance.state, "reconciled");
  assert.deepEqual(
    restarted.matches.map(
      ({ id, name, previousTokens, activeTokens, difference }) => ({
        id,
        name,
        previousTokens,
        activeTokens,
        difference,
      }),
    ),
    [
      {
        id: OLD_A_ID,
        name: SHARED_NAME,
        previousTokens: 120,
        activeTokens: 180,
        difference: 60,
      },
    ],
  );
  assert.deepEqual(restarted.subtotal, {
    previousTokens: 120,
    activeTokens: 180,
    difference: 60,
  });
  assert.deepEqual(
    restarted.clearance.active.map(({ id, tokens }) => ({ id, tokens })),
    [{ id: OLD_A_ID, tokens: 120 }],
  );
  assert.deepEqual(
    restarted.clearance.activeObserved.map(({ id, tokens }) => ({
      id,
      tokens,
    })),
    [{ id: OLD_A_ID, tokens: 180 }],
  );
  assert.deepEqual(
    restarted.clearance.absent.map(({ id, tokens }) => ({ id, tokens })),
    [{ id: OLD_B_ID, tokens: 80 }],
  );
  assert.deepEqual(
    restarted.clearance.remaining.map(({ id, tokens }) => ({ id, tokens })),
    [{ id: NEW_C_ID, tokens: 45 }],
  );

  const restartHtml = renderNodes(restarted.body);
  assert.match(restartHtml, /Active again: skill shared-helper\./);
  assert.match(restartHtml, /Confirmed absent: skill shared-helper\./);
  assert.match(restartHtml, /Reloaded matching identities/);
  assert.match(
    restartHtml,
    /skill:shared-a.*previous retained 120 tokens; active now 180 tokens; difference \+60 tokens/,
  );
  assert.match(
    restartHtml,
    /Subtotal for reloaded matches: previous retained 120 tokens; active now 180 tokens; difference \+60 tokens/,
  );
  assert.match(restartHtml, /estimated 45 tokens/);
  assert.equal(countOccurrences(restartHtml, 'value="new-session"'), 1);

  // Ordinary retained section tracks only the remaining retained ID.
  const remainingSection = retainedSection(restarted.clearance.remaining, {
    supported: true,
  });
  assert.notEqual(remainingSection, null);
  const remainingHtml = renderNodes([remainingSection]);
  assert.match(remainingHtml, /estimated 45 tokens/);
  assert.doesNotMatch(remainingHtml, /\(1 of 2\)/);
  assert.doesNotMatch(remainingHtml, /about 120 tokens/);
  assert.doesNotMatch(remainingHtml, /about 80 tokens/);
  assert.equal(countOccurrences(remainingHtml, 'value="new-session"'), 1);

  // Retained search badges mark only the new same-name retained ID, never the
  // reloaded old ID or the absent old ID.
  const afterBadges = composeRetainedSearchView({
    searchState: SEARCH_STATE,
    retainedSnapshot: { staying: restarted.clearance.remaining },
    resultToUsageIds: RESULT_TO_USAGE_IDS,
    newSession: { supported: true },
  });
  assert.deepEqual(
    afterBadges.matched.map(({ index, resultId, usageId, item }) => ({
      index,
      resultId,
      usageId,
      tokens: item.tokens,
    })),
    [{ index: 2, resultId: "row-c", usageId: NEW_C_ID, tokens: 45 }],
  );
  const afterBadgeHtml = renderNodes(afterBadges.view.body);
  assert.doesNotMatch(afterBadgeHtml, /id="result-retained-0"/);
  assert.doesNotMatch(afterBadgeHtml, /id="result-retained-1"/);
  assert.match(
    afterBadgeHtml,
    /id="result-retained-2"[^>]*>.*45 tokens estimate/,
  );
  assert.equal(countOccurrences(afterBadgeHtml, 'value="new-session"'), 1);
  assert.match(
    afterBadges.view.announcement ?? "",
    /Still in the conversation: skill shared-helper\./,
  );
});

test("when no retained text remains after a fresh session, badges and ordinary section clear while active reload keeps offer", () => {
  const restarted = composeRetainedRestartReloadedIdentities({
    previousSessionId: "session-before",
    previousItems: BEFORE_ITEMS,
    request: "requested",
    observation: {
      sessionId: "session-after",
      items: [
        sessionItem(OLD_A_ID, SHARED_NAME, 150, { loaded: true }),
        sessionItem(NEW_C_ID, SHARED_NAME, 45, { loaded: true }),
      ],
    },
    newSession: { supported: true },
  });

  assert.equal(restarted.clearance.state, "reconciled");
  assert.deepEqual(restarted.clearance.remaining, []);
  assert.deepEqual(restarted.subtotal, {
    previousTokens: 120,
    activeTokens: 150,
    difference: 30,
  });
  assert.deepEqual(
    restarted.clearance.absent.map(({ id }) => id),
    [OLD_B_ID],
  );

  // Ordinary retained section disappears with no remaining retained text.
  assert.equal(
    retainedSection(restarted.clearance.remaining, { supported: true }),
    null,
  );

  // Retained search view drops all badges and the new-session offer.
  const badges = composeRetainedSearchView({
    searchState: SEARCH_STATE,
    retainedSnapshot: { staying: restarted.clearance.remaining },
    resultToUsageIds: RESULT_TO_USAGE_IDS,
    newSession: { supported: true },
  });
  assert.deepEqual(badges.matched, []);
  assert.deepEqual(badges.retainedItems, []);
  const badgeHtml = renderNodes(badges.view.body);
  assert.doesNotMatch(badgeHtml, /result-retained-/);
  assert.equal(countOccurrences(badgeHtml, 'value="new-session"'), 0);
  assert.doesNotMatch(badgeHtml, /Still in the conversation/);

  // Restart reconciliation still offers a new session because OLD_A_ID is active again.
  const restartHtml = renderNodes(restarted.body);
  assert.match(restartHtml, /Items still in the conversation/);
  assert.match(restartHtml, /active again and still use context/);
  assert.equal(countOccurrences(restartHtml, 'value="new-session"'), 1);
});

test("unchanged and unavailable observations never present pending restart as confirmed clearance", () => {
  const cases = [
    {
      label: "stale",
      observation: {
        sessionId: "session-before",
        items: [sessionItem(OLD_A_ID, SHARED_NAME, 180, { loaded: true })],
      },
      expectedState: "stale",
      expectedNotice: /clearance is not confirmed/,
    },
    {
      label: "unavailable",
      observation: null,
      expectedState: "unavailable",
      expectedNotice: /Session status is unavailable/,
    },
  ];

  for (const scenario of cases) {
    const restarted = composeRetainedRestartReloadedIdentities({
      previousSessionId: "session-before",
      previousItems: BEFORE_ITEMS,
      request: "requested",
      observation: scenario.observation,
      newSession: { supported: true },
    });

    assert.equal(restarted.clearance.state, scenario.expectedState);
    assert.deepEqual(restarted.matches, []);
    assert.equal(restarted.subtotal, null);
    assert.deepEqual(restarted.clearance.absent, []);
    assert.deepEqual(restarted.clearance.active, []);
    assert.deepEqual(
      restarted.clearance.remaining.map(({ id, tokens }) => ({ id, tokens })),
      [
        { id: OLD_A_ID, tokens: 120 },
        { id: OLD_B_ID, tokens: 80 },
      ],
    );

    const restartHtml = renderNodes(restarted.body);
    assert.match(restartHtml, scenario.expectedNotice);
    assert.doesNotMatch(restartHtml, /Confirmed absent/);
    assert.doesNotMatch(restartHtml, /Reloaded matching identities/);
    assert.match(restartHtml, /estimated 200 tokens/);
    assert.equal(countOccurrences(restartHtml, 'value="new-session"'), 1);

    // Search badges stay aligned with both original staying identities.
    const badges = composeRetainedSearchView({
      searchState: SEARCH_STATE,
      retainedSnapshot: { staying: restarted.clearance.remaining },
      resultToUsageIds: RESULT_TO_USAGE_IDS,
      newSession: { supported: true },
    });
    assert.deepEqual(
      badges.matched.map(({ usageId }) => usageId),
      [OLD_A_ID, OLD_B_ID],
    );
    const badgeHtml = renderNodes(badges.view.body);
    assert.match(badgeHtml, /id="result-retained-0"/);
    assert.match(badgeHtml, /id="result-retained-1"/);
    assert.doesNotMatch(badgeHtml, /id="result-retained-2"/);
    assert.equal(countOccurrences(badgeHtml, 'value="new-session"'), 1);
  }
});

test("unsupported new-session hosts show manual guidance instead of a restart button", () => {
  const unsupported = {
    supported: false,
    reason: "This agent cannot start a new session from the picker.",
  };

  const restarted = composeRetainedRestartReloadedIdentities({
    previousSessionId: "session-before",
    previousItems: BEFORE_ITEMS,
    request: "requested",
    observation: {
      sessionId: "session-after",
      items: [
        sessionItem(OLD_A_ID, SHARED_NAME, 180, { loaded: true }),
        sessionItem(NEW_C_ID, SHARED_NAME, 45, {
          loaded: false,
          inContext: true,
        }),
      ],
    },
    newSession: unsupported,
  });

  const ordinary = retainedSection(restarted.clearance.remaining, unsupported);
  const badges = composeRetainedSearchView({
    searchState: SEARCH_STATE,
    retainedSnapshot: { staying: restarted.clearance.remaining },
    resultToUsageIds: RESULT_TO_USAGE_IDS,
    newSession: unsupported,
  });

  for (const nodes of [restarted.body, [ordinary], badges.view.body]) {
    const html = renderNodes(nodes);
    assert.equal(countOccurrences(html, 'value="new-session"'), 0);
    assert.match(
      html,
      /This agent cannot start a new session from the picker\./,
    );
    assert.match(html, /Start a new session in your agent\./);
  }
});
