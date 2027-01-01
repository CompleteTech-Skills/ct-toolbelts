import assert from "node:assert/strict";
import test from "node:test";
import {
  handleUnload,
  loadedItemsView,
  unloadControlId,
} from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { explainUnloadRefreshSizeAttribution } from "../packages/picker/src/unload-refresh-size-attribution.ts";

const knownWarning = (score, label = "Good") => ({
  score,
  level: "good",
  label,
  symbol: "+",
  message: null,
  note: null,
  confirm: "none",
});

const unknownWarning = () => ({
  score: "unknown",
  level: null,
  label: "Unknown",
  symbol: "?",
  message: null,
  note: "The context size is not known, so there is no score.",
  confirm: "none",
});

const row = (id, name, tokens, kind = "skill") => ({
  id,
  name,
  tokens,
  kind,
});

const snapshot = (loaded, staying = [], warning = knownWarning("10")) => ({
  loaded,
  staying,
  warning,
});

test("exchanges two equal-sized namesakes between loaded and staying with no net score change", () => {
  const before = snapshot(
    [row("id-a", "Shared", 300)],
    [row("id-b", "Shared", 300)],
    knownWarning("10"),
  );
  const after = snapshot(
    [row("id-b", "Shared", 300)],
    [row("id-a", "Shared", 300)],
    knownWarning("10"),
  );
  const beforeCopy = structuredClone(before);
  const afterCopy = structuredClone(after);

  const explanation = explainUnloadRefreshSizeAttribution(before, after);

  assert.deepEqual(before, beforeCopy);
  assert.deepEqual(after, afterCopy);
  assert.match(
    explanation,
    /total item tokens went from 600 to 600 tokens \(0\)/,
  );
  assert.match(explanation, /Removed from context: none\./);
  assert.match(
    explanation,
    /Moved to staying in context: skill Shared \(id id-a\) \(about 300 tokens\)\./,
  );
  assert.match(
    explanation,
    /Returned to loaded from staying: skill Shared \(id id-b\) \(about 300 tokens\)\./,
  );
  assert.match(explanation, /Newly present: none\./);
  assert.match(explanation, /Resized items: none\./);
  assert.match(explanation, /Score before: 10 Good\. Score after: 10 Good\./);
  assert.doesNotMatch(explanation, /reloaded/i);
  assert.doesNotMatch(explanation, /score rose/i);

  const html = renderNodes(loadedItemsView(after).body);
  assert.match(html, new RegExp(`id="${unloadControlId("id-b")}"`));
  assert.doesNotMatch(html, new RegExp(`id="${unloadControlId("id-a")}"`));
  assert.match(html, /Unloaded, but still counting/);
  assert.match(html, /skill: Shared — about 300 tokens \(estimate\)/);
});

test("reports returning growth, current labels, largest-first order, namesake addition, and unrelated removal", () => {
  const before = snapshot(
    [row("remove-me", "Old item", 400), row("to-stay", "Swap", 300)],
    [row("return-small", "Same", 150), row("return-big", "Old label", 200)],
    knownWarning("10"),
  );
  const after = snapshot(
    [
      row("return-small", "Same", 150),
      row("return-big", "Renamed", 500),
      row("brand-new", "Same", 250),
    ],
    [row("to-stay", "Swap", 300)],
    knownWarning("14"),
  );

  const explanation = explainUnloadRefreshSizeAttribution(before, after);
  const permutedAfter = snapshot(
    [
      row("brand-new", "Same", 250),
      row("return-small", "Same", 150),
      row("return-big", "Renamed", 500),
    ],
    [row("to-stay", "Swap", 300)],
    knownWarning("14"),
  );

  assert.equal(
    explainUnloadRefreshSizeAttribution(before, permutedAfter),
    explanation,
  );
  assert.match(
    explanation,
    /total item tokens went from 1050 to 1200 tokens \(\+150\)/,
  );
  assert.match(
    explanation,
    /Removed from context: skill Old item \(id remove-me\) \(about 400 tokens\)\./,
  );
  assert.match(
    explanation,
    /Moved to staying in context: skill Swap \(id to-stay\) \(about 300 tokens\)\./,
  );
  assert.match(
    explanation,
    /Returned to loaded from staying: skill Renamed \(id return-big\) \(about 500 tokens\), skill Same \(id return-small\) \(about 150 tokens\)\./,
  );
  assert.match(
    explanation,
    /Newly present: skill Same \(id brand-new\) \(about 250 tokens\)\./,
  );
  assert.match(
    explanation,
    /Resized items: skill Renamed \(id return-big\) changed from about 200 to about 500 tokens \(\+300\)\./,
  );
  assert.match(explanation, /Score before: 10 Good\. Score after: 14 Good\./);
  assert.match(
    explanation,
    /The score rose while skill Renamed \(id return-big\) changed from about 200 to about 500 tokens \(\+300\)/,
  );
  assert.doesNotMatch(explanation, /Old label/);
  assert.doesNotMatch(explanation, /reloaded/i);

  const html = renderNodes(loadedItemsView(after).body);
  assert.ok(html.indexOf("Renamed") < html.indexOf("Same"));
  assert.match(html, new RegExp(`id="${unloadControlId("return-big")}"`));
  assert.match(html, new RegExp(`id="${unloadControlId("return-small")}"`));
  assert.match(html, new RegExp(`id="${unloadControlId("brand-new")}"`));
  assert.doesNotMatch(html, new RegExp(`id="${unloadControlId("remove-me")}"`));
  assert.doesNotMatch(html, new RegExp(`id="${unloadControlId("to-stay")}"`));
  assert.match(html, /Unloaded, but still counting/);
  assert.match(html, /skill: Swap — about 300 tokens \(estimate\)/);
});

test("reports returning retained items when scores are unknown", () => {
  const before = snapshot(
    [row("active", "Active", 100)],
    [row("returning", "Back", 200)],
    unknownWarning(),
  );
  const after = snapshot(
    [row("active", "Active", 100), row("returning", "Back", 350)],
    [],
    unknownWarning(),
  );

  const explanation = explainUnloadRefreshSizeAttribution(before, after);

  assert.match(
    explanation,
    /total item tokens went from 300 to 450 tokens \(\+150\)/,
  );
  assert.match(explanation, /Removed from context: none\./);
  assert.match(explanation, /Moved to staying in context: none\./);
  assert.match(
    explanation,
    /Returned to loaded from staying: skill Back \(id returning\) \(about 350 tokens\)\./,
  );
  assert.match(explanation, /Newly present: none\./);
  assert.match(
    explanation,
    /Resized items: skill Back \(id returning\) changed from about 200 to about 350 tokens \(\+150\)\./,
  );
  assert.match(explanation, /Score before: unknown Unknown/);
  assert.match(explanation, /Score after: unknown Unknown/);
  assert.doesNotMatch(explanation, /score rose/i);
  assert.doesNotMatch(explanation, /reloaded/i);

  const knownToUnknown = explainUnloadRefreshSizeAttribution(
    snapshot(
      [row("active", "Active", 100)],
      [row("returning", "Back", 200)],
      knownWarning("10"),
    ),
    after,
  );
  assert.match(
    knownToUnknown,
    /Returned to loaded from staying: skill Back \(id returning\) \(about 350 tokens\)\./,
  );
  assert.match(knownToUnknown, /Score before: 10 Good\. Score after: unknown/);
  assert.doesNotMatch(knownToUnknown, /score rose/i);
});

test("a refused unload leaves the snapshot and attribution unchanged", async () => {
  const initial = snapshot(
    [row("keep", "Keep", 240)],
    [row("still", "Still here", 160)],
    knownWarning("12"),
  );
  const original = structuredClone(initial);
  const deps = {
    async read() {
      return initial;
    },
    async unload() {
      return { ok: false, message: "Refused by host." };
    },
  };

  const view = await handleUnload({ item: ["keep"] }, deps);
  const explanation = explainUnloadRefreshSizeAttribution(initial, initial);
  const html = renderNodes(view.body);

  assert.deepEqual(initial, original);
  assert.match(
    view.announcement ?? "",
    /Keep was not unloaded\. Refused by host\./,
  );
  assert.match(html, new RegExp(`id="${unloadControlId("keep")}"`));
  assert.doesNotMatch(html, new RegExp(`id="${unloadControlId("still")}"`));
  assert.match(html, /Unloaded, but still counting/);
  assert.match(
    explanation,
    /total item tokens went from 400 to 400 tokens \(0\)/,
  );
  assert.match(explanation, /Removed from context: none\./);
  assert.match(explanation, /Moved to staying in context: none\./);
  assert.match(explanation, /Returned to loaded from staying: none\./);
  assert.match(explanation, /Newly present: none\./);
  assert.match(explanation, /Resized items: none\./);
});
