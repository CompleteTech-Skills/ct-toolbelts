import test from "node:test";
import assert from "node:assert/strict";
import { explainUnloadSizeInversion } from "../packages/picker/src/unload-size-inversion.ts";

const warning = {
  score: "81",
  level: "strong-warning",
  label: "Strong warning",
  symbol: "!!",
  message: "Slow down.",
  note: null,
  confirm: "waiting",
};

const row = (id, name, tokens, kind = "skill") => ({
  id,
  name,
  tokens,
  kind,
});
const snapshot = (loaded, staying = [], refreshedWarning = warning) => ({
  loaded,
  staying,
  warning: refreshedWarning,
});

test("explains a surviving skill expansion and includes the refreshed warning", () => {
  const before = snapshot([
    row("remove", "Selected", 800),
    row("skill-id", "Growing skill", 200),
    row("tool-id", "Steady tool", 100, "tool"),
  ]);
  const current = snapshot([
    row("skill-id", "Growing skill", 1200),
    row("tool-id", "Steady tool", 100, "tool"),
  ]);

  assert.equal(
    explainUnloadSizeInversion(before, current, "remove"),
    "Surviving rows grew after the unload: Growing skill (id skill-id) grew from about 200 to about 1200 tokens. Selected disappeared from the loaded list. Refreshed warning: 81 Strong warning Slow down.",
  );
});

test("orders multiple expansions by size and then name", () => {
  const before = snapshot([
    row("remove", "Selected", 900),
    row("z-id", "Zulu", 200),
    row("a-id", "Alpha", 200),
  ]);
  const current = snapshot([
    row("z-id", "Zulu", 500),
    row("a-id", "Alpha", 500),
  ]);

  const result = explainUnloadSizeInversion(before, current, "remove");
  assert.ok(
    result?.indexOf("Alpha (id a-id)") < result?.indexOf("Zulu (id z-id)"),
  );
});

test("distinguishes an unloaded item that remains in context", () => {
  const before = snapshot([
    row("remove", "Selected", 700),
    row("grow", "Expanding", 100),
  ]);
  const current = snapshot(
    [row("grow", "Expanding", 300)],
    [row("remove", "Selected", 700)],
  );

  assert.match(
    explainUnloadSizeInversion(before, current, "remove"),
    /Selected left the loaded list but remains in context/,
  );
});

test("reports arrivals separately and ignores their sizes as expansions", () => {
  const before = snapshot([
    row("remove", "Selected", 700),
    row("steady", "Steady", 100),
    row("grow", "Growing", 150),
  ]);
  const current = snapshot([
    row("arrival", "New item", 2000),
    row("steady", "Steady", 100),
    row("grow", "Growing", 300),
  ]);

  const result = explainUnloadSizeInversion(before, current, "remove");
  assert.match(
    result,
    /Growing \(id grow\) grew from about 150 to about 300 tokens/,
  );
  assert.match(result, /Newly arrived rows: New item \(id arrival\)/);
  assert.doesNotMatch(result, /grew from about 700 to about 2000/);
});

test("omits the explanation when no surviving row grows", () => {
  const before = snapshot([
    row("remove", "Selected", 700),
    row("steady", "Steady", 100),
  ]);
  const current = snapshot([row("steady", "Steady", 100)]);

  assert.equal(explainUnloadSizeInversion(before, current, "remove"), null);
});
