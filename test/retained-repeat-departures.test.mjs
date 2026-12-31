import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { composeRetainedRepeatDepartures } from "../packages/picker/src/retained-repeat-departures.ts";

const retained = (id, name = id, kind = "skill") => ({
  id,
  kind,
  name,
  tokens: 120,
});
const sessionItem = (item, overrides = {}) => ({
  ...item,
  loaded: false,
  inContext: true,
  ...overrides,
});
const supported = { supported: true };

test("shows repeated skill stays across reloads and keeps same-name tools distinct", () => {
  const skill = retained("skill:helper", "helper");
  const tool = retained("tool:helper", "helper", "tool");
  const result = composeRetainedRepeatDepartures({
    observations: [
      { items: [skill, tool] },
      {
        items: [tool],
        snapshot: [sessionItem(skill, { loaded: true }), sessionItem(tool)],
      },
      { items: [skill, tool] },
      {
        items: [tool],
        snapshot: [sessionItem(skill, { loaded: true }), sessionItem(tool)],
      },
      { items: [skill, tool] },
    ],
    newSession: supported,
  });

  assert.deepEqual(
    result.history.map(({ item, beganAt, endedAt, departure }) => [
      item.id,
      beganAt,
      endedAt,
      departure,
    ]),
    [
      ["skill:helper", 0, 1, "reloaded"],
      ["tool:helper", 0, null, null],
      ["skill:helper", 2, 3, "reloaded"],
      ["skill:helper", 4, null, null],
    ],
  );
  const html = renderNodes(result.body);
  assert.match(html, /Retained history/);
  assert.match(
    html,
    /skill helper.*began at check 1.*ended at check 2 through reloaded/,
  );
  assert.match(
    html,
    /skill helper.*began at check 3.*ended at check 4 through reloaded/,
  );
  assert.match(html, /skill helper; this stay began at check 5/);
  assert.match(html, /tool helper; this stay began at check 1/);
  assert.match(
    result.announcement ?? "",
    /Currently retained: skill helper, tool helper/,
  );
  assert.equal(
    (result.announcement.match(/Currently retained:/g) ?? []).length,
    1,
  );
});

test("distinguishes unknown departure from verified release and confirmed session clearance", () => {
  const unknown = retained("skill:unknown", "unknown");
  const released = retained("skill:released", "released");
  const cleared = retained("skill:cleared", "cleared");
  const result = composeRetainedRepeatDepartures({
    observations: [
      { items: [unknown, released, cleared] },
      {
        items: [cleared],
        snapshot: [
          sessionItem(unknown),
          sessionItem(released, { inContext: false }),
        ],
      },
      { items: [], confirmedNewSession: true },
      { items: [] },
    ],
    newSession: supported,
  });

  assert.deepEqual(
    result.history.map(({ item, endedAt, departure }) => [
      item.id,
      endedAt,
      departure,
    ]),
    [
      ["skill:released", 1, "released"],
      ["skill:unknown", 1, "unknown"],
      ["skill:cleared", 2, "session-cleared"],
    ],
  );
  const html = renderNodes(result.body);
  assert.match(html, /departure unknown/);
  assert.match(html, /verified release/);
  assert.match(html, /confirmed new session/);

  const missingEvidence = composeRetainedRepeatDepartures({
    observations: [{ items: [unknown] }, { items: [] }],
    newSession: supported,
  });
  assert.equal(missingEvidence.history[0].departure, "unknown");
  assert.match(renderNodes(missingEvidence.body), /departure unknown/);
});

test("keeps failed restart current items and offer, with current-only text and announcement", () => {
  const old = retained("skill:old", "old");
  const current = retained("skill:current", "current");
  const result = composeRetainedRepeatDepartures({
    observations: [
      { items: [old] },
      { items: [current], snapshot: [sessionItem(old, { loaded: true })] },
    ],
    restart: "failed",
    newSession: supported,
  });

  assert.deepEqual(
    result.current.map(({ id }) => id),
    ["skill:current"],
  );
  const html = renderNodes(result.body);
  assert.match(html, /Restart failed/);
  assert.match(html, /skill current/);
  assert.match(html, /Start a new session/);
  assert.equal((html.match(/skill old/g) ?? []).length, 1);
  assert.match(result.announcement ?? "", /Currently retained: skill current/);
  assert.doesNotMatch(result.announcement ?? "", /skill old/);
});

test("keeps unsupported restart offer text without submitting a restart form", () => {
  const result = composeRetainedRepeatDepartures({
    observations: [{ items: [retained("skill:current", "current")] }],
    newSession: { supported: false, reason: "Unavailable here." },
  });
  assert.ok(result.retained);
  assert.match(renderNodes(result.body), /Unavailable here\./);
  assert.match(renderNodes(result.body), /Start a new session in your agent\./);
  assert.doesNotMatch(
    renderNodes(result.body),
    /<button[^>]*>Start a new session/,
  );
  assert.match(result.announcement ?? "", /Currently retained: skill current/);
});

test("qualifies same-kind, same-name items in history, current list, and announcement", () => {
  const left = retained("server-a/search", "search", "tool");
  const right = retained("server-b/search", "search", "tool");
  const result = composeRetainedRepeatDepartures({
    observations: [
      { items: [left, right] },
      {
        items: [right],
        snapshot: [sessionItem(left, { loaded: true }), sessionItem(right)],
      },
    ],
    newSession: supported,
  });
  const html = renderNodes(result.body);
  assert.match(html, /tool search \(server-a\/search\).*reloaded/);
  assert.match(
    html,
    /tool search \(server-b\/search\); this stay began at check 1/,
  );
  assert.match(result.announcement ?? "", /tool search \(server-b\/search\)/);
  assert.doesNotMatch(result.announcement ?? "", /tool search\./);
});
