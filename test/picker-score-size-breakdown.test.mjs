import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { pickerScoreSizeBreakdown } from "../packages/picker/src/picker-score-size-breakdown.ts";

const warning = {
  score: "72.4",
  level: "slow-down",
  label: "Slow down",
  symbol: ">",
  message: "Results may suffer with this much loaded.",
  note: null,
  confirm: "none",
};

function item(id, kind, name, tokens, unavailable) {
  return {
    id,
    kind,
    name,
    provider: null,
    trust: "Trust not known",
    tokens,
    ...(unavailable === undefined ? {} : { unavailable }),
  };
}

function textFor(items, scoreWarning = warning) {
  const view = pickerScoreSizeBreakdown({ items, warning: scoreWarning });
  return { view, text: renderNodes(view.body) };
}

test("groups mixed belt items and retains the supplied overall score", () => {
  const { view, text } = textFor([
    item("s-a", "skill", "Writer", 120),
    item("s-b", "skill", "Researcher", null),
    item("t-a", "tool", "search", 0),
  ]);
  assert.match(text, /Overall load score: 72\.4 \(Slow down\)/);
  assert.match(text, /existing context beyond these items/);
  assert.match(
    text,
    /Skills: 2 items; 2 available; estimated token subtotal at least 120; 1 size is unknown/,
  );
  assert.match(text, /Tools: 1 item; 1 available; estimated token subtotal 0/);
  assert.match(text, /about 0 tokens \(estimate\)/);
  assert.match(view.announcement, /breakdown refreshed/);
  assert.match(view.announcement, /Overall load score 72\.4, Slow down/);
});

test("renders an individual selection with its name and id", () => {
  const { text } = textFor([item("only-id", "skill", "One skill", 42)]);
  assert.match(
    text,
    /Skills: 1 item; 1 available; estimated token subtotal 42/,
  );
  assert.match(text, /One skill \(id: only-id\)/);
});

test("distinguishes duplicate names by stable item id", () => {
  const { text } = textFor([
    item("skill-a", "skill", "Same name", 10),
    item("skill-b", "skill", "Same name", 25),
  ]);
  assert.match(text, /Same name \(id: skill-a\)/);
  assert.match(text, /Same name \(id: skill-b\)/);
  assert.match(text, /estimated token subtotal 35/);
});

test("keeps zero distinct from unknown and names unavailable members", () => {
  const { text } = textFor([
    item("zero", "tool", "zero size", 0),
    item("unknown", "tool", "unknown size", null),
    item("gone", "tool", "missing tool", 99, "Server is unavailable"),
  ]);
  assert.match(
    text,
    /Tools: 3 items; 2 available; estimated token subtotal at least 0; 1 size is unknown/,
  );
  assert.match(text, /zero size \(id: zero\) — about 0 tokens/);
  assert.match(text, /unknown size \(id: unknown\) — Size unknown/);
  assert.match(
    text,
    /missing tool \(id: gone\) — Unavailable: Server is unavailable/,
  );
});

test("refreshes the breakdown when a previously available item becomes unavailable", () => {
  const before = textFor([item("tool-1", "tool", "lookup", 80)]);
  const after = textFor([
    item("tool-1", "tool", "lookup", 80, "Server could not be reached"),
  ]);
  assert.match(before.text, /1 available; estimated token subtotal 80/);
  assert.match(after.text, /1 item; 0 available; estimated token subtotal 0/);
  assert.match(after.text, /Unavailable: Server could not be reached/);
  assert.match(after.view.announcement, /1 selected item/);
});
