import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { buildRetainedItemsByUnloadRoundView } from "../packages/picker/src/retained-items-by-unload-round.ts";
import { composeRetainedRestartReloadedIdentities } from "../packages/picker/src/retained-restart-reloaded-identities.ts";

const supported = { supported: true };
const time = "2026-01-01T00:00:00.000Z";

const skill = (id, name, tokens, overrides = {}) => ({
  id,
  kind: "skill",
  name,
  tokens,
  loaded: false,
  inContext: true,
  ...overrides,
});

const event = (type, round, id) => ({
  type,
  round,
  time,
  item: { kind: "skill", id },
  ...(type === "load" ? { cause: "user" } : {}),
});

const end = (round) => ({ type: "round-end", round, time });
const history = (sessionId, ...events) => ({
  sessionId,
  complete: true,
  events,
});

const roundView = (snapshot, log, newSession = supported) =>
  buildRetainedItemsByUnloadRoundView({
    snapshot,
    history: log,
    newSession,
  });

test("retained item followed across two restarts, a reload with a shared-name twin, a new unload round, a cancelled attempt, and final absence", () => {
  const trackedId = "skill:guide";
  const twinId = "skill:guide-alt";

  // Session 1: tracked item is loaded in round 1 and unloaded in round 2.
  const sessionOne = {
    sessionId: "session-one",
    items: [skill(trackedId, "guide", 120)],
  };
  const historyOne = history(
    "session-one",
    event("load", 1, trackedId),
    end(1),
    event("unload", 2, trackedId),
    end(2),
  );
  const viewOne = roundView(sessionOne, historyOne);
  assert.deepEqual(
    viewOne.rows.map((row) => [row.item.id, row.item.tokens, row.unloadRound]),
    [[trackedId, 120, 2]],
  );
  const htmlOne = renderNodes(viewOne.body);
  assert.match(htmlOne, /Unloaded in round 2\./);
  assert.match(htmlOne, /estimated 120 tokens/);
  assert.match(htmlOne, /Start a new session/);

  // First restart (session-one -> session-two):
  // trackedId is reloaded at a smaller size (80 vs 120) beside a different
  // retained item sharing the same display name ("guide", 150 tokens).
  const sessionTwoReturn = {
    sessionId: "session-two",
    items: [
      skill(trackedId, "guide", 80, { loaded: true }),
      skill(twinId, "guide", 150, { loaded: false, inContext: true }),
    ],
  };
  const firstRestart = composeRetainedRestartReloadedIdentities({
    previousSessionId: sessionOne.sessionId,
    previousItems: sessionOne.items,
    request: "requested",
    observation: sessionTwoReturn,
    newSession: supported,
  });
  assert.equal(firstRestart.clearance.state, "reconciled");
  assert.deepEqual(
    firstRestart.matches.map((match) => [
      match.id,
      match.previousTokens,
      match.activeTokens,
      match.difference,
    ]),
    [[trackedId, 120, 80, -40]],
  );
  assert.deepEqual(firstRestart.subtotal, {
    previousTokens: 120,
    activeTokens: 80,
    difference: -40,
  });
  assert.deepEqual(
    firstRestart.clearance.remaining.map((item) => [item.id, item.tokens]),
    [[twinId, 150]],
  );
  const firstRestartHtml = renderNodes(firstRestart.body);
  assert.match(firstRestartHtml, /Reloaded matching identities/);
  assert.match(
    firstRestartHtml,
    /skill guide \(skill:guide\): previous retained 120 tokens; active now 80 tokens; difference -40 tokens\./,
  );
  assert.doesNotMatch(firstRestartHtml, /skill:guide-alt/);
  assert.match(firstRestartHtml, /estimated 150 tokens/);
  assert.match(firstRestartHtml, /Start a new session/);

  // Session 1's round-2 label must never attach to session 2's snapshot.
  const viewTwoWithOldHistory = roundView(sessionTwoReturn, historyOne);
  assert.deepEqual(
    viewTwoWithOldHistory.rows.map((row) => [row.item.id, row.unloadRound]),
    [[twinId, null]],
  );
  const viewTwoOldHtml = renderNodes(viewTwoWithOldHistory.body);
  assert.match(viewTwoOldHtml, /Unload round unknown\./);
  assert.doesNotMatch(viewTwoOldHtml, /Unloaded in round 2\./);

  // Session 2: trackedId is active in round 1, then unloaded again in round 3
  // at its smaller size (80). The shared-name twin stays retained without an
  // unload event in session 2.
  const historyTwo = history(
    "session-two",
    event("load", 1, trackedId),
    end(1),
    end(2),
    event("unload", 3, trackedId),
    end(3),
  );
  const sessionTwoAfterUnload = {
    sessionId: "session-two",
    items: [
      skill(trackedId, "guide", 80, { loaded: false, inContext: true }),
      skill(twinId, "guide", 150, { loaded: false, inContext: true }),
    ],
  };
  const viewTwo = roundView(sessionTwoAfterUnload, historyTwo);
  assert.deepEqual(
    viewTwo.rows.map((row) => [row.item.id, row.item.tokens, row.unloadRound]),
    [
      [twinId, 150, null],
      [trackedId, 80, 3],
    ],
  );
  const htmlTwo = renderNodes(viewTwo.body);
  const linesTwo = htmlTwo.match(/<li>.*?<\/li>/g);
  assert.equal(linesTwo?.length, 2);
  assert.match(linesTwo[0], /skill: guide \(1 of 2\).*Unload round unknown\./);
  assert.match(linesTwo[1], /skill: guide \(2 of 2\).*Unloaded in round 3\./);
  assert.doesNotMatch(htmlTwo, /Unloaded in round 2\./);
  assert.match(htmlTwo, /estimated 230 tokens/);
  assert.match(htmlTwo, /Start a new session/);

  // Cancelled attempt between confirmations: even with a new observation
  // supplied, a declined request does not reconcile or clear retained items.
  const sessionThree = {
    sessionId: "session-three",
    items: [],
  };
  const cancelled = composeRetainedRestartReloadedIdentities({
    previousSessionId: sessionTwoAfterUnload.sessionId,
    previousItems: sessionTwoAfterUnload.items,
    request: "declined",
    observation: sessionThree,
    newSession: supported,
  });
  assert.equal(cancelled.clearance.state, "declined");
  assert.deepEqual(cancelled.matches, []);
  assert.equal(cancelled.subtotal, null);
  assert.deepEqual(
    cancelled.clearance.remaining.map((item) => [item.id, item.tokens]),
    [
      [twinId, 150],
      [trackedId, 80],
    ],
  );
  const cancelledHtml = renderNodes(cancelled.body);
  assert.match(cancelledHtml, /The new-session request was declined\./);
  assert.doesNotMatch(cancelledHtml, /Reloaded matching identities/);
  assert.doesNotMatch(cancelledHtml, /Confirmed absent/);
  assert.match(cancelledHtml, /estimated 230 tokens/);
  assert.match(cancelledHtml, /Start a new session/);

  // Round view on session 2 is unchanged after the cancelled attempt.
  const viewTwoAfterCancel = roundView(sessionTwoAfterUnload, historyTwo);
  assert.deepEqual(
    viewTwoAfterCancel.rows.map((row) => [row.item.id, row.unloadRound]),
    [
      [twinId, null],
      [trackedId, 3],
    ],
  );

  // Second restart (session-two -> session-three): trackedId is absent.
  const secondRestart = composeRetainedRestartReloadedIdentities({
    previousSessionId: sessionTwoAfterUnload.sessionId,
    previousItems: sessionTwoAfterUnload.items,
    request: "requested",
    observation: sessionThree,
    newSession: supported,
  });
  assert.equal(secondRestart.clearance.state, "reconciled");
  assert.deepEqual(secondRestart.matches, []);
  assert.deepEqual(secondRestart.subtotal, {
    previousTokens: 0,
    activeTokens: 0,
    difference: 0,
  });
  assert.deepEqual(secondRestart.clearance.remaining, []);
  assert.deepEqual(
    secondRestart.clearance.absent.map((item) => [item.id, item.tokens]),
    [
      [twinId, 150],
      [trackedId, 80],
    ],
  );
  const secondRestartHtml = renderNodes(secondRestart.body);
  assert.match(secondRestartHtml, /Confirmed absent: skill guide, skill guide/);
  assert.doesNotMatch(secondRestartHtml, /Reloaded matching identities/);
  assert.doesNotMatch(secondRestartHtml, /Start a new session/);

  // Round view on the empty session 3 snapshot renders nothing.
  const viewThree = roundView(sessionThree, historyTwo);
  assert.deepEqual(viewThree.rows, []);
  assert.deepEqual(viewThree.body, []);
  assert.equal(viewThree.announcement, null);
});

test("after second restart, remaining shared-name item keeps the restart offer and avoids earlier round labels", () => {
  const trackedId = "skill:guide";
  const twinId = "skill:guide-alt";

  const sessionTwoAfterUnload = {
    sessionId: "session-two",
    items: [
      skill(trackedId, "guide", 80, { loaded: false, inContext: true }),
      skill(twinId, "guide", 150, { loaded: false, inContext: true }),
    ],
  };
  const historyTwo = history(
    "session-two",
    event("load", 1, trackedId),
    end(1),
    event("unload", 3, trackedId),
    end(3),
  );
  const sessionThreeWithTwinOnly = {
    sessionId: "session-three",
    items: [skill(twinId, "guide", 150, { loaded: false, inContext: true })],
  };

  const secondRestart = composeRetainedRestartReloadedIdentities({
    previousSessionId: sessionTwoAfterUnload.sessionId,
    previousItems: sessionTwoAfterUnload.items,
    request: "requested",
    observation: sessionThreeWithTwinOnly,
    newSession: supported,
  });
  assert.equal(secondRestart.clearance.state, "reconciled");
  assert.deepEqual(secondRestart.matches, []);
  assert.deepEqual(
    secondRestart.clearance.absent.map((item) => [item.id, item.tokens]),
    [[trackedId, 80]],
  );
  assert.deepEqual(
    secondRestart.clearance.remaining.map((item) => [item.id, item.tokens]),
    [[twinId, 150]],
  );
  const restartHtml = renderNodes(secondRestart.body);
  assert.match(restartHtml, /Confirmed absent: skill guide\./);
  assert.match(restartHtml, /estimated 150 tokens/);
  assert.match(restartHtml, /Start a new session/);
  assert.doesNotMatch(restartHtml, /230 tokens/);
  assert.doesNotMatch(restartHtml, /Reloaded matching identities/);

  // History from session 2 must not attach round 3 to session 3's twin.
  const viewThreeWithOldHistory = roundView(
    sessionThreeWithTwinOnly,
    historyTwo,
  );
  assert.deepEqual(
    viewThreeWithOldHistory.rows.map((row) => [row.item.id, row.unloadRound]),
    [[twinId, null]],
  );
  const viewThreeHtml = renderNodes(viewThreeWithOldHistory.body);
  assert.match(viewThreeHtml, /Unload round unknown\./);
  assert.doesNotMatch(viewThreeHtml, /Unloaded in round 3\./);
  assert.match(viewThreeHtml, /estimated 150 tokens/);
  assert.match(viewThreeHtml, /Start a new session/);
});

test("reloaded size differences reference the immediately preceding session, not an earlier one", () => {
  const trackedId = "skill:guide";

  const sessionOne = {
    sessionId: "session-one",
    items: [skill(trackedId, "guide", 120)],
  };
  const sessionTwo = {
    sessionId: "session-two",
    items: [skill(trackedId, "guide", 80, { loaded: false, inContext: true })],
  };
  const sessionThree = {
    sessionId: "session-three",
    items: [skill(trackedId, "guide", 95, { loaded: true })],
  };

  const first = composeRetainedRestartReloadedIdentities({
    previousSessionId: sessionOne.sessionId,
    previousItems: sessionOne.items,
    request: "requested",
    observation: {
      sessionId: sessionTwo.sessionId,
      items: [skill(trackedId, "guide", 80, { loaded: true })],
    },
    newSession: supported,
  });
  const second = composeRetainedRestartReloadedIdentities({
    previousSessionId: sessionTwo.sessionId,
    previousItems: sessionTwo.items,
    request: "requested",
    observation: sessionThree,
    newSession: supported,
  });

  assert.deepEqual(first.subtotal, {
    previousTokens: 120,
    activeTokens: 80,
    difference: -40,
  });
  assert.deepEqual(second.subtotal, {
    previousTokens: 80,
    activeTokens: 95,
    difference: 15,
  });
  assert.match(
    renderNodes(second.body),
    /previous retained 80 tokens; active now 95 tokens; difference \+15 tokens\./,
  );
  assert.doesNotMatch(renderNodes(second.body), /previous retained 120 tokens/);
});
