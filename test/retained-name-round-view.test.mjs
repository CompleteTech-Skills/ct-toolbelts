import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  CLEAR_RETAINED_ITEMS_FILTER_ACTION,
  FILTER_RETAINED_ITEMS_ACTION,
} from "../packages/picker/src/retained-items-name-lookup.ts";
import {
  buildRetainedNameRoundView,
  createRetainedNameRoundView,
} from "../packages/picker/src/retained-name-round-view.ts";

const item = (id, kind, name, tokens, overrides = {}) => ({
  id,
  kind,
  name,
  tokens,
  loaded: false,
  inContext: true,
  ...(kind === "tool" ? { definitionInContext: true } : {}),
  ...overrides,
});

const time = "2026-01-01T00:00:00.000Z";
const ev = (type, round, { kind, id }) => ({
  type,
  round,
  time,
  item: { kind, id },
  ...(type === "load" ? { cause: "user" } : {}),
});
const end = (round) => ({ type: "round-end", round, time });
const history = (sessionId, events, complete = true) => ({
  sessionId,
  complete,
  events,
});

function extractRows(html) {
  return [...html.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((match) => match[1]);
}

test("shows the latest known departure for repeated unloads of one skill", () => {
  const sessionId = "sess-repeat";
  const skill = item("skill:alpha", "skill", "alpha", 120);
  const other = item("tool:beta", "tool", "beta", 80);
  const log = history(sessionId, [
    ev("load", 1, skill),
    ev("load", 1, other),
    ev("unload", 1, skill),
    ev("unload", 1, other),
    end(1),
    ev("load", 2, skill),
    ev("use", 2, skill),
    ev("unload", 2, skill),
    end(2),
    ev("load", 3, skill),
    ev("unload", 3, skill),
    end(3),
  ]);

  const built = buildRetainedNameRoundView({
    snapshot: { sessionId, items: [skill, other] },
    history: log,
    newSession: { supported: true },
    filter: { query: "alpha", kind: "skill" },
  });

  assert.deepEqual(accessibilityProblems(built.view), []);
  assert.equal(built.result.status, "matches");
  assert.equal(built.result.totalCount, 2);
  assert.equal(built.result.matchCount, 1);
  assert.equal(built.result.totalTokens, 200);
  assert.equal(built.historyComplete, true);
  assert.equal(built.sessionTriggered, false);
  assert.deepEqual(
    built.rows.map((r) => ({ id: r.item.id, unloadRound: r.unloadRound })),
    [{ id: "skill:alpha", unloadRound: 3 }],
  );

  const html = renderNodes(built.view.body);
  const rows = extractRows(html);
  assert.equal(rows.length, 1);
  assert.match(rows[0], /skill: alpha/);
  assert.match(rows[0], /Unloaded in round 3\./);
  assert.doesNotMatch(
    html + built.view.announcement,
    /skill:alpha|sess-repeat/,
  );

  // An open reload after the last unload makes the unload round unknown again.
  const reloadedLog = history(sessionId, [...log.events, ev("load", 4, skill)]);
  const reloaded = buildRetainedNameRoundView({
    snapshot: { sessionId, items: [skill, other] },
    history: reloadedLog,
    newSession: { supported: true },
    filter: { query: "alpha", kind: "skill" },
  });
  assert.deepEqual(accessibilityProblems(reloaded.view), []);
  assert.equal(reloaded.rows[0].unloadRound, null);
  assert.match(renderNodes(reloaded.view.body), /Unload round unknown\./);
});

test("matches namesakes in different rounds by identity without leaking internal ids", () => {
  const sessionId = "sess-namesakes";
  const toolA = item("tool:srv-a/search", "tool", "search", 150);
  const toolB = item("tool:srv-b/search", "tool", "search", 150);
  const skillS = item("skill:local/search", "skill", "search", 90);
  const items = [toolB, skillS, toolA];
  const log = history(sessionId, [
    ev("load", 1, toolA),
    ev("load", 1, toolB),
    ev("load", 1, skillS),
    ev("unload", 1, toolB),
    end(1),
    ev("unload", 2, skillS),
    end(2),
    ev("unload", 3, toolA),
  ]);

  const built = buildRetainedNameRoundView({
    snapshot: { sessionId, items },
    history: log,
    newSession: { supported: true },
    filter: { query: "search", kind: "all" },
  });

  assert.deepEqual(accessibilityProblems(built.view), []);
  assert.deepEqual(
    built.rows.map((r) => [r.item.kind, r.item.id, r.suffix, r.unloadRound]),
    [
      ["tool", "tool:srv-a/search", " (1 of 2)", 3],
      ["tool", "tool:srv-b/search", " (2 of 2)", 1],
      ["skill", "skill:local/search", "", 2],
    ],
  );
  const html = renderNodes(built.view.body);
  const rows = extractRows(html);
  assert.equal(rows.length, 3);
  assert.match(rows[0], /tool: search \(1 of 2\).*Unloaded in round 3\./);
  assert.match(rows[1], /tool: search \(2 of 2\).*Unloaded in round 1\./);
  assert.match(rows[2], /skill: search.*Unloaded in round 2\./);
  assert.doesNotMatch(
    html + built.view.announcement,
    /srv-a|srv-b|skill:local|sess-namesakes/,
  );

  // Filtering to just skills still reports the full retained total across all 3 items.
  const skillOnly = buildRetainedNameRoundView({
    snapshot: { sessionId, items },
    history: log,
    newSession: { supported: true },
    filter: { query: "search", kind: "skill" },
  });
  assert.equal(skillOnly.result.matchCount, 1);
  assert.equal(skillOnly.result.totalCount, 3);
  assert.equal(skillOnly.result.totalTokens, 390);
  assert.equal(skillOnly.rows[0].unloadRound, 2);
});

test("keeps new-session offer explicit about all retained items when filter shows just one", () => {
  const sessionId = "sess-offer";
  const items = [
    item("skill:one", "skill", "deploy", 200),
    item("tool:two", "tool", "inspect", 120),
    item("tool:three", "tool", "lint", 80),
  ];
  const log = history(sessionId, [
    ev("load", 1, items[0]),
    ev("unload", 1, items[0]),
    ev("load", 1, items[1]),
    ev("unload", 2, items[1]),
  ]);

  const filtered = buildRetainedNameRoundView({
    snapshot: { sessionId, items },
    history: log,
    newSession: { supported: true },
    filter: { query: "deploy", kind: "skill" },
  });
  assert.deepEqual(accessibilityProblems(filtered.view), []);
  assert.equal(filtered.result.matchCount, 1);
  assert.equal(filtered.result.totalCount, 3);
  const html = renderNodes(filtered.view.body);
  assert.match(html, /Start a new session/);
  assert.match(html, /clears all 3 retained items/i);
  assert.match(html, /including 2 items outside the current filter/i);
  assert.match(html, /400 tokens estimated/);

  // Manual fallback keeps the same explicit all-items scope note.
  const unavailable = buildRetainedNameRoundView({
    snapshot: { sessionId, items },
    history: log,
    newSession: { supported: false, reason: "Restart manually in your agent." },
    filter: { query: "deploy", kind: "skill" },
  });
  assert.deepEqual(accessibilityProblems(unavailable.view), []);
  const unavailableHtml = renderNodes(unavailable.view.body);
  assert.match(unavailableHtml, /Restart manually in your agent\./);
  assert.match(unavailableHtml, /clears all 3 retained items/i);
  assert.match(
    unavailableHtml,
    /including 2 items outside the current filter/i,
  );
  assert.doesNotMatch(unavailableHtml, /name="action" value="new-session"/);
});

test("shows clear unknown when event history is missing, incomplete, mismatched or broken", () => {
  const sessionId = "sess-current";
  const skill = item("skill:review", "skill", "review", 100);
  const complete = history(sessionId, [
    ev("load", 1, skill),
    ev("unload", 1, skill),
  ]);

  const badHistories = [
    null,
    history(sessionId, complete.events, false),
    history("sess-other", complete.events, true),
    history(sessionId, [ev("unload", 1, skill)], true),
    history(sessionId, [...complete.events, end(1), end(3)], true),
  ];

  for (const input of badHistories) {
    const built = buildRetainedNameRoundView({
      snapshot: { sessionId, items: [skill] },
      history: input,
      newSession: { supported: true },
    });
    assert.deepEqual(accessibilityProblems(built.view), []);
    assert.equal(built.rows[0].unloadRound, null);
    const html = renderNodes(built.view.body);
    assert.match(html, /Unload round unknown\./);
    assert.doesNotMatch(html, /Unloaded in round \d+\./);
    assert.match(html, /Start a new session/);
  }

  // Incomplete history explicitly reports the incomplete state.
  const incomplete = buildRetainedNameRoundView({
    snapshot: { sessionId, items: [skill] },
    history: history(sessionId, complete.events, false),
    newSession: { supported: true },
  });
  assert.equal(incomplete.historyComplete, false);
  assert.match(
    renderNodes(incomplete.view.body),
    /Unload round history is incomplete/i,
  );
});

test("handles a session change during lookup without carrying over old unload rounds", () => {
  const sessionA = "sess-a";
  const sessionB = "sess-b";
  const skillA = item("skill:review", "skill", "review", 100);
  const skillB = item("skill:review", "skill", "review", 100);
  const historyA = history(sessionA, [
    ev("load", 1, skillA),
    ev("unload", 1, skillA),
  ]);
  const historyB = history(sessionB, [
    ev("load", 1, skillB),
    end(1),
    ev("unload", 2, skillB),
  ]);

  const controller = createRetainedNameRoundView({
    snapshot: { sessionId: sessionA, items: [skillA] },
    history: historyA,
    newSession: { supported: true },
    initialFilter: { query: "review", kind: "skill" },
  });
  assert.equal(controller.state().rows[0].unloadRound, 1);

  // Switch session while omitting history: old session history must be cleared.
  const switchedNoHistory = controller.update({
    snapshot: { sessionId: sessionB, items: [skillB] },
  });
  assert.deepEqual(accessibilityProblems(switchedNoHistory.view), []);
  assert.equal(switchedNoHistory.sessionTriggered, false);
  assert.equal(switchedNoHistory.historyComplete, false);
  assert.equal(switchedNoHistory.rows[0].unloadRound, null);
  const switchedHtml = renderNodes(switchedNoHistory.view.body);
  assert.match(switchedHtml, /Session changed/i);
  assert.match(switchedHtml, /Unload round unknown\./);
  assert.doesNotMatch(switchedHtml, /Unloaded in round 1\./);

  // Providing foreign history for the old session still leaves rounds unknown.
  const switchedForeignHistory = controller.update({
    snapshot: { sessionId: sessionB, items: [skillB] },
    history: historyA,
  });
  assert.equal(switchedForeignHistory.historyComplete, false);
  assert.equal(switchedForeignHistory.rows[0].unloadRound, null);

  // Providing matching history for session B resolves session B's round.
  const switchedWithHistory = controller.update({
    snapshot: { sessionId: sessionB, items: [skillB] },
    history: historyB,
  });
  assert.equal(switchedWithHistory.historyComplete, true);
  assert.equal(switchedWithHistory.rows[0].unloadRound, 2);
  assert.match(
    renderNodes(switchedWithHistory.view.body),
    /Unloaded in round 2\./,
  );
});

test("uses inert callbacks and never starts sessions, mutates inputs, or changes score", () => {
  const sessionId = "sess-safe";
  const items = [
    item("skill:lint", "skill", "lint", 130),
    item("tool:format", "tool", "format", 70),
  ];
  const log = history(sessionId, [
    ev("load", 1, items[0]),
    ev("unload", 1, items[0]),
    ev("load", 1, items[1]),
    ev("unload", 2, items[1]),
  ]);
  const snapshotBefore = structuredClone({ sessionId, items });
  const logBefore = structuredClone(log);
  const observed = [];

  const controller = createRetainedNameRoundView({
    snapshot: { sessionId, items },
    history: log,
    newSession: { supported: true },
  });

  const filtered = controller.handle({
    action: [FILTER_RETAINED_ITEMS_ACTION],
    query: ["lint"],
    kind: ["skill"],
  });
  observed.push(filtered.sessionTriggered);
  assert.equal(filtered.result.totalCount, 2);
  assert.equal(filtered.result.totalTokens, 200);
  assert.equal(filtered.result.matchCount, 1);

  const refusedSession = controller.handle({
    action: ["new-session"],
    confirm: ["yes"],
  });
  observed.push(refusedSession.sessionTriggered);
  assert.deepEqual(observed, [false, false]);
  assert.equal(refusedSession.result.totalCount, 2);
  assert.equal(refusedSession.result.totalTokens, 200);
  assert.deepEqual(refusedSession.result.filter, {
    query: "lint",
    kind: "skill",
  });
  assert.match(
    renderNodes(refusedSession.view.body),
    /does not start a session/i,
  );

  const invalidKind = controller.handle({
    action: [FILTER_RETAINED_ITEMS_ACTION],
    query: ["format"],
    kind: ["belt"],
  });
  assert.equal(invalidKind.sessionTriggered, false);
  assert.deepEqual(invalidKind.result.filter, { query: "lint", kind: "skill" });
  assert.match(
    renderNodes(invalidKind.view.body),
    /Choose all, skill, or tool\./,
  );

  const cleared = controller.handle({
    action: [CLEAR_RETAINED_ITEMS_FILTER_ACTION],
  });
  assert.equal(cleared.sessionTriggered, false);
  assert.deepEqual(cleared.result.filter, { query: "", kind: "all" });
  assert.equal(cleared.result.matchCount, 2);
  assert.deepEqual({ sessionId, items }, snapshotBefore);
  assert.deepEqual(log, logBefore);
});

test("distinguishes empty retained state from no matches and keeps snapshot validation", () => {
  const empty = buildRetainedNameRoundView({
    snapshot: { sessionId: "sess-empty", items: [] },
    history: null,
    newSession: { supported: true },
    filter: { query: "anything", kind: "all" },
  });
  assert.deepEqual(accessibilityProblems(empty.view), []);
  assert.equal(empty.result.status, "empty");
  assert.deepEqual(empty.rows, []);
  const emptyHtml = renderNodes(empty.view.body);
  assert.match(emptyHtml, /No unloaded items remain in context\./);
  assert.doesNotMatch(emptyHtml, /Start a new session/);

  const noMatch = buildRetainedNameRoundView({
    snapshot: {
      sessionId: "sess-nomatch",
      items: [item("skill:one", "skill", "alpha", 60)],
    },
    history: null,
    newSession: { supported: true },
    filter: { query: "zzz", kind: "tool" },
  });
  assert.deepEqual(accessibilityProblems(noMatch.view), []);
  assert.equal(noMatch.result.status, "no-matches");
  assert.deepEqual(noMatch.rows, []);
  const noMatchHtml = renderNodes(noMatch.view.body);
  assert.match(noMatchHtml, /No retained items match/);
  assert.match(noMatchHtml, /Start a new session/);
  assert.match(noMatchHtml, /clears all retained items \(1 item/i);

  const dup = item("same-id", "skill", "alpha", 10);
  assert.throws(
    () =>
      buildRetainedNameRoundView({
        snapshot: { sessionId: "sess-err", items: [dup, dup] },
        history: null,
        newSession: { supported: true },
      }),
    /Repeated item id/,
  );
  assert.throws(
    () =>
      buildRetainedNameRoundView({
        snapshot: {
          sessionId: "sess-err",
          items: [item("neg", "tool", "alpha", -1)],
        },
        history: null,
        newSession: { supported: true },
      }),
    /Item tokens/,
  );
});
