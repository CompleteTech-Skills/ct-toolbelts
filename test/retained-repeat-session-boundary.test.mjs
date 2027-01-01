import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { composeRetainedRepeatDepartures } from "../packages/picker/src/retained-repeat-departures.ts";
import { reconcileRetainedSessionClearance } from "../packages/picker/src/retained-session-clearance.ts";

const retained = (id, name, tokens) => ({
  id,
  kind: "skill",
  name,
  tokens,
});
const sessionItem = (item, overrides = {}) => ({
  ...item,
  loaded: false,
  inContext: true,
  ...overrides,
});
const supported = { supported: true };

test("repeat departures and session clearance agree at the new-session boundary", () => {
  const returning = retained("skill:returning", "returning", 120);
  const staying = retained("skill:staying", "staying", 60);
  const returningAgain = { ...returning, tokens: 240 };
  const timeline = [
    { items: [returning, staying] },
    {
      items: [staying],
      snapshot: [
        sessionItem(returning, { loaded: true }),
        sessionItem(staying),
      ],
    },
    { items: [returningAgain, staying] },
    { items: [], confirmedNewSession: true },
  ];

  const history = composeRetainedRepeatDepartures({
    observations: timeline,
    newSession: supported,
  });
  assert.deepEqual(
    history.history.map(({ item, beganAt, endedAt, departure }) => [
      item.id,
      item.tokens,
      beganAt,
      endedAt,
      departure,
    ]),
    [
      ["skill:returning", 120, 0, 1, "reloaded"],
      ["skill:staying", 60, 0, 3, "session-cleared"],
      ["skill:returning", 240, 2, 3, "session-cleared"],
    ],
  );
  assert.deepEqual(history.current, []);
  const historyHtml = renderNodes(history.body);
  assert.match(
    historyHtml,
    /returning.*began at check 1.*ended at check 2 through reloaded/,
  );
  assert.match(
    historyHtml,
    /returning.*began at check 3.*ended at check 4 through confirmed new session/,
  );
  assert.match(
    historyHtml,
    /staying.*began at check 1.*ended at check 4 through confirmed new session/,
  );
  assert.doesNotMatch(historyHtml, /Still in the conversation/);
  assert.doesNotMatch(historyHtml, /Start a new session/);
  assert.equal(history.announcement, null);

  const previousItems = [sessionItem(returningAgain), sessionItem(staying)];
  const declined = reconcileRetainedSessionClearance({
    previousSessionId: "session-1",
    previousItems,
    request: "declined",
    observation: null,
    newSession: supported,
  });
  assert.equal(declined.state, "declined");
  assert.deepEqual(
    declined.remaining.map(({ id }) => id),
    ["skill:returning", "skill:staying"],
  );
  assert.match(renderNodes(declined.body), /Start a new session/);
  assert.equal(
    declined.announcement,
    "The new-session request was declined. Still in the conversation: skill returning, skill staying. These unloaded items still use context and count in the load score.",
  );

  const unobserved = reconcileRetainedSessionClearance({
    previousSessionId: "session-1",
    previousItems,
    request: "requested",
    observation: null,
    newSession: supported,
  });
  assert.equal(unobserved.state, "unavailable");
  assert.deepEqual(
    unobserved.remaining.map(({ id }) => id),
    ["skill:returning", "skill:staying"],
  );
  assert.match(renderNodes(unobserved.body), /Start a new session/);
  assert.equal(
    unobserved.announcement,
    "Session status is unavailable; retained items may still be in context. Still in the conversation: skill returning, skill staying. These unloaded items still use context and count in the load score.",
  );

  const observed = reconcileRetainedSessionClearance({
    previousSessionId: "session-1",
    previousItems,
    request: "requested",
    observation: { sessionId: "session-2", items: [] },
    newSession: supported,
  });
  assert.equal(observed.state, "reconciled");
  assert.deepEqual(
    observed.absent.map(({ id }) => id),
    ["skill:returning", "skill:staying"],
  );
  assert.deepEqual(observed.remaining, []);
  assert.deepEqual(observed.active, []);
  const observedHtml = renderNodes(observed.body);
  assert.match(
    observedHtml,
    /Confirmed absent: skill returning, skill staying/,
  );
  assert.doesNotMatch(observedHtml, /Start a new session/);
  assert.doesNotMatch(observedHtml, /Still in the conversation/);
  assert.equal(
    observed.announcement,
    "Confirmed absent: skill returning, skill staying. ",
  );
});
