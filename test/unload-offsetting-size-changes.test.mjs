import test from "node:test";
import assert from "node:assert/strict";
import { explainUnloadOffsettingSizeChanges } from "../packages/picker/src/unload-offsetting-size-changes.ts";

const warning = (score = "unknown", label = "Unknown") => ({
  score,
  level: score === "unknown" ? null : "good",
  label,
  symbol: score === "unknown" ? "?" : "+",
  message: null,
  note: score === "unknown" ? "The context size is not known." : null,
  confirm: "none",
});
const row = (id, name, tokens, kind = "skill") => ({ id, name, tokens, kind });
const snapshot = (
  loaded,
  staying = [],
  refreshedWarning = warning("10", "Good"),
) => ({
  loaded,
  staying,
  warning: refreshedWarning,
});

test("reports equal totals with changed membership by stable row ID", () => {
  const before = snapshot([
    row("gone", "Gone", 500),
    row("steady", "Steady", 500),
  ]);
  const after = snapshot([
    row("steady", "Steady", 500),
    row("arrival", "Arrival", 500),
  ]);

  const explanation = explainUnloadOffsettingSizeChanges(before, after);

  assert.match(
    explanation,
    /tokens removed with disappeared items: skill Gone \(id gone\) \(about 500 tokens\)/,
  );
  assert.match(
    explanation,
    /new arrivals: skill Arrival \(id arrival\) \(about 500 tokens\)/,
  );
  assert.match(explanation, /not attributed to the unload/);
  assert.match(explanation, /Refreshed warning: 10 Good/);
});

test("separates movement into retained context from a surviving size change", () => {
  const before = snapshot([
    row("target", "Selected", 700),
    row("grow", "Growing", 100),
  ]);
  const after = snapshot(
    [row("grow", "Growing", 300)],
    [row("target", "Selected", 600)],
  );

  const explanation = explainUnloadOffsettingSizeChanges(before, after);

  assert.match(
    explanation,
    /moved into retained context: skill Selected .*about 600 tokens/,
  );
  assert.match(
    explanation,
    /Growing .*grew from about 100 to about 300 tokens \(\+200\)/,
  );
  assert.doesNotMatch(explanation, /Selected.*disappeared/);
});

test("orders tied size changes deterministically and includes shrinkage", () => {
  const before = snapshot([
    row("remove", "Removed", 900),
    row("z", "Zulu", 100),
    row("a", "Alpha", 100),
    row("shrink", "Shrinking", 400),
  ]);
  const after = snapshot([
    row("z", "Zulu", 300),
    row("a", "Alpha", 300),
    row("shrink", "Shrinking", 200),
  ]);

  const explanation = explainUnloadOffsettingSizeChanges(before, after);

  assert.ok(
    explanation.indexOf("Alpha (id a)") < explanation.indexOf("Zulu (id z)"),
  );
  assert.match(
    explanation,
    /Shrinking .*shrank from about 400 to about 200 tokens \(-200\)/,
  );
  assert.match(
    explanation,
    /tokens removed with disappeared items: skill Removed .*about 900 tokens/,
  );
});

test("preserves the refreshed unknown score and handles unavailable follow-up data", () => {
  const before = snapshot([row("same", "Same", 100)]);
  const after = snapshot(
    [row("same", "Same", 100)],
    [],
    warning("unknown", "Unknown"),
  );

  assert.match(
    explainUnloadOffsettingSizeChanges(before, after),
    /Refreshed warning: unknown Unknown The context size is not known\./,
  );
  assert.equal(explainUnloadOffsettingSizeChanges(before, undefined), null);
});
