import test from "node:test";
import assert from "node:assert/strict";
import { explainUnloadRefreshSizeAttribution } from "../packages/picker/src/unload-refresh-size-attribution.ts";

const warning = (score, label) => ({
  score,
  level: "good",
  label,
  symbol: "+",
  message: null,
  note: null,
  confirm: "none",
});
const row = (id, name, tokens, kind = "skill") => ({
  id,
  name,
  tokens,
  kind,
});
const snapshot = (loaded, staying = [], score = "10", label = "Good") => ({
  loaded,
  staying,
  warning: warning(score, label),
});

test("explains score rise alongside an unrelated item's expansion", () => {
  const before = snapshot([
    row("unload", "To unload", 800),
    row("expanded", "Expanded", 100),
  ]);
  const after = snapshot([row("expanded", "Expanded", 500)], [], "12", "Good");

  const explanation = explainUnloadRefreshSizeAttribution(before, after);

  assert.match(
    explanation,
    /total item tokens went from 900 to 500 tokens \(-400\)/,
  );
  assert.match(
    explanation,
    /Removed from context: skill To unload \(id unload\)/,
  );
  assert.match(
    explanation,
    /Expanded \(id expanded\) changed from about 100 to about 500 tokens \(\+400\)/,
  );
  assert.match(explanation, /score rose while skill Expanded/);
  assert.match(explanation, /does not claim a precise amount of free space/);
});

test("separates retention at a changed size from removal", () => {
  const before = snapshot([row("retained", "Kept", 400)]);
  const after = snapshot([], [row("retained", "Kept", 250)]);

  const explanation = explainUnloadRefreshSizeAttribution(before, after);

  assert.match(explanation, /Removed from context: none/);
  assert.match(
    explanation,
    /Moved to staying in context: skill Kept \(id retained\)/,
  );
  assert.match(
    explanation,
    /Kept \(id retained\) changed from about 400 to about 250 tokens \(-150\)/,
  );
  assert.match(explanation, /Score before: 10 Good\. Score after: 10 Good\./);
});

test("uses stable identifiers when display names are equal", () => {
  const before = snapshot([
    row("first", "Shared", 300),
    row("second", "Shared", 200),
  ]);
  const after = snapshot([
    row("second", "Shared", 200),
    row("third", "Shared", 100),
  ]);

  const explanation = explainUnloadRefreshSizeAttribution(before, after);

  assert.match(explanation, /Removed from context: skill Shared \(id first\)/);
  assert.match(explanation, /Newly present: skill Shared \(id third\)/);
  assert.doesNotMatch(explanation, /id second\) changed/);
});

test("a refused unload comparison leaves its snapshot unchanged", () => {
  const unchanged = snapshot([row("stay", "Still here", 240)]);
  const original = structuredClone(unchanged);

  const explanation = explainUnloadRefreshSizeAttribution(unchanged, unchanged);

  assert.deepEqual(unchanged, original);
  assert.match(
    explanation,
    /total item tokens went from 240 to 240 tokens \(0\)/,
  );
  assert.match(explanation, /Removed from context: none/);
  assert.match(explanation, /Newly present: none/);
});
