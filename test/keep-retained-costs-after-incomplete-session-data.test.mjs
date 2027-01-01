import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { retainedAnnouncement } from "../packages/picker/src/retained-items.ts";
import {
  NEW_SESSION_ACTION,
  handleNewSessionResponse,
  respondToNewSessionForm,
} from "../packages/picker/src/retained-session-response.ts";

const form = { action: [NEW_SESSION_ACTION], confirm: ["yes"] };
const guide = { id: "a", kind: "skill", name: "Guide", tokens: 120 };
const lookup = { id: "b", kind: "tool", name: "Lookup", tokens: 310 };
const inContext = (item) => ({ ...item, loaded: false, inContext: true });
const previous = {
  sessionId: "before",
  items: [inContext(guide), inContext(lookup)],
};
const remaining = { ...guide, tokens: 45.5 };
const corrected = {
  sessionId: "after",
  items: [inContext(remaining), { ...inContext(lookup), loaded: true }],
};

function simulate(t, before, after) {
  return {
    readState: t.mock.fn(async () => ({
      snapshot: before,
      newSession: { supported: true },
    })),
    startNewSession: t.mock.fn(async () => ({
      status: "started",
      snapshot: after,
    })),
  };
}

function submitTwice(deps) {
  const first = handleNewSessionResponse(form, deps);
  assert.equal(handleNewSessionResponse(form, deps), first);
  return first;
}

function checkPrevious(result) {
  assert.equal(result.outcome, "not-transitioned");
  assert.equal(result.requestSent, true);
  assert.deepEqual(result.request, {
    action: NEW_SESSION_ACTION,
    previousSessionId: previous.sessionId,
    retained: [lookup, guide],
  });
  assert.deepEqual(result.snapshot, previous);
  assert.deepEqual(result.retained, [lookup, guide]);
  const html = renderNodes(result.view.body);
  assert.ok(html.includes(result.explanation));
  assert.match(html, /tool: Lookup.*about 310 tokens \(estimate\)/);
  assert.match(html, /skill: Guide.*about 120 tokens \(estimate\)/);
  assert.match(html, /estimated 430 tokens/);
  assert.match(html, /Start a new session/);
  assert.doesNotMatch(html, /Unverified|NaN|Infinity/);
  assert.equal(
    result.view.announcement,
    `${result.explanation} ${retainedAnnouncement([lookup, guide])}`,
  );
}

function checkCorrected(result) {
  assert.equal(result.outcome, "started");
  assert.equal(result.requestSent, true);
  assert.deepEqual(result.snapshot, corrected);
  assert.deepEqual(result.retained, [remaining]);
  const html = renderNodes(result.view.body);
  assert.match(html, /skill: Guide.*about 45\.5 tokens \(estimate\)/);
  assert.match(html, /estimated 45\.5 tokens/);
  assert.doesNotMatch(html, /Lookup|120 tokens|310 tokens|Unverified/);
  assert.match(result.view.announcement, /skill Guide/);
  assert.doesNotMatch(result.view.announcement, /Lookup|Unverified/);
}

const unverified = inContext({ ...guide, name: "Unverified", tokens: 900 });
for (const [problem, invalid] of [
  ["a duplicate item ID", { ...inContext(lookup), id: guide.id }],
  ["a negative size", { ...inContext(lookup), tokens: -1 }],
  ["a NaN size", { ...inContext(lookup), tokens: NaN }],
  [
    "an infinite size on a loaded item",
    { ...inContext(lookup), tokens: Infinity, loaded: true },
  ],
]) {
  test(`a read with ${problem} sends no request and allows a corrected retry`, async (t) => {
    const before = { ...previous, items: [unverified, invalid] };
    const deps = simulate(t, before, corrected);
    const result = await submitTwice(deps);
    assert.equal(deps.readState.mock.callCount(), 1);
    assert.equal(deps.startNewSession.mock.callCount(), 0);
    assert.equal(result.outcome, "unavailable");
    assert.equal(result.requestSent, false);
    assert.equal(result.request, null);
    assert.match(result.explanation, /unavailable/i);
    for (const field of ["snapshot", "view", "retained", "newSession"]) {
      assert.equal(Object.hasOwn(result, field), false, field);
    }

    before.items = previous.items;
    checkCorrected(await handleNewSessionResponse(form, deps));
    assert.equal(deps.readState.mock.callCount(), 2);
    assert.equal(deps.startNewSession.mock.callCount(), 1);
    assert.deepEqual(deps.startNewSession.mock.calls[0].arguments[0].retained, [
      lookup,
      guide,
    ]);
  });

  test(`a reported start with ${problem} keeps the last verified estimates until retry`, async (t) => {
    const after = { ...corrected, items: [unverified, invalid] };
    const deps = simulate(t, previous, after);
    const result = await submitTwice(deps);
    assert.equal(deps.readState.mock.callCount(), 1);
    assert.equal(deps.startNewSession.mock.callCount(), 1);
    assert.deepEqual(
      result.request,
      deps.startNewSession.mock.calls[0].arguments[0],
    );
    checkPrevious(result);
    assert.match(result.explanation, /could not verify.*remain/i);
    assert.match(result.explanation, /previous.*estimates/i);
    assert.doesNotMatch(
      result.explanation,
      /did not change|ID was missing|no unloaded items remain/i,
    );

    after.items = corrected.items;
    checkCorrected(await handleNewSessionResponse(form, deps));
    assert.equal(deps.readState.mock.callCount(), 2);
    assert.equal(deps.startNewSession.mock.callCount(), 2);
  });

  test(`synchronous validation still rejects ${problem}`, () => {
    assert.throws(
      () =>
        respondToNewSessionForm(form, {
          snapshot: { ...previous, items: [unverified, invalid] },
          newSession: { supported: true },
        }),
      RangeError,
    );
  });
}

for (const [sessionId, reason] of [
  [" ", /session ID was missing/i],
  [previous.sessionId, /session did not change/i],
]) {
  test(`session identity takes precedence when the ${reason.source}`, async (t) => {
    const deps = simulate(t, previous, {
      sessionId,
      items: [unverified, unverified],
    });
    const result = await handleNewSessionResponse(form, deps);
    assert.equal(deps.startNewSession.mock.callCount(), 1);
    checkPrevious(result);
    assert.match(result.explanation, reason);
  });
}
