import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import { reconcileUnloadRetained } from "../packages/picker/src/unload-retained-reconciliation.ts";

const makeWarning = (score, level = "good", label = "Good", symbol = "+") => ({
  score,
  level,
  label,
  symbol,
  message:
    level === "warning" ? "Results may suffer with this much loaded." : null,
  note: null,
  confirm: "none",
});

const row = (id, name, tokens, kind = "skill") => ({
  id,
  kind,
  name,
  tokens,
});

const snapshot = (
  loaded,
  staying = [],
  warning = makeWarning("20", "good", "Good", "+"),
) => ({
  loaded,
  staying,
  warning,
});

test("tracks partial release: some left context, some remain, ordered largest first", () => {
  const before = snapshot(
    [
      row("s-alpha", "Alpha", 400),
      row("s-beta", "Beta", 150),
      row("s-gamma", "Gamma", 600),
      row("s-keep", "Keep", 200),
    ],
    [],
    makeWarning("55", "warning", "Warning", "!"),
  );
  const immediate = snapshot(
    [row("s-keep", "Keep", 200)],
    [
      row("s-beta", "Beta", 150),
      row("s-gamma", "Gamma", 600),
      row("s-alpha", "Alpha", 400),
    ],
    makeWarning("55", "warning", "Warning", "!"),
  );
  const latestWarning = makeWarning("25", "good", "Good", "+");
  const refreshed = snapshot(
    [row("s-keep", "Keep", 200)],
    [row("s-beta", "Beta", 150)],
    latestWarning,
  );

  const result = reconcileUnloadRetained({
    before,
    immediate,
    refreshed,
    requested: { id: "s-gamma", kind: "skill" },
  });

  assert.equal(result.hasImmediateRead, true);
  assert.deepEqual(
    result.leftContext.map((item) => item.row.id),
    ["s-gamma", "s-alpha"],
  );
  assert.deepEqual(
    result.stillStaying.map((item) => item.row.id),
    ["s-beta"],
  );
  assert.deepEqual(result.reloaded, []);
  assert.deepEqual(result.unrelated.removed, []);
  assert.deepEqual(result.unrelated.resized, []);
  assert.equal(result.requested?.status, "removed");
  assert.deepEqual(result.warning, latestWarning);

  const html = renderNodes([result.summarySection]);
  assert.ok(
    html.indexOf("id s-gamma") < html.indexOf("id s-alpha"),
    "expected largest-first ordering in left context list",
  );
  assert.match(html, /Requested item skill \(id s-gamma\) left context/);
  assert.doesNotMatch(html, /<form\b/i);
  assert.doesNotMatch(html, /<button\b/i);
  assert.match(result.announcement, /2 left context, 1 still staying/);
  assert.match(result.announcement, /25 Good/);
});

test("distinguishes same-name replacement by stable id and kind", () => {
  const before = snapshot([row("old-id", "Helper", 300, "skill")]);
  const immediate = snapshot([], [row("old-id", "Helper", 300, "skill")]);
  const refreshed = snapshot([
    row("new-id", "Helper", 280, "skill"),
    row("old-id", "Helper", 250, "tool"),
  ]);

  const result = reconcileUnloadRetained({
    before,
    immediate,
    refreshed,
    requested: { id: "old-id", kind: "skill" },
  });

  assert.deepEqual(
    result.leftContext.map((item) => `${item.row.kind}:${item.row.id}`),
    ["skill:old-id"],
  );
  assert.deepEqual(result.reloaded, []);
  assert.deepEqual(result.stillStaying, []);
  assert.equal(result.requested?.status, "removed");
  assert.deepEqual(
    result.unrelated.added.map((item) => `${item.kind}:${item.id}`),
    ["skill:new-id", "tool:old-id"],
  );

  const html = renderNodes([result.summarySection]);
  assert.match(html, /Left context since unload/);
  assert.match(html, /skill: Helper \(id old-id\)/);
  assert.match(html, /Unrelated changes/);
  assert.match(html, /Added — skill: Helper \(id new-id\)/);
  assert.match(html, /Added — tool: Helper \(id old-id\)/);
});

test("reports a returning item whose size changed and keeps largest-first order", () => {
  const before = snapshot([
    row("ret-small", "Small", 120),
    row("ret-big", "Big", 500),
  ]);
  const immediate = snapshot(
    [],
    [row("ret-small", "Small", 120), row("ret-big", "Big", 500)],
  );
  const refreshed = snapshot([
    row("ret-small", "Small", 750),
    row("ret-big", "Big", 400),
  ]);

  const result = reconcileUnloadRetained({
    before,
    immediate,
    refreshed,
    requested: { id: "ret-small", kind: "skill" },
  });

  assert.deepEqual(
    result.reloaded.map((item) => ({
      id: item.row.id,
      tokens: item.row.tokens,
      previousTokens: item.previousTokens,
      tokenDelta: item.tokenDelta,
    })),
    [
      { id: "ret-small", tokens: 750, previousTokens: 120, tokenDelta: 630 },
      { id: "ret-big", tokens: 400, previousTokens: 500, tokenDelta: -100 },
    ],
  );
  assert.equal(result.requested?.status, "reloaded");
  assert.equal(result.requested?.tokenDelta, 630);
  assert.deepEqual(result.unrelated.resized, []);
  assert.deepEqual(result.unrelated.removed, []);

  const html = renderNodes([result.summarySection]);
  assert.ok(html.indexOf("id ret-small") < html.indexOf("id ret-big"));
  assert.match(html, /was about 120, \+630/);
  assert.match(html, /was about 500, -100/);
  assert.match(html, /Requested item skill \(id ret-small\) was loaded again/);
});

test("separates unrelated additions and removals so a falling total never implies requested item left", () => {
  const before = snapshot(
    [
      row("req", "Requested", 200),
      row("huge-unrelated", "Huge unrelated", 900),
    ],
    [],
    makeWarning("70", "warning", "Warning", "!"),
  );
  const immediate = snapshot(
    [row("huge-unrelated", "Huge unrelated", 900)],
    [row("req", "Requested", 200)],
    makeWarning("70", "warning", "Warning", "!"),
  );
  const refreshed = snapshot(
    [row("added", "New unrelated", 100)],
    [row("req", "Requested", 200)],
    makeWarning("15", "good", "Good", "+"),
  );

  const result = reconcileUnloadRetained({
    before,
    immediate,
    refreshed,
    requested: { id: "req", kind: "skill" },
  });

  assert.equal(result.totals.before, 1100);
  assert.equal(result.totals.refreshed, 300);
  assert.equal(result.totals.delta, -800);
  assert.equal(result.requested?.status, "staying");
  assert.deepEqual(
    result.stillStaying.map((item) => item.row.id),
    ["req"],
  );
  assert.deepEqual(
    result.unrelated.added.map((item) => item.id),
    ["added"],
  );
  assert.deepEqual(
    result.unrelated.removed.map((item) => item.id),
    ["huge-unrelated"],
  );

  const html = renderNodes([result.summarySection]);
  assert.match(html, /Total tokens fell by 800, which does not mean/);
  assert.match(html, /Added — skill: New unrelated \(id added\)/);
  assert.match(html, /Removed — skill: Huge unrelated \(id huge-unrelated\)/);
});

test("handles a missing intermediate read honestly without claiming initial staying status", () => {
  const before = snapshot([
    row("req", "Requested", 250),
    row("other", "Other", 600),
  ]);
  const refreshed = snapshot(
    [row("other", "Other", 300)],
    [row("req", "Requested", 250)],
    makeWarning("30", "good", "Good", "+"),
  );

  const result = reconcileUnloadRetained({
    before,
    immediate: null,
    refreshed,
    requested: { id: "req", kind: "skill" },
  });

  assert.equal(result.hasImmediateRead, false);
  assert.equal(result.totals.immediate, null);
  assert.deepEqual(result.leftContext, []);
  assert.deepEqual(result.stillStaying, []);
  assert.deepEqual(result.reloaded, []);
  assert.equal(result.requested?.status, "staying");
  assert.deepEqual(
    result.unrelated.resized.map((item) => ({
      id: item.row.id,
      tokenDelta: item.tokenDelta,
    })),
    [{ id: "other", tokenDelta: -300 }],
  );

  const html = renderNodes([result.summarySection]);
  assert.match(html, /immediate post-unload read is missing/i);
  assert.match(html, /Total tokens fell by 300, which does not mean/);
  assert.doesNotMatch(html, /Left context since unload/);
});

test("renders accessible summary beside existing list with latest warning and no extra unload actions or mutations", () => {
  const before = snapshot(
    [row("a", "Alpha", 200), row("b", "Beta", 100)],
    [],
    makeWarning("10", "good", "Good", "+"),
  );
  const immediate = snapshot(
    [row("b", "Beta", 100)],
    [row("a", "Alpha", 200)],
    makeWarning("10", "good", "Good", "+"),
  );
  const latestWarning = makeWarning("80", "warning", "Warning", "!");
  const refreshed = snapshot(
    [row("b", "Beta", 100), row("c", "Gamma", 500)],
    [row("a", "Alpha", 200)],
    latestWarning,
  );
  const beforeCopy = structuredClone(before);
  const immediateCopy = structuredClone(immediate);
  const refreshedCopy = structuredClone(refreshed);

  const result = reconcileUnloadRetained({
    before,
    immediate,
    refreshed,
  });

  assert.deepEqual(before, beforeCopy);
  assert.deepEqual(immediate, immediateCopy);
  assert.deepEqual(refreshed, refreshedCopy);

  const pageHtml = renderPage(result.view);
  assert.match(
    pageHtml,
    /aria-labelledby="unload-retained-reconciliation-heading"/,
  );
  assert.match(pageHtml, /id="unload-retained-reconciliation-heading"/);
  assert.match(pageHtml, /! Warning.*80/);
  assert.match(pageHtml, /Results may suffer with this much loaded\./);

  const summaryHtml = renderNodes([result.summarySection]);
  assert.doesNotMatch(summaryHtml, /<form\b/i);
  assert.doesNotMatch(summaryHtml, /<button\b/i);

  const formCount = (pageHtml.match(/<form\b/gi) ?? []).length;
  assert.equal(formCount, 2, "only the 2 existing loaded items have forms");
});

test("rejects duplicate (kind, id) within a single snapshot and negative tokens", () => {
  const dup = snapshot([row("same", "One", 100)], [row("same", "One", 100)]);
  assert.throws(
    () =>
      reconcileUnloadRetained({
        before: dup,
        immediate: snapshot([]),
        refreshed: snapshot([]),
      }),
    RangeError,
  );

  const negative = snapshot([row("neg", "Bad", -1)]);
  assert.throws(
    () =>
      reconcileUnloadRetained({
        before: snapshot([]),
        immediate: null,
        refreshed: negative,
      }),
    RangeError,
  );
});
