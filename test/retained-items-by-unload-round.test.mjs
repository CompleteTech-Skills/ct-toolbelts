import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  findRetained,
  retainedSection,
} from "../packages/picker/src/retained-items.ts";
import { buildRetainedItemsByUnloadRoundView } from "../packages/picker/src/retained-items-by-unload-round.ts";

const skill = {
  kind: "skill",
  id: "skill:review",
  name: "review",
  tokens: 80,
  loaded: false,
  inContext: true,
};
const tool = {
  ...skill,
  kind: "tool",
  id: "tool:a/review",
  tokens: 100,
  definitionInContext: true,
};
const supported = { supported: true };
const sessionId = "current-session";

// The clock may tie even across rounds. Append order determines the last load.
const time = "2026-01-01T00:00:00.000Z";
const event = (type, round, { kind, id }) => ({
  type,
  round,
  time,
  item: { kind, id },
  ...(type === "load" ? { cause: "user" } : {}),
});
const end = (round) => ({ type: "round-end", round, time });
const history = (...events) => ({ sessionId, complete: true, events });

function view(items, history, newSession = supported) {
  return buildRetainedItemsByUnloadRoundView({
    snapshot: { sessionId, items },
    history,
    newSession,
  });
}

test("joins by kind and ID in retained order, even for identical labels and estimates", () => {
  const other = { ...tool, id: "tool:b/review" };
  const items = [other, skill, tool];
  const log = history(
    event("load", 1, other),
    event("load", 1, tool),
    event("load", 1, skill),
    event("unload", 1, other),
    end(1),
    event("unload", 2, skill),
    end(2),
    event("unload", 3, tool),
    event("load", 3, { ...skill, kind: "belt" }),
    event("load", 3, { ...other, kind: "skill" }),
  );
  const before = structuredClone({ items, log });
  const result = view(items, log);
  assert.deepEqual({ items, log }, before);
  assert.deepEqual(
    result.rows.map((row) => row.item),
    findRetained(items),
  );
  assert.deepEqual(
    result.rows.map((row) => row.unloadRound),
    [3, 1, 2],
  );
  const html = renderNodes(result.body);
  const lines = html.match(/<li>.*?<\/li>/g);
  assert.equal(lines.length, 3);
  assert.match(lines[0], /tool: review \(1 of 2\).*Unloaded in round 3/);
  assert.match(lines[1], /tool: review \(2 of 2\).*Unloaded in round 1/);
  assert.match(lines[2], /skill: review.*Unloaded in round 2/);
  assert.doesNotMatch(
    html + result.announcement,
    /tool:[ab]|skill:review|current-session|2026-01-01/,
  );
  const original = renderNodes([
    retainedSection(findRetained(items), supported),
  ]);
  assert.equal(
    html.replaceAll(/<p>Unloaded in round \d+\.<\/p>/g, ""),
    original,
  );
});

test("a newer load invalidates an earlier unload until the next removal, even within one round", () => {
  const log = history(
    event("load", 1, skill),
    event("use", 1, skill),
    event("unload", 1, skill),
    end(1),
  );
  const first = view([skill], log);
  assert.equal(first.rows[0].unloadRound, 1);
  log.events.push({ ...event("load", 2, skill), cause: "automatic" });
  const stale = view([skill], log);
  assert.deepEqual(stale.rows, [
    { item: findRetained([skill])[0], unloadRound: null },
  ]);
  assert.match(renderNodes(stale.body), /Unload round unknown/);
  log.events.push(event("unload", 2, skill));
  assert.equal(view([skill], log).rows[0].unloadRound, 2);
  log.events.push(event("load", 2, skill));
  assert.equal(view([skill], log).rows[0].unloadRound, null);
  assert.equal(first.rows[0].unloadRound, 1);
});

test("missing, partial, discontinuous or foreign history leaves the mark and fallback intact", () => {
  const log = history(event("load", 1, skill), event("unload", 1, skill));
  const unsupported = { supported: false, reason: "Manual restart only." };
  for (const input of [
    null,
    history(),
    { ...log, complete: false },
    { ...log, complete: "false" },
    { ...log, sessionId: "previous-session" },
    history(event("unload", 1, skill)),
    history(...log.events, end(1), end(3)),
    history(...log.events, event("load", 0, skill)),
  ]) {
    const result = view([skill], input, unsupported);
    assert.deepEqual(result.rows, [
      { item: findRetained([skill])[0], unloadRound: null },
    ]);
    const html = renderNodes(result.body);
    assert.match(html, /Unloaded, still in context/);
    assert.match(html, /Unload round unknown/);
    assert.match(html, /Manual restart only\./);
    assert.match(html, /Start a new session in your agent\./);
    assert.doesNotMatch(html, /<form|<button|Unloaded in round/);
  }
});

test("an item without a matching unload stays unknown beside a known item", () => {
  const wrongKind = { ...skill, kind: "tool" };
  const result = view(
    [skill, tool],
    history(
      event("load", 1, wrongKind),
      event("unload", 1, wrongKind),
      event("load", 1, tool),
      event("unload", 1, tool),
    ),
  );
  assert.deepEqual(
    result.rows.map((row) => row.unloadRound),
    [1, null],
  );
});

test("events cannot add absent, loaded, cleared or unseen items to the snapshot", () => {
  const log = history(
    event("load", 1, skill),
    event("unload", 1, skill),
    event("load", 1, tool),
    event("unload", 1, tool),
  );
  const unseen = { ...tool, definitionInContext: false };
  assert.deepEqual(
    view([skill, unseen], log).rows.map((row) => row.item),
    findRetained([skill]),
  );
  for (const items of [
    [],
    [{ ...skill, loaded: true }, unseen],
    [
      { ...skill, inContext: false },
      { ...tool, inContext: false },
    ],
  ]) {
    const result = view(items, log);
    assert.deepEqual(result.rows, []);
    assert.deepEqual(result.body, []);
    assert.equal(result.announcement, null);
  }
});

test("snapshot validation still applies without history", () => {
  assert.throws(() => view([skill, skill], null), /Repeated item id/);
  assert.throws(() => view([{ ...tool, tokens: -1 }], null), /Item tokens/);
});
