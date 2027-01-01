import test from "node:test";
import assert from "node:assert/strict";
import { explainUnloadStayingSizeSplit } from "../packages/picker/src/unload-staying-size-split.ts";

const warning = (score = "40", label = "Good") => ({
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
const snapshot = (loaded, staying = [], refreshedWarning = warning()) => ({
  loaded,
  staying,
  warning: refreshedWarning,
});

test("splits a smaller retained target from an equal expansion elsewhere", () => {
  const before = snapshot([
    row("selected", "Guide", 700),
    row("same-name-a", "Lookup", 200),
    row("same-name-b", "Lookup", 300),
  ]);
  const refreshedWarning = warning("55", "Warning");
  const after = snapshot(
    [row("same-name-a", "Lookup", 200), row("same-name-b", "Lookup", 500)],
    [row("selected", "Guide", 500)],
    refreshedWarning,
  );

  const text = explainUnloadStayingSizeSplit(before, after, "selected", true);

  assert.match(text, /still in context at about 500 of 700 tokens/);
  assert.match(text, /selected row reported size decreased by 200 tokens/);
  assert.match(text, /elsewhere.*skill Lookup \(id same-name-b\).*\+200/);
  assert.match(text, /Net reported change across all rows: 0 tokens/);
  assert.match(text, /Refreshed warning: 55 Warning/);
  assert.doesNotMatch(text, /recovered|freed|saved/);
  assert.ok(text.includes("id same-name-b"));
});

test("distinguishes complete removal from movement to staying", () => {
  const before = snapshot([row("selected", "Guide", 700)]);
  const after = snapshot([]);

  const text = explainUnloadStayingSizeSplit(before, after, "selected", true);

  assert.match(text, /was removed from the refreshed snapshot/);
  assert.match(text, /700 fewer tokens are reported for that row/);
});

test("reports a negative reduction when the selected row grows", () => {
  const before = snapshot([row("selected", "Guide", 700)]);
  const after = snapshot([], [row("selected", "Guide", 800)]);

  const text = explainUnloadStayingSizeSplit(before, after, "selected", true);

  assert.match(text, /still in context at about 800 of 700 tokens/);
  assert.match(
    text,
    /reported size increased by 100 tokens, so its reduction is -100 tokens/,
  );
});

test("does not attribute an unaccepted unload or a failed reread", () => {
  const before = snapshot([row("selected", "Guide", 700)]);
  const after = snapshot([], [row("selected", "Guide", 300)]);

  assert.equal(
    explainUnloadStayingSizeSplit(before, after, "selected", false),
    null,
  );
  assert.equal(
    explainUnloadStayingSizeSplit(before, undefined, "selected", true),
    null,
  );
});
